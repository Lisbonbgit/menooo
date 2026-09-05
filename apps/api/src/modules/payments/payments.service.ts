import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import Stripe from 'stripe';
import { PrismaService } from '../../prisma/prisma.service';
import { OrdersGateway } from '../orders/orders.gateway';
import { signState, verifyState } from './state.util';

/** Estados em que o pedido já não vai ser feito — dinheiro que entre depois volta ao cliente. */
const ABANDONED: OrderStatus[] = [OrderStatus.REJECTED, OrderStatus.CANCELLED];

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly stripe: Stripe | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: OrdersGateway,
  ) {
    const key = process.env.STRIPE_SECRET_KEY;
    this.stripe = key ? new Stripe(key) : null;
  }

  /** Connect ligado só quando há chave da plataforma E client_id do Connect. */
  isEnabled(): boolean {
    return !!this.stripe && !!process.env.STRIPE_CONNECT_CLIENT_ID;
  }

  /**
   * Consigo mesmo falar com o Stripe para devolver dinheiro? Só depende da chave da
   * plataforma — o `STRIPE_CONNECT_CLIENT_ID` é do onboarding OAuth e não tem nada que
   * ver com reembolsar: se cobrámos, temos de conseguir devolver mesmo sem ele.
   */
  canRefund(): boolean {
    return !!this.stripe;
  }

  private apiBase(): string {
    return process.env.PUBLIC_API_URL ?? 'https://api.menooo.com';
  }
  private dashboardBase(): string {
    return process.env.DASHBOARD_URL ?? 'http://187.124.4.163:8081';
  }

  async startOnboarding(tenantId: string): Promise<{ url: string }> {
    if (!this.isEnabled()) {
      throw new ServiceUnavailableException('Pagamentos Connect indisponíveis.');
    }
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: process.env.STRIPE_CONNECT_CLIENT_ID as string,
      scope: 'read_write',
      redirect_uri: `${this.apiBase()}/api/payments/connect/callback`,
      state: signState(tenantId),
      'stripe_user[country]': 'PT',
    });
    return { url: `https://connect.stripe.com/oauth/authorize?${params.toString()}` };
  }

  async handleOauthCallback(
    code: string,
    state: string,
  ): Promise<{ tenantId: string } | { error: string }> {
    if (!this.stripe) return { error: 'unavailable' };
    const tenantId = verifyState(state);
    if (!tenantId) return { error: 'invalid_state' };
    try {
      const token = await this.stripe.oauth.token({ grant_type: 'authorization_code', code });
      const acct = token.stripe_user_id as string;
      await this.prisma.tenant.update({
        where: { id: tenantId },
        data: {
          stripeConnectAccountId: acct,
          stripeChargesEnabled: true,
          stripePayoutsEnabled: true,
          stripeConnectedAt: new Date(),
        },
      });
      return { tenantId };
    } catch {
      return { error: 'oauth_failed' };
    }
  }

  async getStatus(
    tenantId: string,
  ): Promise<{ connected: boolean; chargesEnabled: boolean; enabled: boolean }> {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { stripeConnectAccountId: true, stripeChargesEnabled: true },
    });
    return {
      connected: !!t?.stripeConnectAccountId,
      chargesEnabled: !!t?.stripeChargesEnabled,
      enabled: this.isEnabled(),
    };
  }

  async disconnect(tenantId: string): Promise<void> {
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: {
        stripeConnectAccountId: null,
        stripeChargesEnabled: false,
        stripePayoutsEnabled: false,
        stripeConnectedAt: null,
      },
    });
  }

  private storeBase(): string {
    return process.env.STORE_URL ?? 'https://menooo.com';
  }

  async createOrderCheckout(
    order: { id: string; number: number; total: unknown; trackToken: string; customerEmail?: string | null },
    tenant: { slug: string; name: string; currency: string; stripeConnectAccountId: string | null },
  ): Promise<{ url: string }> {
    if (!this.stripe) throw new Error('Stripe indisponível.');
    if (!tenant.stripeConnectAccountId) throw new Error('Restaurante sem Stripe ligado.');
    const cents = Math.round(Number(order.total) * 100);
    const store = this.storeBase();
    const session = await this.stripe.checkout.sessions.create(
      {
        mode: 'payment',
        line_items: [
          {
            price_data: {
              currency: (tenant.currency || 'EUR').toLowerCase(),
              unit_amount: cents,
              product_data: { name: `Encomenda #${order.number} · ${tenant.name}` },
            },
            quantity: 1,
          },
        ],
        customer_email: order.customerEmail ?? undefined,
        metadata: { orderId: order.id },
        payment_intent_data: { metadata: { orderId: order.id } },
        success_url: `${store}/${tenant.slug}/pedido/${order.trackToken}?pago=1`,
        cancel_url: `${store}/${tenant.slug}/checkout?cancelado=1`,
        locale: 'pt',
      },
      { stripeAccount: tenant.stripeConnectAccountId },
    );
    if (!session.url) throw new Error('Sessão de pagamento sem URL.');
    return { url: session.url };
  }

  /**
   * Lê o pedido do evento e confirma que ele é MESMO desta conta ligada.
   * O endpoint da plataforma recebe eventos de TODAS as contas: sem esta
   * verificação, um restaurante podia marcar pago o pedido de outro.
   */
  private async loadOrderForEvent(orderId: string, eventAccount: string | undefined) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        tenantId: true,
        total: true,
        paymentStatus: true,
        status: true,
        tenant: { select: { stripeConnectAccountId: true, currency: true } },
      },
    });
    if (!order) return null;
    if (!eventAccount || order.tenant.stripeConnectAccountId !== eventAccount) {
      this.logger.warn(
        `Evento Connect da conta ${eventAccount ?? '(plataforma)'} para o pedido ${orderId} de outra conta — ignorado.`,
      );
      return null;
    }
    return order;
  }

  /**
   * Webhook do Connect: confirma (ou falha) o pagamento de uma encomenda.
   * Idempotente — um 2.º evento para o mesmo pedido não re-emite nem duplica.
   */
  async handleConnectWebhook(rawBody: Buffer, signature: string): Promise<void> {
    // falhar alto: com 200 o Stripe dá o evento por entregue e nunca repete,
    // e um pedido pago desaparecia sem erro nem alerta.
    if (!this.stripe) throw new ServiceUnavailableException('Stripe indisponível.');
    const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    if (!secret) {
      this.logger.error('STRIPE_CONNECT_WEBHOOK_SECRET em falta — evento do Connect recusado.');
      throw new ServiceUnavailableException('Webhook do Connect não configurado.');
    }
    const event = this.stripe.webhooks.constructEvent(rawBody, signature, secret);

    // `completed` de um método diferido (Multibanco/MB Way) chega ainda POR PAGAR;
    // o dinheiro só está lá no `async_payment_succeeded`.
    if (
      event.type === 'checkout.session.completed' ||
      event.type === 'checkout.session.async_payment_succeeded'
    ) {
      const session = event.data.object as {
        metadata?: { orderId?: string } | null;
        payment_intent?: string | { id: string } | null;
        payment_status?: string | null;
        amount_total?: number | null;
        currency?: string | null;
      };
      const orderId = session.metadata?.orderId;
      if (!orderId) return;
      if (session.payment_status !== 'paid') return; // ainda sem dinheiro: não entra na cozinha

      const order = await this.loadOrderForEvent(orderId, event.account);
      if (!order || order.paymentStatus !== 'PENDING') return; // idempotente

      const expectedCents = Math.round(Number(order.total) * 100);
      const currency = (order.tenant.currency || 'EUR').toLowerCase();
      if (session.amount_total !== expectedCents || (session.currency ?? '').toLowerCase() !== currency) {
        this.logger.error(
          `Pedido ${orderId}: pago ${session.amount_total} ${session.currency} ≠ esperado ${expectedCents} ${currency} — não marcado como pago.`,
        );
        return;
      }

      const paymentIntentId =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : (session.payment_intent?.id ?? null);

      // O painel pode recusar/cancelar um CARD_ONLINE ainda por pagar (senão ficava preso
      // para sempre). Se o dinheiro entrar depois disso — MB Way/Multibanco, ou o cliente
      // que acaba o checkout numa aba ainda aberta — o pedido não pode cair na cozinha nem
      // ficar com o dinheiro do cliente: devolve-se já.
      if (ABANDONED.includes(order.status)) {
        await this.refundAbandoned(orderId, order.tenantId, order.status, paymentIntentId);
        return;
      }

      // Guarda atómica: só emite quem apanhar o pedido ainda PENDING **e ainda de pé**. O
      // estado entra na condição de propósito — a recusa no painel pode cair exatamente
      // entre a leitura acima e esta gravação, e sem ele marcava-se PAID e mandava-se para
      // a cozinha um pedido já recusado, com o cliente cobrado e sem reembolso.
      const claimed = await this.prisma.order.updateMany({
        where: { id: orderId, paymentStatus: 'PENDING', status: { notIn: ABANDONED } },
        data: { paymentStatus: 'PAID', stripePaymentIntentId: paymentIntentId },
      });
      if (claimed.count === 0) {
        // Ou outra entrega do mesmo evento já tratou o pedido, ou ele foi recusado/cancelado
        // no meio disto. Só a releitura distingue os dois — e o 2.º caso tem de devolver.
        const fresh = await this.prisma.order.findUnique({
          where: { id: orderId },
          select: { status: true, paymentStatus: true },
        });
        if (fresh && fresh.paymentStatus === 'PENDING' && ABANDONED.includes(fresh.status)) {
          await this.refundAbandoned(orderId, order.tenantId, fresh.status, paymentIntentId);
        }
        return;
      }

      // o painel e a impressão iteram order.items — tem de ir completo
      const updated = await this.prisma.order.findUnique({
        where: { id: orderId },
        include: { items: { include: { modifiers: true } } },
      });
      if (updated) this.gateway.emitNewOrder(updated.tenantId, updated); // só agora entra na cozinha
      return;
    }

    if (
      event.type === 'checkout.session.expired' ||
      event.type === 'checkout.session.async_payment_failed'
    ) {
      const session = event.data.object as { metadata?: { orderId?: string } | null };
      const orderId = session.metadata?.orderId;
      if (!orderId) return;
      const order = await this.loadOrderForEvent(orderId, event.account);
      if (!order) return;
      await this.prisma.order.updateMany({
        where: { id: orderId, paymentStatus: 'PENDING' },
        data: { paymentStatus: 'FAILED' },
      });
    }
  }

  /**
   * O dinheiro entrou num pedido que já ninguém vai fazer (recusado/cancelado no painel).
   * O reembolso corre ANTES de gravar: um erro do Stripe deixa o pedido PENDING e o Stripe
   * repete o evento (o reembolso é idempotente pelo payment_intent, não devolve duas vezes).
   * Sem payment intent não há por onde devolver pelo código — aí fica o erro no log para o
   * dono devolver à mão e o pedido fica PAGO (é a verdade: o dinheiro entrou), porque
   * rebentar só punha o Stripe a repetir o evento até desistir, sem ninguém ficar a saber.
   */
  private async refundAbandoned(
    orderId: string,
    tenantId: string,
    status: OrderStatus,
    paymentIntentId: string | null,
  ): Promise<void> {
    if (!paymentIntentId) {
      this.logger.error(
        `Pedido ${orderId} já estava ${status} quando o pagamento entrou e o evento não traz ` +
          'payment intent — devolver o dinheiro ao cliente à mão no Stripe.',
      );
      await this.prisma.order.updateMany({
        where: { id: orderId, paymentStatus: 'PENDING' },
        data: { paymentStatus: 'PAID' },
      });
      return;
    }
    await this.refundOrder({ stripePaymentIntentId: paymentIntentId, tenantId });
    await this.prisma.order.updateMany({
      where: { id: orderId, paymentStatus: 'PENDING' },
      data: { paymentStatus: 'REFUNDED', stripePaymentIntentId: paymentIntentId },
    });
    this.logger.warn(
      `Pedido ${orderId} já estava ${status} quando o pagamento entrou — dinheiro devolvido ao cliente.`,
    );
  }

  /**
   * Devolve o dinheiro do pedido na conta ligada do restaurante.
   *
   * Contrato (quem chama — cancelar/rejeitar — tem de contar com isto):
   * - Rebenta em vez de sair em silêncio: quem chama marca REFUNDED e não pode
   *   fazê-lo sem o dinheiro ter mesmo voltado.
   * - É seguro repetir: vai com chave de idempotência pelo `payment_intent`,
   *   por isso uma 2.ª tentativa de cancelar não devolve o dinheiro duas vezes.
   * - Dinheiro já devolvido é sucesso (não rebenta), senão um pedido ficava
   *   para sempre impossível de cancelar no painel.
   */
  async refundOrder(order: { stripePaymentIntentId: string | null; tenantId: string }): Promise<void> {
    if (!this.stripe) throw new ServiceUnavailableException('Stripe indisponível — reembolso não feito.');
    if (!order.stripePaymentIntentId) {
      throw new BadRequestException('Este pedido não foi pago online — não há nada para devolver.');
    }
    const t = await this.prisma.tenant.findUnique({
      where: { id: order.tenantId },
      select: { stripeConnectAccountId: true },
    });
    if (!t?.stripeConnectAccountId) {
      throw new ServiceUnavailableException(
        'O restaurante já não tem o Stripe ligado — reembolso não feito.',
      );
    }
    try {
      await this.stripe.refunds.create(
        { payment_intent: order.stripePaymentIntentId },
        {
          stripeAccount: t.stripeConnectAccountId,
          // repetir o cancelar não pode devolver o dinheiro duas vezes
          idempotencyKey: `refund_${order.stripePaymentIntentId}`,
        },
      );
    } catch (err) {
      const code = (err as { code?: string; raw?: { code?: string } })?.code ??
        (err as { raw?: { code?: string } })?.raw?.code;
      if (code === 'charge_already_refunded') {
        // o dinheiro já voltou — deixar rebentar prendia o pedido no painel para sempre
        this.logger.warn(
          `Pedido do tenant ${order.tenantId}: ${order.stripePaymentIntentId} já estava reembolsado.`,
        );
        return;
      }
      this.logger.error(
        `Reembolso de ${order.stripePaymentIntentId} falhou (${code ?? 'sem código'}): ${
          (err as Error)?.message ?? err
        }`,
      );
      throw new ServiceUnavailableException(
        'Não deu para devolver o dinheiro no Stripe. Tenta outra vez daqui a pouco.',
      );
    }
  }
}
