import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreatePublicOrderDto } from './dto/create-order.dto';
import { OrdersGateway } from './orders.gateway';
import { computeOpenNow } from '../tenants/open-now.util';
import { isSubscriptionUsable } from '../tenants/subscription.util';
import { PromotionsService } from '../promotions/promotions.service';
import { MailService, OrderMailInfo } from '../mail/mail.service';
import { toCents, fromCents } from './money.util';
import { buildOrderItems } from './order-items.util';
import { PaymentsService } from '../payments/payments.service';

// métodos de pagamento permitidos na Fase 2 (sem pagamento online)
const OFFLINE_METHODS: PaymentMethod[] = [PaymentMethod.CASH, PaymentMethod.CARD_ON_DELIVERY];

/**
 * Um pedido online por pagar (ou com o pagamento falhado) ainda não é um pedido:
 * suprimir só o `emitNewOrder` tapava o websocket, mas qualquer recarregamento do
 * painel/tablet trá-lo-ia de volta como se fosse normal — e seria aceite e feito
 * sem nunca ter sido pago. Vale para tudo o que o painel mostra (lista e resumo):
 * um checkout abandonado não é receita nem trabalho na cozinha. Passa a contar
 * quando o webhook o marcar PAID.
 */
const UNPAID_ONLINE_STATUSES: PaymentStatus[] = [PaymentStatus.PENDING, PaymentStatus.FAILED];

const UNPAID_ONLINE = {
  paymentMethod: PaymentMethod.CARD_ONLINE,
  paymentStatus: { in: UNPAID_ONLINE_STATUSES },
};

const isUnpaidOnline = (order: { paymentMethod: PaymentMethod; paymentStatus: PaymentStatus }) =>
  order.paymentMethod === PaymentMethod.CARD_ONLINE &&
  UNPAID_ONLINE_STATUSES.includes(order.paymentStatus);

/** Estados que um pedido por pagar PODE sempre alcançar — senão ficava preso para sempre. */
const ABANDON_STATUSES: OrderStatus[] = [OrderStatus.REJECTED, OrderStatus.CANCELLED];

/** O Stripe não abre sessões de pagamento abaixo de 0,50 € (mínimo da moeda). */
const STRIPE_MIN_CENTS = 50;

