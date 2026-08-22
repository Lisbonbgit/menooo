import { Injectable } from '@nestjs/common';
import Stripe from 'stripe';
import { PrismaService } from '../../prisma/prisma.service';
import { signState, verifyState } from './state.util';

@Injectable()
export class PaymentsService {
  private readonly stripe: Stripe | null;

  constructor(private readonly prisma: PrismaService) {
    const key = process.env.STRIPE_SECRET_KEY;
    this.stripe = key ? new Stripe(key) : null;
  }

  /** Connect ligado só quando há chave da plataforma E client_id do Connect. */
  isEnabled(): boolean {
    return !!this.stripe && !!process.env.STRIPE_CONNECT_CLIENT_ID;
  }

  private apiBase(): string {
    return process.env.PUBLIC_API_URL ?? 'https://api.menooo.com';
  }
  private dashboardBase(): string {
    return process.env.DASHBOARD_URL ?? 'http://187.124.4.163:8081';
  }

  async startOnboarding(tenantId: string): Promise<{ url: string }> {
    if (!this.isEnabled()) throw new Error('Pagamentos Connect indisponíveis.');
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

  async getStatus(tenantId: string): Promise<{ connected: boolean; chargesEnabled: boolean }> {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { stripeConnectAccountId: true, stripeChargesEnabled: true },
    });
    return {
      connected: !!t?.stripeConnectAccountId,
      chargesEnabled: !!t?.stripeChargesEnabled,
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
}
