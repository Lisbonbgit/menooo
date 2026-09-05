# Pagamentos online por Stripe Connect (Fase 1 — encomendas) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada restaurante (tenant) liga a sua própria conta Stripe (Connect Standard) e passa a oferecer, na sua loja Menooo, pagamento online por cartão/MB Way nas encomendas — dinheiro direto para o restaurante, 0% para o Menooo.

**Architecture:** Novo módulo `payments` na API (NestJS), separado do `billing` (subscrição). Onboarding OAuth do Stripe guarda o id da conta ligada no `Tenant`. No checkout, o método `CARD_ONLINE` cria uma **Stripe Checkout Session alojada com cobrança direta na conta do restaurante** (`{ stripeAccount }`, sem `application_fee`); o pedido só é emitido para a cozinha quando um **webhook** confirma o pagamento (`paymentStatus=PAID`).

**Tech Stack:** NestJS + Prisma/Postgres (`apps/api`), Next.js (`apps/storefront`, `apps/dashboard`), Stripe SDK `^22.3.0` (já instalado), jest.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-08-20-stripe-connect-pagamentos-encomendas-design.md`.
- **Separação total do billing/subscrição.** NÃO tocar em `apps/api/src/modules/billing/*` nem reutilizar `Account.stripeCustomerId`/`stripeSubscriptionId`. Código novo em `apps/api/src/modules/payments/`.
- **0% Menooo:** as Checkout Sessions/PaymentIntents NUNCA levam `application_fee_amount` nem `transfer_data`. Cobrança **direta** via `{ stripeAccount: tenant.stripeConnectAccountId }`.
- Reutiliza-se `STRIPE_SECRET_KEY` (conta-plataforma). Novas env: `STRIPE_CONNECT_CLIENT_ID`, `STRIPE_CONNECT_WEBHOOK_SECRET`.
- **Inerte** sem `STRIPE_CONNECT_CLIENT_ID`: `PaymentsService.isEnabled()===false`, o painel não mostra "Ligar", o checkout não mostra a opção. Deploy seguro antes de haver config.
- **O pedido online só é emitido para a cozinha depois de `paymentStatus=PAID`.** Métodos offline (`CASH`, `CARD_ON_DELIVERY`) mantêm o comportamento atual (emitem já).
- **Isolamento multi-tenant:** a conta ligada resolve-se sempre pelo `tenantId` do token (`@TenantId()`), nunca por input do cliente.
- **Webhook idempotente:** um 2.º evento para o mesmo pedido não re-emite nem duplica.
- Copy PT-PT informal ("tu"), `€9,90` com vírgula.
- **node/pnpm fora do PATH neste Mac** — prefixar comandos: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH"`.
- Testes da API: `PATH="..." pnpm --filter @comanda/api test <ficheiro>`. Typecheck: `pnpm --filter @comanda/<app> typecheck`. **NUNCA** correr e2e contra produção.
- Deploy (fora do plano, feito no fim pelo humano nomeando o host): `pg_dump` antes da migração; rsync `git ls-files` `--exclude '.env' --exclude '.env.*'` sem `--delete`, dry-run primeiro; `docker compose -f docker-compose.prod.yml up -d --build`.

---

### Task 1: Migração — campos Connect no `Tenant` e no `Order`

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (bloco `Tenant`, bloco `Order`)
- Create: `apps/api/prisma/migrations/<timestamp>_stripe_connect/migration.sql` (gerado)

**Interfaces:**
- Produces: `Tenant.stripeConnectAccountId: string|null`, `Tenant.stripeChargesEnabled: boolean`, `Tenant.stripePayoutsEnabled: boolean`, `Tenant.stripeConnectedAt: Date|null`; `Order.stripePaymentIntentId: string|null`. (`Order.paymentStatus` já existe.)

- [ ] **Step 1: Adicionar campos ao `Tenant`** (no fim do bloco `model Tenant`, junto aos campos de pairing da cozinha):

```prisma
  // Stripe Connect (pagamento online dos clientes finais) — NÃO confundir com a
  // subscrição do Account (Account.stripeCustomerId/stripeSubscriptionId).
  stripeConnectAccountId String?   @unique
  stripeChargesEnabled   Boolean   @default(false)
  stripePayoutsEnabled   Boolean   @default(false)
  stripeConnectedAt      DateTime?
```

- [ ] **Step 2: Adicionar campo ao `Order`** (no bloco de pagamento, junto a `paymentStatus`):

```prisma
  stripePaymentIntentId String?
```

- [ ] **Step 3: Escrever a migração À MÃO (NÃO usar `migrate dev`)**

**Não há Postgres local** (porta 5432 fechada) e a prod aplica migrações via
`prisma migrate deploy` no `apps/api/docker-entrypoint.sh`. Logo: escreve-se o
`migration.sql` manualmente (aditivo, seguro) e regenera-se o client sem BD.

Criar a pasta com timestamp posterior à última migração (`20260729194225_delivery_couriers`):
```bash
cd /Users/matheus.moraes/dev/comanda/apps/api
MIG="prisma/migrations/$(date +%Y%m%d%H%M%S)_stripe_connect"
mkdir -p "$MIG"
```
Escrever `"$MIG/migration.sql"` com exatamente:
```sql
-- AlterTable: campos Stripe Connect no Tenant
ALTER TABLE "Tenant" ADD COLUMN     "stripeConnectAccountId" TEXT,
ADD COLUMN     "stripeChargesEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stripePayoutsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stripeConnectedAt" TIMESTAMP(3);

-- AlterTable: PaymentIntent do pedido (para reembolso)
ALTER TABLE "Order" ADD COLUMN     "stripePaymentIntentId" TEXT;

-- CreateIndex: unicidade da conta ligada
CREATE UNIQUE INDEX "Tenant_stripeConnectAccountId_key" ON "Tenant"("stripeConnectAccountId");
```

- [ ] **Step 4: Regenerar o client e confirmar que compila**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api prisma:generate && PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api typecheck`
Expected: `prisma generate` corre sem tocar na BD (só lê o schema); typecheck sem erros e o client já reconhece `tenant.stripeConnectAccountId` e `order.stripePaymentIntentId`.

- [ ] **Step 5: Commit**

```bash
git add apps/api/prisma/schema.prisma apps/api/prisma/migrations
git commit -m "feat(payments): campos Stripe Connect no Tenant e Order (migracao)"
```

---

### Task 2: `PaymentsModule` + `PaymentsService` (init + onboarding OAuth) + `state.util`

**Files:**
- Create: `apps/api/src/modules/payments/payments.module.ts`
- Create: `apps/api/src/modules/payments/payments.service.ts`
- Create: `apps/api/src/modules/payments/state.util.ts`
- Create (test): `apps/api/src/modules/payments/state.util.spec.ts`
- Modify: `apps/api/src/app.module.ts` (registar `PaymentsModule` nos `imports`)

**Interfaces:**
- Consumes: `PrismaService` (padrão do repo — ver como `OrdersService` o injeta); `OrdersGateway` (`gateway.emitNewOrder(tenantId, order)`) — usado em tasks 4.
- Produces:
  - `signState(tenantId: string): string`, `verifyState(state: string): string | null`
  - `PaymentsService.isEnabled(): boolean`
  - `PaymentsService.startOnboarding(tenantId: string): Promise<{ url: string }>`
  - `PaymentsService.handleOauthCallback(code: string, state: string): Promise<{ tenantId: string } | { error: string }>`
  - `PaymentsService.getStatus(tenantId: string): Promise<{ connected: boolean; chargesEnabled: boolean }>`
  - `PaymentsService.disconnect(tenantId: string): Promise<void>`

- [ ] **Step 1: Teste do `state.util` (falha primeiro)** — `state.util.spec.ts`:

```ts
import { signState, verifyState } from './state.util';

describe('connect state token', () => {
  const OLD = process.env.JWT_ACCESS_SECRET;
  beforeAll(() => { process.env.JWT_ACCESS_SECRET = 'test-secret'; });
  afterAll(() => { process.env.JWT_ACCESS_SECRET = OLD; });

  it('assina e verifica o tenantId', () => {
    const s = signState('tenant-123');
    expect(verifyState(s)).toBe('tenant-123');
  });
  it('rejeita assinatura adulterada', () => {
    const s = signState('tenant-123');
    const tampered = s.slice(0, -2) + (s.endsWith('aa') ? 'bb' : 'aa');
    expect(verifyState(tampered)).toBeNull();
  });
  it('rejeita lixo', () => {
    expect(verifyState('nonsense')).toBeNull();
    expect(verifyState('')).toBeNull();
  });
});
```

- [ ] **Step 2: Correr o teste — deve falhar** (módulo inexistente)

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test state.util`
Expected: FAIL — `Cannot find module './state.util'`.

- [ ] **Step 3: Implementar `state.util.ts`**

```ts
import { createHmac, timingSafeEqual } from 'crypto';

// Segredo reaproveitado do JWT (já existe em produção). Estado de OAuth de curta duração.
function secret(): string {
  return process.env.JWT_ACCESS_SECRET ?? 'dev-secret';
}

const TTL_MS = 15 * 60 * 1000;

export function signState(tenantId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ t: tenantId, e: Date.now() + TTL_MS }),
  ).toString('base64url');
  const sig = createHmac('sha256', secret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyState(state: string): string | null {
  const [payload, sig] = (state ?? '').split('.');
  if (!payload || !sig) return null;
  const expected = createHmac('sha256', secret()).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const { t, e } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (typeof t !== 'string' || Date.now() > e) return null;
    return t;
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Correr o teste — deve passar**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test state.util`
Expected: PASS (3 testes).

- [ ] **Step 5: Implementar `payments.service.ts`** (init + onboarding). Segue a init do `billing.service.ts` (`new Stripe(process.env.STRIPE_SECRET_KEY)`), mas sem partilhar código:

```ts
import { Injectable } from '@nestjs/common';
import Stripe from 'stripe';
import { PrismaService } from '../prisma/prisma.service'; // confirmar o caminho real do PrismaService (grep "class PrismaService")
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
}
```

> Nota de implementação (fallback do spec): se a conta-plataforma não tiver OAuth de Standard, substituir `startOnboarding`/`handleOauthCallback` por `accounts.create({ type:'standard' })` + `accountLinks.create({ type:'account_onboarding', refresh_url, return_url })`, guardando o mesmo `stripeConnectAccountId`. Decidir com o dono da conta na fase de config.

- [ ] **Step 6: Criar `payments.module.ts`** (importa o que a service e a controller precisam; a controller e os métodos de webhook/checkout entram nas tasks 3–5, mas o módulo já é registado agora):

```ts
import { Module } from '@nestjs/common';
import { PaymentsService } from './payments.service';
// PrismaModule/OrdersGateway a importar conforme o padrão do repo (grep como o OrdersModule os obtém)

@Module({
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
```

- [ ] **Step 7: Registar `PaymentsModule`** em `apps/api/src/app.module.ts` (adicionar à lista `imports`).

- [ ] **Step 8: Typecheck**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api typecheck`
Expected: sem erros. (Se o caminho do `PrismaService` estiver errado, corrigir com `grep -rn "class PrismaService" apps/api/src`.)

- [ ] **Step 9: Commit**

```bash
git add apps/api/src/modules/payments apps/api/src/app.module.ts
git commit -m "feat(payments): modulo + onboarding OAuth (Connect Standard) + state util"
```

---

### Task 3: `PaymentsService.createOrderCheckout` (Checkout Session, cobrança direta)

**Files:**
- Modify: `apps/api/src/modules/payments/payments.service.ts`
- Create (test): `apps/api/src/modules/payments/create-checkout.spec.ts`

**Interfaces:**
- Consumes: um `order` persistido (`{ id, number, total, trackToken, customerEmail }`) e o `tenant` (`{ id, slug, name, currency, stripeConnectAccountId }`).
- Produces: `createOrderCheckout(order, tenant): Promise<{ url: string }>`.

- [ ] **Step 1: Teste (falha primeiro)** — `create-checkout.spec.ts`. Injeta um Stripe falso e verifica os parâmetros (cobrança direta, sem application_fee, unit_amount em cêntimos, metadata):

```ts
import { PaymentsService } from './payments.service';

function makeService(sessionsCreate: jest.Mock) {
  const svc = new PaymentsService({} as any);
  (svc as any).stripe = { checkout: { sessions: { create: sessionsCreate } } };
  return svc;
}

describe('createOrderCheckout', () => {
  it('cria sessão de cobrança direta na conta do restaurante, sem comissão', async () => {
    const create = jest.fn().mockResolvedValue({ url: 'https://checkout.stripe.com/x' });
    const svc = makeService(create);
    process.env.STORE_URL = 'https://menooo.com';

    const order = {
      id: 'ord_1', number: 42, total: '18.00', trackToken: 'trk', customerEmail: 'a@b.com',
    } as any;
    const tenant = {
      id: 'ten_1', slug: 'pizzaria', name: 'Pizzaria', currency: 'EUR',
      stripeConnectAccountId: 'acct_123',
    } as any;

    const res = await svc.createOrderCheckout(order, tenant);
    expect(res.url).toBe('https://checkout.stripe.com/x');

    const [params, options] = create.mock.calls[0];
    expect(options).toEqual({ stripeAccount: 'acct_123' });
    expect(params.mode).toBe('payment');
    expect(params.application_fee_amount).toBeUndefined();
    expect(params.transfer_data).toBeUndefined();
    expect(params.line_items[0].price_data.currency).toBe('eur');
    expect(params.line_items[0].price_data.unit_amount).toBe(1800);
    expect(params.metadata.orderId).toBe('ord_1');
    expect(params.payment_intent_data.metadata.orderId).toBe('ord_1');
    expect(params.success_url).toContain('/pizzaria/pedido/trk');
    expect(params.customer_email).toBe('a@b.com');
  });
});
```

- [ ] **Step 2: Correr — deve falhar** (`createOrderCheckout` não existe)

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test create-checkout`
Expected: FAIL.

- [ ] **Step 3: Implementar `createOrderCheckout`** (adicionar à `PaymentsService`):

```ts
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
```

- [ ] **Step 4: Correr — deve passar**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test create-checkout`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/payments
git commit -m "feat(payments): createOrderCheckout (cobranca direta, sem comissao)"
```

---

### Task 4: Webhook do Connect (`PAID`/`FAILED`, idempotente, emite) + `refundOrder`

**Files:**
- Modify: `apps/api/src/modules/payments/payments.service.ts`
- Modify: `apps/api/src/modules/payments/payments.module.ts` (importar o que expõe `OrdersGateway`; ver como `OrdersModule` o provê e exporta — pode ser preciso exportar `OrdersGateway` do `OrdersModule` e importá-lo aqui)
- Create (test): `apps/api/src/modules/payments/webhook.spec.ts`

**Interfaces:**
- Consumes: `OrdersGateway.emitNewOrder(tenantId: string, order: unknown)`; `PrismaService`.
- Produces:
  - `handleConnectWebhook(rawBody: Buffer, signature: string): Promise<void>`
  - `refundOrder(order: { stripePaymentIntentId: string | null; tenantId: string }): Promise<void>` (resolve a conta ligada pelo `tenantId`)

- [ ] **Step 1: Teste (falha primeiro)** — `webhook.spec.ts`. Stripe falso devolve o evento já construído; verificar idempotência e emissão:

```ts
import { PaymentsService } from './payments.service';
import { PaymentStatus, OrderStatus } from '@prisma/client';

function svcWith(order: any) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue({ ...order, paymentStatus: PaymentStatus.PAID }),
    },
  };
  const gateway = { emitNewOrder: jest.fn() };
  const svc = new PaymentsService(prisma as any);
  (svc as any).gateway = gateway;
  (svc as any).stripe = {
    webhooks: {
      constructEvent: jest.fn().mockReturnValue({
        type: 'checkout.session.completed',
        data: { object: { metadata: { orderId: 'ord_1' }, payment_intent: 'pi_1' } },
      }),
    },
  };
  return { svc, prisma, gateway };
}

describe('handleConnectWebhook', () => {
  it('marca PAID e emite quando o pedido ainda está PENDING', async () => {
    const order = { id: 'ord_1', tenantId: 'ten_1', paymentStatus: PaymentStatus.PENDING, status: OrderStatus.PENDING };
    const { svc, prisma, gateway } = svcWith(order);
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ord_1' }, data: expect.objectContaining({ paymentStatus: PaymentStatus.PAID, stripePaymentIntentId: 'pi_1' }) }),
    );
    expect(gateway.emitNewOrder).toHaveBeenCalledTimes(1);
  });

  it('é idempotente: pedido já PAID não re-emite', async () => {
    const order = { id: 'ord_1', tenantId: 'ten_1', paymentStatus: PaymentStatus.PAID, status: OrderStatus.PENDING };
    const { svc, prisma, gateway } = svcWith(order);
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.update).not.toHaveBeenCalled();
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Correr — deve falhar**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test webhook`
Expected: FAIL.

- [ ] **Step 3: Implementar**. Injetar `OrdersGateway` no construtor da `PaymentsService` (adicionar parâmetro `private readonly gateway: OrdersGateway`) e adicionar os métodos:

```ts
  async handleConnectWebhook(rawBody: Buffer, signature: string): Promise<void> {
    if (!this.stripe) return;
    const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    if (!secret) return;
    const event = this.stripe.webhooks.constructEvent(rawBody, signature, secret);

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as { metadata?: { orderId?: string }; payment_intent?: string };
      const orderId = session.metadata?.orderId;
      if (!orderId) return;
      const order = await this.prisma.order.findUnique({ where: { id: orderId } });
      if (!order || order.paymentStatus === 'PAID') return; // idempotente
      const updated = await this.prisma.order.update({
        where: { id: orderId },
        data: { paymentStatus: 'PAID', stripePaymentIntentId: session.payment_intent ?? null },
      });
      this.gateway.emitNewOrder(updated.tenantId, updated); // só agora entra na cozinha
      return;
    }

    if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
      const session = event.data.object as { metadata?: { orderId?: string } };
      const orderId = session.metadata?.orderId;
      if (!orderId) return;
      const order = await this.prisma.order.findUnique({ where: { id: orderId } });
      if (!order || order.paymentStatus !== 'PENDING') return;
      await this.prisma.order.update({ where: { id: orderId }, data: { paymentStatus: 'FAILED' } });
    }
  }

  async refundOrder(order: { stripePaymentIntentId: string | null; tenantId: string }): Promise<void> {
    if (!this.stripe || !order.stripePaymentIntentId) return;
    const t = await this.prisma.tenant.findUnique({
      where: { id: order.tenantId },
      select: { stripeConnectAccountId: true },
    });
    if (!t?.stripeConnectAccountId) return;
    await this.stripe.refunds.create(
      { payment_intent: order.stripePaymentIntentId },
      { stripeAccount: t.stripeConnectAccountId },
    );
  }
```

- [ ] **Step 4: Correr — deve passar**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test webhook`
Expected: PASS (2 testes).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/payments
git commit -m "feat(payments): webhook Connect idempotente (PAID emite p/ cozinha) + refund"
```

---

### Task 5: `PaymentsController` (onboard / callback / webhook / status / disconnect)

**Files:**
- Create: `apps/api/src/modules/payments/payments.controller.ts`
- Modify: `apps/api/src/modules/payments/payments.module.ts` (registar a controller em `controllers`)
- Create (test): `apps/api/src/modules/payments/payments.controller.spec.ts`

**Interfaces:**
- Consumes: `PaymentsService` (task 2–4); decorators `@Roles`, `@TenantId`, `@Public`, guard `RolesGuard` (ver `apps/api/src/modules/billing/billing.controller.ts` para o padrão exato de imports).
- Produces rotas (prefixo global `api`): `POST /api/payments/connect/onboard`, `GET /api/payments/connect/callback`, `POST /api/payments/connect/webhook`, `GET /api/payments/connect/status`, `DELETE /api/payments/connect`.

- [ ] **Step 1: Teste (falha primeiro)** — `payments.controller.spec.ts` (verifica delegação e redireção do callback):

```ts
import { PaymentsController } from './payments.controller';

describe('PaymentsController', () => {
  const service = {
    startOnboarding: jest.fn().mockResolvedValue({ url: 'https://connect.stripe/x' }),
    handleOauthCallback: jest.fn(),
    getStatus: jest.fn().mockResolvedValue({ connected: true, chargesEnabled: true }),
    disconnect: jest.fn(),
  } as any;
  const ctrl = new PaymentsController(service);
  const res = () => { const r: any = { redirect: jest.fn() }; return r; };
  const OLD = process.env.DASHBOARD_URL;
  beforeAll(() => { process.env.DASHBOARD_URL = 'https://painel.menooo.com'; });
  afterAll(() => { process.env.DASHBOARD_URL = OLD; });

  it('onboard delega no serviço', async () => {
    expect(await ctrl.onboard('ten_1')).toEqual({ url: 'https://connect.stripe/x' });
    expect(service.startOnboarding).toHaveBeenCalledWith('ten_1');
  });
  it('callback OK redireciona para o painel com sucesso', async () => {
    service.handleOauthCallback.mockResolvedValue({ tenantId: 'ten_1' });
    const r = res();
    await ctrl.callback('code1', 'state1', r);
    expect(r.redirect).toHaveBeenCalledWith('https://painel.menooo.com/settings?connect=success');
  });
  it('callback com erro redireciona com connect=error', async () => {
    service.handleOauthCallback.mockResolvedValue({ error: 'invalid_state' });
    const r = res();
    await ctrl.callback('code1', 'bad', r);
    expect(r.redirect).toHaveBeenCalledWith('https://painel.menooo.com/settings?connect=error');
  });
});
```

- [ ] **Step 2: Correr — deve falhar**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test payments.controller`
Expected: FAIL.

- [ ] **Step 3: Implementar `payments.controller.ts`** (copiar os imports de decorators/guards de `billing.controller.ts`):

```ts
import { Body, Controller, Delete, Get, Post, Query, Req, Res } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { UseGuards } from '@nestjs/common';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { TenantId } from '../../common/decorators/tenant-id.decorator';
import { UserRole } from '@prisma/client';
import { PaymentsService } from './payments.service';

@Controller('payments/connect')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Post('onboard')
  onboard(@TenantId() tenantId: string) {
    return this.payments.startOnboarding(tenantId);
  }

  @Public()
  @Get('callback')
  async callback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    const base = process.env.DASHBOARD_URL ?? 'http://187.124.4.163:8081';
    const result = await this.payments.handleOauthCallback(code, state);
    const ok = 'tenantId' in result;
    res.redirect(`${base}/settings?connect=${ok ? 'success' : 'error'}`);
  }

  @Public()
  @Post('webhook')
  async webhook(@Req() req: RawBodyRequest<Request>) {
    const sig = req.headers['stripe-signature'] as string;
    await this.payments.handleConnectWebhook(req.rawBody as Buffer, sig);
    return { received: true };
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Get('status')
  status(@TenantId() tenantId: string) {
    return this.payments.getStatus(tenantId);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER)
  @Delete()
  async disconnect(@TenantId() tenantId: string) {
    await this.payments.disconnect(tenantId);
    return { ok: true };
  }
}
```

- [ ] **Step 4: Registar a controller** em `payments.module.ts` (`controllers: [PaymentsController]`).

- [ ] **Step 5: Correr o teste + typecheck**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test payments.controller && PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api typecheck`
Expected: PASS + sem erros. (Confirmar os caminhos exatos dos decorators/guards com `ls apps/api/src/common/decorators apps/api/src/common/guards`.)

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/modules/payments
git commit -m "feat(payments): rotas Connect (onboard/callback/webhook/status/disconnect)"
```

---

### Task 6: Encomendas — método `CARD_ONLINE` + `onlinePaymentEnabled` na loja pública

**Files:**
- Modify: `apps/api/src/modules/orders/orders.service.ts` (`createPublicOrder`, ~linha 73)
- Modify: `apps/api/src/modules/orders/public-orders.controller.ts` (a resposta já devolve o pedido; incluir `checkoutUrl`)
- Modify: o endpoint público da loja `GET /api/public/stores/:slug` — localizar com `grep -rn "public/stores" apps/api/src` (controller que devolve os dados da loja) e acrescentar `onlinePaymentEnabled` ao payload.
- Modify: `apps/api/src/modules/orders/orders.module.ts` (importar `PaymentsModule` para injetar `PaymentsService`)
- Create (test): `apps/api/src/modules/orders/create-online-order.spec.ts` (ou estender o spec de orders existente, se houver)

**Interfaces:**
- Consumes: `PaymentsService.createOrderCheckout` (task 3); `PaymentMethod.CARD_ONLINE` (enum já existe).
- Produces: `createPublicOrder` devolve `{ ...order, checkoutUrl?: string }`. `GET /public/stores/:slug` devolve `onlinePaymentEnabled: boolean`.

- [ ] **Step 1: Teste (falha primeiro)** — comportamento do caminho online. Injeta `PaymentsService` falso e um tenant ligado; garante que (a) sem Stripe ligado rejeita, (b) com ligado cria pedido PENDING, NÃO emite, devolve checkoutUrl. Estrutura mínima (adaptar aos mocks de Prisma que o teste de orders usar; se não houver, mockar `prisma` como nos outros specs deste plano):

```ts
// Foco: a lógica de ramificação do CARD_ONLINE. Reutilizar o padrão de mock de prisma
// dos specs anteriores; o essencial a assegurar:
//  - paymentMethod=CARD_ONLINE + tenant.stripeChargesEnabled=false  -> BadRequest
//  - paymentMethod=CARD_ONLINE + tenant ligado -> order criado com paymentStatus PENDING,
//    gateway.emitNewOrder NÃO chamado, resposta inclui checkoutUrl da PaymentsService
//  - paymentMethod=CASH -> comportamento atual: emite já, sem checkoutUrl
```

(Escrever asserts concretos com os mocks do repo; ver `apps/api/src/modules/orders/*.spec.ts` se existir, senão seguir o padrão de mock deste plano.)

- [ ] **Step 2: Correr — deve falhar**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test create-online-order`
Expected: FAIL.

- [ ] **Step 3: Alterar `createPublicOrder`**. Onde hoje está o guard `if (!OFFLINE_METHODS.includes(dto.paymentMethod)) throw new BadRequestException('Método de pagamento indisponível.')`, substituir por lógica que aceita `CARD_ONLINE` só com Stripe ligado; e no fim, ramificar a emissão:

```ts
// no topo do método, depois de resolver o `tenant`:
const isOnline = dto.paymentMethod === PaymentMethod.CARD_ONLINE;
if (isOnline) {
  if (!tenant.stripeConnectAccountId || !tenant.stripeChargesEnabled) {
    throw new BadRequestException('Pagamento online indisponível nesta loja.');
  }
} else if (!OFFLINE_METHODS.includes(dto.paymentMethod)) {
  throw new BadRequestException('Método de pagamento indisponível.');
}

// ... cálculo de preços e criação do pedido dentro da $transaction como hoje.
// O pedido nasce sempre com paymentStatus=PENDING (o default do schema já é PENDING;
// não é preciso passá-lo explicitamente). A ÚNICA diferença do caminho online é a
// emissão condicional abaixo — não se emite para a cozinha até o webhook confirmar.

// SUBSTITUIR a emissão atual `this.gateway.emitNewOrder(tenant.id, order)` por:
if (isOnline) {
  const { url } = await this.payments.createOrderCheckout(order, tenant);
  return { ...order, checkoutUrl: url }; // NÃO emite; a cozinha só recebe no webhook PAID
}
this.gateway.emitNewOrder(tenant.id, order);
return order;
```

Injetar `private readonly payments: PaymentsService` no construtor do `OrdersService` e importar `PaymentsModule` em `OrdersModule` (cuidado com ciclo: `PaymentsModule` importa o `OrdersGateway` para emitir; se houver dependência circular, usar `forwardRef` — o Nest documenta o padrão; o gateway já é exportado ou expor via `forwardRef`).

- [ ] **Step 4: Expor `onlinePaymentEnabled`** no `GET /public/stores/:slug`: no ponto onde monta o objeto da loja, acrescentar `onlinePaymentEnabled: !!store.stripeConnectAccountId && store.stripeChargesEnabled`.

- [ ] **Step 5: Correr testes + typecheck**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test orders && PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api typecheck`
Expected: PASS + sem erros.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/modules/orders
git commit -m "feat(orders): pagamento CARD_ONLINE (checkoutUrl, emite so apos pago) + onlinePaymentEnabled"
```

---

### Task 7: Reembolso ao cancelar/rejeitar pedido pago online

**Files:**
- Modify: `apps/api/src/modules/orders/orders.service.ts` (ação de cancelar/rejeitar — localizar o método de mudança de estado para `CANCELLED`/rejeitado com `grep -n "CANCELLED\|cancel" apps/api/src/modules/orders/orders.service.ts`)
- Create/estender (test): no spec de orders

**Interfaces:**
- Consumes: `PaymentsService.refundOrder` (task 4). **Contrato (mudou face ao rascunho): rebenta** (`BadRequestException` se o pedido não tem pagamento online, `ServiceUnavailableException` se o Stripe/conta ligada falha) em vez de sair em silêncio; é **seguro repetir** (chave de idempotência pelo `payment_intent`) e trata "já reembolsado" como sucesso. Quem chama tem de **envolver a chamada em `try/catch`**: só marca `REFUNDED` se ela passar, e num erro deixa o pedido como estava e devolve o erro ao painel — nunca pode ficar um pedido impossível de cancelar.

- [ ] **Step 1: Teste (falha primeiro)** — cancelar pedido `CARD_ONLINE` + `paymentStatus=PAID` chama `payments.refundOrder` e marca `REFUNDED`; cancelar pedido a dinheiro NÃO reembolsa.

- [ ] **Step 2: Correr — deve falhar**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test orders`
Expected: FAIL no caso novo.

- [ ] **Step 3: Implementar** — no método que cancela/rejeita a encomenda, **antes** de gravar o estado cancelado (assim um reembolso falhado deixa o pedido exatamente como estava). `refundOrder` rebenta, por isso só se chama quando há mesmo por onde reembolsar — senão um pedido pago sem `stripePaymentIntentId`, ou de um restaurante que já desligou o Stripe, ficava impossível de cancelar no painel:

```ts
const refundable =
  ABANDON_STATUSES.includes(status) && // REJECTED | CANCELLED
  order.paymentMethod === PaymentMethod.CARD_ONLINE &&
  order.paymentStatus === PaymentStatus.PAID;
let refunded = false;
if (refundable) {
  if (order.stripePaymentIntentId && order.tenant?.stripeConnectAccountId && this.payments.canRefund()) {
    await this.payments.refundOrder(order); // rebenta → erro sobe ao painel, pedido intacto
    refunded = true;
  } else {
    this.logger.error(`Pedido ${id} ${status} sem reembolso automático — devolver à mão no Stripe.`);
  }
}
await this.prisma.order.update({
  where: { id },
  data: refunded ? { status, paymentStatus: PaymentStatus.REFUNDED } : { status },
});
```

- [ ] **Step 4: Correr — deve passar**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test orders`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/orders
git commit -m "feat(orders): reembolso Stripe ao cancelar pedido pago online"
```

---

### Task 8: Storefront — opção "Pagar com cartão / MB Way" + redireção

**Files:**
- Modify: `apps/storefront/src/app/[slug]/checkout/CheckoutClient.tsx`
- Modify: onde o tipo da loja é definido, para incluir `onlinePaymentEnabled?: boolean` (grep pelo tipo `Store`/`store` usado no checkout)
- Modify: `apps/storefront/src/app/[slug]/pedido/[token]/TrackClient.tsx` (limpar o carrinho só depois de o pagamento se confirmar — ver Step 3)

**Interfaces:**
- Consumes: `store.onlinePaymentEnabled`; a resposta de `POST /public/stores/:slug/orders` agora pode ter `checkoutUrl`.

- [ ] **Step 1: Alargar o tipo local** `type PaymentMethod = 'CASH' | 'CARD_ON_DELIVERY' | 'CARD_ONLINE';` (linha ~27).

- [ ] **Step 2: Nova `ChoiceButton`** na secção "Pagamento" (a seguir ao botão `CARD_ON_DELIVERY`, ~linha 357). O componente real é `function ChoiceButton({ active, onClick, icon, children })` — o rótulo vai como **children**, não como prop `label`. Renderizar só se `store.onlinePaymentEnabled`:

```tsx
{store.onlinePaymentEnabled && (
  <ChoiceButton active={payment === 'CARD_ONLINE'} onClick={() => setPayment('CARD_ONLINE')} icon={<CreditCard size={16} />}>
    Cartão / MB Way
  </ChoiceButton>
)}
```

(`CreditCard` já está importado do lucide, já usado no botão "Cartão na entrega".)

- [ ] **Step 3: Ramificar o `submit()`** (~linha 175). Depois do `api.post(... , { ..., paymentMethod: payment, ... })`, tratar `checkoutUrl`:

**NÃO esvaziar o carrinho antes de o cliente pagar.** O `cancel_url` da sessão (Task 3) volta para
`/{slug}/checkout?cancelado=1`: quem desistir no Stripe ou falhar o pagamento voltaria com o carrinho vazio
e tinha de refazer a encomenda toda. No caminho online o `clear()` acontece só quando o pagamento se confirma,
na página de acompanhamento (o `success_url` da Task 3 já traz `?pago=1`). O caminho offline fica igual.

```tsx
const { data } = await api.post(`/public/stores/${slug}/orders`, payload);
if (data.checkoutUrl) {
  window.location.href = data.checkoutUrl; // vai para o Stripe do restaurante (carrinho INTACTO)
  return;
}
clear();
router.push(`/${slug}/pedido/${data.trackToken}`);
```

E em `TrackClient.tsx`, limpar o carrinho quando o pedido chega confirmado. Não basta o `?pago=1` do URL
(é controlado pelo cliente e um link antigo reaberto apagaria o carrinho de outra loja): exigir também que
o carrinho seja mesmo desta loja (`useCartStore` guarda `storeSlug`) e que o pedido esteja pago.

- [ ] **Step 4: Typecheck**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/storefront typecheck`
Expected: sem erros.

- [ ] **Step 5: Commit**

```bash
git add apps/storefront/src/app/[slug]/checkout
git commit -m "feat(storefront): opcao pagar online (cartao/MB Way) no checkout"
```

---

### Task 9: Dashboard — cartão "Ligar pagamentos" (substitui o "Brevemente")

**Files:**
- Modify: `apps/dashboard/src/app/settings/page.tsx` (cartão "Pagamento online dos clientes", ~linhas 262–284)
- Modify: `apps/dashboard/src/lib/settings-hooks.ts` (novo hook `useConnectStatus`)

**Interfaces:**
- Consumes: `GET /payments/connect/status` → `{ connected, chargesEnabled }`; `POST /payments/connect/onboard` → `{ url }`; `DELETE /payments/connect`.

- [ ] **Step 1: Hook** em `settings-hooks.ts` (seguir o padrão de `useBillingConfig`):

```ts
export function useConnectStatus() {
  return useQuery({
    queryKey: ['connect-status'],
    queryFn: async () => (await api.get('/payments/connect/status')).data as { connected: boolean; chargesEnabled: boolean },
  });
}
```

- [ ] **Step 2: Substituir o cartão "Brevemente"** por uma secção que usa o hook (padrão do `BillingCard`: `api.post` → `window.location.href`):

```tsx
// Não ligado:
//   <button onClick={async () => { const { data } = await api.post('/payments/connect/onboard'); window.location.href = data.url; }}>
//     Ligar pagamentos com Stripe
//   </button>
// Ligado:
//   ✓ Pagamentos online ativos · botão "Desligar" -> api.delete('/payments/connect') + refetch
// Tratar ?connect=success|error no retorno (mesmo padrão de ?billing= já existente, ~linhas 62–71).
```

(Escrever o JSX concreto seguindo o estilo do `BillingCard` no mesmo ficheiro; copy PT-PT: "Aceita cartão e MB Way na tua loja. O dinheiro vai direto para ti, sem comissões do Menooo.")

- [ ] **Step 3: Typecheck**

Run: `PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/dashboard typecheck`
Expected: sem erros.

- [ ] **Step 4: Commit**

```bash
git add apps/dashboard/src/app/settings/page.tsx apps/dashboard/src/lib/settings-hooks.ts
git commit -m "feat(dashboard): cartao Ligar pagamentos (Stripe Connect) nas definicoes"
```

---

### Task 10: Config + verificação final

**Files:**
- Modify: `docker-compose.prod.yml` (bloco env do serviço `api`, junto às linhas do Stripe da subscrição)
- Modify: `.env.production.example`

- [ ] **Step 1: Env no compose** (padrão `${VAR:-}`, a seguir às linhas `STRIPE_*` da subscrição):

```yaml
        # Stripe Connect (pagamento online dos clientes finais) — vazio = desligado
        STRIPE_CONNECT_CLIENT_ID: ${STRIPE_CONNECT_CLIENT_ID:-}
        STRIPE_CONNECT_WEBHOOK_SECRET: ${STRIPE_CONNECT_WEBHOOK_SECRET:-}
```

(Confirmar se estas env são `environment:` (runtime) e não `build:` args — a `PaymentsService` lê-as em runtime, logo vão no bloco `environment:` do serviço `api`, como as `STRIPE_*` da subscrição.)

- [ ] **Step 2: Documentar em `.env.production.example`** as duas variáveis com um comentário curto.

- [ ] **Step 3: Verificação global** — typecheck das 3 apps + toda a suite de testes da API:

```bash
PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api typecheck && \
PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/storefront typecheck && \
PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/dashboard typecheck && \
PATH="$HOME/.local/node/bin:$HOME/Library/pnpm:$PATH" pnpm --filter @comanda/api test
```
Expected: tudo verde.

- [ ] **Step 4: Commit**

```bash
git add docker-compose.prod.yml .env.production.example
git commit -m "chore(payments): env do Stripe Connect (inerte ate haver config)"
```

---

## Notas de config (fora do plano — passo do humano no dia de ativar)

Para ligar em produção (não bloqueia a construção nem o merge): (1) ativar **Connect** na conta Stripe do Menooo e obter o **`client_id`** (Settings → Connect); (2) registar a `redirect_uri` `https://api.menooo.com/api/payments/connect/callback`; (3) criar um **webhook de eventos de contas ligadas** apontado a `https://api.menooo.com/api/payments/connect/webhook` (eventos `checkout.session.completed`, **`checkout.session.async_payment_succeeded`**, `checkout.session.expired`, `checkout.session.async_payment_failed`) e copiar o **signing secret** para `STRIPE_CONNECT_WEBHOOK_SECRET`; (4) pôr as duas variáveis no `/root/comanda/.env` + `up -d --build`.

> **Não esquecer o `async_payment_succeeded`.** Nos métodos diferidos (Multibanco/MB Way) o `checkout.session.completed` chega ainda **por pagar** e a API ignora-o de propósito; sem subscrever `checkout.session.async_payment_succeeded` o dinheiro entra e a encomenda **nunca** fica `PAID` nem chega à cozinha. O webhook tem mesmo de ser o de **eventos de contas ligadas** (Connect), não o da conta-plataforma.