// transições de estado permitidas (máquina de estados da encomenda)
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: [OrderStatus.ACCEPTED, OrderStatus.REJECTED],
  ACCEPTED: [OrderStatus.PREPARING, OrderStatus.CANCELLED],
  PREPARING: [OrderStatus.READY, OrderStatus.CANCELLED],
  READY: [OrderStatus.OUT_FOR_DELIVERY, OrderStatus.COMPLETED],
  OUT_FOR_DELIVERY: [OrderStatus.COMPLETED],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: OrdersGateway,
    private readonly promotions: PromotionsService,
    private readonly mail: MailService,
    private readonly payments: PaymentsService,
  ) {}

  // ==========================================================================
  // Criação pública (storefront)
  // ==========================================================================

  async createPublicOrder(slug: string, dto: CreatePublicOrderDto) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { slug },
      include: { openingHours: true, deliveryZones: true, account: true },
    });
    if (!tenant || tenant.status !== 'ACTIVE' || !isSubscriptionUsable(tenant.account)) {
      throw new NotFoundException('Loja não encontrada.');
    }
    if (!computeOpenNow(tenant, tenant.openingHours)) {
      throw new BadRequestException('A loja está fechada de momento.');
    }

    // resolve a taxa de entrega e o mínimo aplicável (por zona, se houver)
    const delivery = this.promotions.resolveDelivery(
      tenant,
      tenant.deliveryZones,
      dto.type,
      dto.deliveryZipCode,
    );

    // tipo de serviço permitido?
    if (dto.type === OrderType.DELIVERY && !tenant.acceptsDelivery) {
      throw new BadRequestException('Esta loja não faz entregas.');
    }
    if (dto.type === OrderType.PICKUP && !tenant.acceptsPickup) {
      throw new BadRequestException('Esta loja não faz take-away.');
    }
    if (dto.type === OrderType.DELIVERY && !dto.deliveryAddress) {
      throw new BadRequestException('Indica a morada de entrega.');
    }
    // pagamento online: só se esta loja tiver mesmo o Stripe ligado e a cobrar
    const isOnline = dto.paymentMethod === PaymentMethod.CARD_ONLINE;
    if (isOnline) {
      if (!tenant.stripeConnectAccountId || !tenant.stripeChargesEnabled) {
        throw new BadRequestException('Pagamento online indisponível nesta loja.');
      }
    } else if (!OFFLINE_METHODS.includes(dto.paymentMethod)) {
      throw new BadRequestException('Método de pagamento indisponível.');
    }

    // carregar produtos pedidos (do tenant, ativos, do menu Delivery — isola os produtos
    // de Sala/dine-in, que não fazem parte do checkout de entrega/levantamento) com as opções
    const productIds = [...new Set(dto.items.map((i) => i.productId))];
    const products = await this.prisma.product.findMany({
      where: {
        id: { in: productIds },
        tenantId: tenant.id,
        active: true,
        category: { menu: { type: 'DELIVERY' } },
      },
      include: { modifierGroupLinks: { include: { group: { include: { modifiers: true } } } } },
    });

    // construir as linhas da encomenda com preços do servidor
    const { itemsData, subtotalCents, vatLines } = buildOrderItems(products, dto.items);

    // valor mínimo de encomenda (da zona, se aplicável)
    if (delivery.minOrderCents > 0 && subtotalCents < delivery.minOrderCents) {
      throw new BadRequestException(
        `Encomenda mínima de ${fromCents(delivery.minOrderCents).toFixed(2)} €.`,
      );
    }

    // cupão de desconto (opcional) — validado e calculado no servidor
    let discountCents = 0;
    let couponId: string | undefined;
    let couponCode: string | undefined;
    if (dto.couponCode) {
      const ev = await this.promotions.evaluateCoupon(tenant.id, dto.couponCode, subtotalCents);
      if (!ev.valid) throw new BadRequestException(ev.reason ?? 'Cupão inválido.');
      discountCents = ev.discountCents;
      couponId = ev.couponId;
      couponCode = ev.code;
    }

    const deliveryCents = delivery.feeCents;
    const totalCents = subtotalCents - discountCents + deliveryCents;

    // Com um cupão de 100% (e sem taxa de entrega) o total pode dar 0,00 €, e o Stripe
    // recusa sessões abaixo de 0,50 €. Rejeita-se AQUI, antes de gravar seja o que for:
    // depois da transação já havia pedido criado e cupão queimado para deitar fora.
    if (isOnline && totalCents < STRIPE_MIN_CENTS) {
      throw new BadRequestException(
        'O total é baixo demais para pagares com cartão (mínimo 0,50 €). Escolhe outro método de pagamento.',
      );
    }

    // IVA incluído nos preços. O desconto reparte-se proporcionalmente pelas linhas.
    const netSubtotalCents = subtotalCents - discountCents;
    let vatCents = 0;
    for (const l of vatLines) {
      const lineNet =
        subtotalCents > 0 ? Math.round((l.lineCents * netSubtotalCents) / subtotalCents) : 0;
      vatCents += Math.round((lineNet * l.vatRate) / (100 + l.vatRate));
    }
    vatCents += Math.round((deliveryCents * 23) / 123); // IVA da entrega (23%)

    // dinheiro: "troco para" tem de cobrir o total (senão o restaurante não sabe o troco)
    const isCash = dto.paymentMethod === PaymentMethod.CASH;
    if (isCash && dto.changeFor != null && toCents(dto.changeFor) < totalCents) {
      throw new BadRequestException(
        `O valor para troco (${dto.changeFor.toFixed(2)} €) tem de ser igual ou superior ao total (${fromCents(totalCents).toFixed(2)} €).`,
      );
    }

    // criar a encomenda com número sequencial por tenant (transação)
    const order = await this.prisma.$transaction(async (tx) => {
      const last = await tx.order.findFirst({
        where: { tenantId: tenant.id },
        orderBy: { number: 'desc' },
        select: { number: true },
      });
      const number = (last?.number ?? 0) + 1;

      // consumir uma utilização do cupão (atomicamente com a encomenda)
      if (couponId) {
        await tx.coupon.update({
          where: { id: couponId },
          data: { usedCount: { increment: 1 } },
        });
      }

      return tx.order.create({
        data: {
          tenantId: tenant.id,
          number,
          type: dto.type,
          customerName: dto.customerName,
          customerPhone: dto.customerPhone,
          customerEmail: dto.customerEmail,
          marketingConsent: dto.marketingConsent ?? false,
          deliveryAddress: dto.deliveryAddress,
          deliveryCity: dto.deliveryCity,
          deliveryZipCode: dto.deliveryZipCode,
          notes: dto.notes,
          scheduledFor: dto.scheduledFor ? new Date(dto.scheduledFor) : null,
          paymentMethod: dto.paymentMethod,
          changeFor: isCash && dto.changeFor != null ? dto.changeFor : null,
          subtotal: fromCents(subtotalCents),
          deliveryFee: fromCents(deliveryCents),
          discount: fromCents(discountCents),
          couponCode,
          total: fromCents(totalCents),
          vatTotal: fromCents(vatCents),
          items: { create: itemsData },
        },
        include: { items: { include: { modifiers: true } } },
      });
    });

    // Pagamento online: o pedido nasce PENDING (default do schema) e NÃO vai para a
    // cozinha — só o webhook do Stripe, ao marcá-lo PAID, é que o emite.
    if (isOnline) {
      try {
        const { url } = await this.payments.createOrderCheckout(order, tenant);
        return { ...order, checkoutUrl: url };
      } catch (e: any) {
        // A transação já commitou. Sem compensar ficava um pedido fantasma que o painel
        // esconde (por não estar pago) MAIS uma utilização de cupão gasta sem venda —
        // e o cliente com um 500 cru na cara.
        this.logger.error(
          `checkout online falhou (pedido ${order.id}): ${e?.message ?? e}`,
        );
        await this.undoUnpaidOrder(order.id, couponId);
        throw new ServiceUnavailableException(
          'Não deu para abrir o pagamento. Tenta outra vez ou escolhe outro método de pagamento.',
        );
      }
    }

    // notificar o painel do restaurante em tempo real
    this.gateway.emitNewOrder(tenant.id, order);
    return order;
  }

  /**
   * Desfaz o que a transação gravou quando o pagamento online nem chega a abrir:
   * apaga o pedido (as linhas caem por cascata) e devolve a utilização do cupão.
   * Nunca lança — o erro que interessa ao cliente é o do pagamento; aqui só se regista
   * o que não deu para limpar.
   */
  private async undoUnpaidOrder(orderId: string, couponId?: string) {
    try {
      await this.prisma.order.delete({ where: { id: orderId } });
    } catch (e: any) {
      this.logger.error(`não deu para apagar o pedido ${orderId}: ${e?.message ?? e}`);
    }
    if (!couponId) return;
    try {
      await this.prisma.coupon.update({
        where: { id: couponId },
        data: { usedCount: { decrement: 1 } },
      });
    } catch (e: any) {
      this.logger.error(
        `não deu para devolver a utilização do cupão ${couponId}: ${e?.message ?? e}`,
      );
    }
  }

  // ==========================================================================
  // Mudança de estado (dashboard)
  // ==========================================================================

  async updateStatus(tenantId: string, id: string, status: OrderStatus) {
    // Duas passagens no máximo: o webhook do pagamento pode entrar entre a leitura e a
    // gravação e mudar a decisão do reembolso. À segunda já se lê o estado novo.
    const done =
      (await this.applyStatus(tenantId, id, status)) ??
      (await this.applyStatus(tenantId, id, status));
    if (!done) {
      throw new ServiceUnavailableException(
        'O pagamento desta encomenda mudou mesmo agora. Tenta outra vez.',
      );
    }
    return done;
  }

  /** Uma passagem da mudança de estado. `null` = o pagamento mudou debaixo dos pés. */
  private async applyStatus(tenantId: string, id: string, status: OrderStatus) {
    const order = await this.prisma.order.findFirst({
      where: { id, tenantId },
      // a conta ligada vem no mesmo select por causa do reembolso (ver mais abaixo)
      include: { tenant: { select: { stripeConnectAccountId: true } } },
    });
    if (!order) throw new NotFoundException('Encomenda não encontrada.');

    if (order.status === status) return this.getForTenant(tenantId, id);

    if (!TRANSITIONS[order.status].includes(status)) {
      throw new BadRequestException(
        `Transição inválida: ${order.status} → ${status}.`,
      );
    }

    // Não se confeciona o que não está pago. Esconder o pedido da listagem não chega:
    // com o id na mão (o tablet da cozinha tem-no) aceitava-se e fazia-se uma encomenda
    // online nunca paga. Recusar/cancelar continua a poder — senão ficava presa.
    if (!ABANDON_STATUSES.includes(status) && isUnpaidOnline(order)) {
      throw new BadRequestException(
        'A encomenda ainda não foi paga — só a podes aceitar depois de o pagamento entrar.',
      );
    }

    if (
      status === OrderStatus.OUT_FOR_DELIVERY &&
      order.type === OrderType.DELIVERY &&
      !order.courierId
    ) {
      // a guarda só se aplica a lojas que USAM estafetas — sem isto, lojas de entrega
      // que nunca criaram um estafeta ficariam impedidas de marcar "a caminho".
      const activeCouriers = await this.prisma.courier.count({ where: { tenantId, active: true } });
      if (activeCouriers > 0) {
        throw new BadRequestException('Atribui um estafeta antes de enviar para entrega.');
      }
    }

    // Recusar/cancelar um pedido que o cliente JÁ pagou online devolve-lhe o dinheiro.
    // Só se tenta quando há mesmo por onde: sem payment intent, sem chave do Stripe ou
    // com o restaurante já desligado do Stripe o reembolso rebentava sempre e o pedido
    // ficava impossível de cancelar no painel — nesses casos cancela-se na mesma e fica o
    // erro no log (o dono devolve à mão). O reembolso corre ANTES de gravar o estado: se o
    // Stripe recusar, o erro sobe ao painel (o dono tem de saber que o dinheiro não voltou)
    // e o pedido fica exatamente como estava, nunca cancelado-mas-não-devolvido.
    const refundable =
      ABANDON_STATUSES.includes(status) &&
      order.paymentMethod === PaymentMethod.CARD_ONLINE &&
      order.paymentStatus === PaymentStatus.PAID;
    let refunded = false;
    if (refundable) {
      if (
        order.stripePaymentIntentId &&
        order.tenant?.stripeConnectAccountId &&
        this.payments.canRefund()
      ) {
        await this.payments.refundOrder(order);
        refunded = true;
      } else {
        this.logger.error(
          `Pedido ${id} (tenant ${tenantId}) foi ${status} sem reembolso automático: ` +
            'sem payment intent, sem chave do Stripe ou com a conta do restaurante desligada. ' +
            'Devolver o dinheiro à mão no Stripe.',
        );
      }
    }

    // Grava condicionado ao pagamento que LEMOS — foi ele que decidiu o reembolso acima. Se o
    // webhook do Stripe entrar entretanto, esta gravação não apanha nada e recomeça-se com o
    // estado novo: senão o pedido ficava recusado E pago, sem o dinheiro voltar ao cliente e
    // sem sequer um aviso no log (o `refundable` foi calculado a falso).
    const saved = await this.prisma.order.updateMany({
      where: { id, paymentStatus: order.paymentStatus },
      data: refunded ? { status, paymentStatus: PaymentStatus.REFUNDED } : { status },
    });
    if (saved.count === 0) return null;
    const updated = await this.getForTenant(tenantId, id);
    this.gateway.emitOrderUpdated(tenantId, updated);
    void this.afterStatusChange(updated, status).catch((e) =>
      this.logger.error(`email de encomenda (${status}) falhou: ${e?.message ?? e}`),
    );
    return updated;
  }

  /**
   * Pós-transição: avisa o cliente por email. Fire-and-forget — o chamador faz `.catch`, aqui
   * nunca lançamos por causa de um email. Só 4 transições enviam (ACCEPTED/READY/COMPLETED e
   * REJECTED|CANCELLED); PREPARING e OUT_FOR_DELIVERY são silenciosas (o «em preparação» é dito
   * no email de aceite). Sem customerEmail (encomendas manuais) → não envia.
   */
  private async afterStatusChange(
    order: Prisma.OrderGetPayload<{ include: { items: { include: { modifiers: true } } } }>,
    status: OrderStatus,
  ) {
    if (!order.customerEmail) return;
    const dispara =
      status === OrderStatus.ACCEPTED ||
      status === OrderStatus.READY ||
      status === OrderStatus.COMPLETED ||
      status === OrderStatus.REJECTED ||
      status === OrderStatus.CANCELLED;
    if (!dispara) return;

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: order.tenantId },
      select: { name: true, slug: true, phone: true, address: true, city: true },
    });
    if (!tenant) return;

    const info: OrderMailInfo = {
      number: order.number,
      type: order.type,
      restaurantName: tenant.name,
      slug: tenant.slug,
      storePhone: tenant.phone,
      storeAddress: [tenant.address, tenant.city].filter(Boolean).join(', ') || null,
      items: order.items.map((i) => ({
        name: i.name,
        quantity: i.quantity,
        lineTotal: Number(i.total),
      })),
      total: Number(order.total),
      trackUrl: `${process.env.STORE_URL ?? 'https://menooo.com'}/${tenant.slug}/pedido/${order.trackToken}`,
    };

    switch (status) {
      case OrderStatus.ACCEPTED:
        return this.mail.sendOrderAccepted(order.customerEmail, order.customerName, info);
      case OrderStatus.READY:
        return this.mail.sendOrderReady(order.customerEmail, order.customerName, info);
      case OrderStatus.COMPLETED:
        return this.mail.sendOrderCompleted(order.customerEmail, order.customerName, info);
      case OrderStatus.REJECTED:
      case OrderStatus.CANCELLED:
        return this.mail.sendOrderCancelled(order.customerEmail, order.customerName, info);
    }
  }

  /** Atribui (ou remove, com courierId=null) o estafeta de um pedido de entrega. */
  async assignCourier(tenantId: string, id: string, courierId: string | null) {
    // string vazia ('') comporta-se como null: "desatribuir", nunca grava '' na FK.
    const cid = courierId || null;
    const order = await this.prisma.order.findFirst({ where: { id, tenantId } });
    if (!order) throw new NotFoundException('Encomenda não encontrada.');
    if (order.type !== OrderType.DELIVERY) throw new BadRequestException('Só pedidos de entrega têm estafeta.');
    if (cid) {
      const courier = await this.prisma.courier.findFirst({ where: { id: cid, tenantId, active: true }, select: { id: true } });
      if (!courier) throw new BadRequestException('Estafeta inválido.');
    }
    await this.prisma.order.updateMany({ where: { id, tenantId }, data: { courierId: cid } });
    const updated = await this.getForTenant(tenantId, id);
    this.gateway.emitOrderUpdated(tenantId, updated);
    return updated;
  }

  // ==========================================================================
  // Resumo para a visão geral do painel
  // ==========================================================================

  async summaryForTenant(tenantId: string) {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const sevenDaysAgo = new Date(startOfToday);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);

    const ACTIVE: OrderStatus[] = [
      OrderStatus.PENDING,
      OrderStatus.ACCEPTED,
      OrderStatus.PREPARING,
      OrderStatus.READY,
      OrderStatus.OUT_FOR_DELIVERY,
    ];

    const [recent, activeCount] = await Promise.all([
      this.prisma.order.findMany({
        // mesmo corte da listagem: o resumo não pode contradizer a lista visível
        where: { tenantId, createdAt: { gte: sevenDaysAgo }, NOT: UNPAID_ONLINE },
        select: { createdAt: true, total: true, status: true },
      }),
      this.prisma.order.count({ where: { tenantId, status: { in: ACTIVE }, NOT: UNPAID_ONLINE } }),
    ]);

    // encomendas recusadas/canceladas não contam para receita
    const counted = recent.filter(
      (o) => o.status !== OrderStatus.REJECTED && o.status !== OrderStatus.CANCELLED,
    );

    const series: { date: string; count: number; revenueCents: number }[] = [];
    for (let i = 0; i < 7; i++) {
      const day = new Date(sevenDaysAgo);
      day.setDate(day.getDate() + i);
      const next = new Date(day);
      next.setDate(next.getDate() + 1);
      const ofDay = counted.filter((o) => o.createdAt >= day && o.createdAt < next);
      series.push({
        date: day.toISOString().slice(0, 10),
        count: ofDay.length,
        revenueCents: ofDay.reduce((s, o) => s + toCents(o.total), 0),
      });
    }

    const today = series[series.length - 1];
    const count7 = series.reduce((s, d) => s + d.count, 0);
    const revenue7 = series.reduce((s, d) => s + d.revenueCents, 0);

    return {
      todayCount: today.count,
      todayRevenue: fromCents(today.revenueCents),
      activeCount,
      avgTicket7d: count7 > 0 ? fromCents(Math.round(revenue7 / count7)) : 0,
      series: series.map((d) => ({ date: d.date, count: d.count, revenue: fromCents(d.revenueCents) })),
    };
  }

  // ==========================================================================
  // Leitura (dashboard)
  // ==========================================================================

  listForTenant(tenantId: string) {
    return this.prisma.order.findMany({
      where: { tenantId, NOT: UNPAID_ONLINE },
      orderBy: { createdAt: 'desc' },
      include: {
        items: { include: { modifiers: true } },
        dineTable: { select: { name: true } },
        courier: { select: { id: true, name: true } },
      },
    });
  }

  async getForTenant(tenantId: string, id: string) {
    const order = await this.prisma.order.findFirst({
      where: { id, tenantId },
      include: {
        items: { include: { modifiers: true } },
        dineTable: { select: { name: true } },
        courier: { select: { id: true, name: true } },
      },
    });
    if (!order) throw new NotFoundException('Encomenda não encontrada.');
    return order;
  }

  /** Projeção pública mínima para a página de acompanhamento (sem telefone/morada/nome). */
  async getPublicTracking(token: string) {
    const order = await this.prisma.order.findUnique({
      where: { trackToken: token },
      select: {
        number: true,
        status: true,
        type: true,
        createdAt: true,
        total: true,
        paymentStatus: true,
        tenant: { select: { name: true, slug: true } },
        items: { select: { name: true, quantity: true } },
      },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    return {
      number: order.number,
      status: order.status,
      type: order.type,
      createdAt: order.createdAt,
      total: Number(order.total),
      // a página de acompanhamento só limpa o carrinho quando o pagamento se confirma
      paymentStatus: order.paymentStatus,
      restaurantName: order.tenant.name,
      slug: order.tenant.slug,
      items: order.items.map((i) => ({ name: i.name, quantity: i.quantity })),
    };
  }
}
