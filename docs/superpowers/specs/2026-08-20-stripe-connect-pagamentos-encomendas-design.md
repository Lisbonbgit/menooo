# Pagamentos online por Stripe Connect (Fase 1 — encomendas) — Design

**Data:** 2026-08-20
**Ramo:** `matheus-stripe-connect`

## Objetivo

Cada restaurante (tenant) liga a **sua própria conta Stripe** para oferecer, na loja
Menooo dele, o pagamento **online por cartão / MB Way** aos clientes finais (diners),
nas **encomendas** (entrega/levantamento). O dinheiro vai direto para o Stripe do
restaurante; o Menooo **não cobra comissão** (a receita continua a ser só a mensalidade
de €9,90). É a peça que faltava — o esquema já reserva `CARD_ONLINE`/`MBWAY` no enum
`PaymentMethod` e `paymentStatus` no `Order`, e o painel já tem o cartão "Pagamento
online dos clientes — Brevemente".

## Decisões (aprovadas)

- **Stripe Connect *Standard* via OAuth** — o restaurante liga a conta Stripe **dele**
  (login), não uma conta gerida pelo Menooo. O restaurante é o *merchant of record*:
  controla pagamentos, reembolsos, disputas e IBAN no painel Stripe próprio.
- **Cobrança direta na conta ligada** (`{ stripeAccount: <connectedId> }`), **sem
  `application_fee`** → 0% Menooo. O Stripe cobra a taxa de processamento dele ao
  restaurante (~1,5% + €0,25/cartão UE).
- **Stripe Checkout alojado** (redirect), não Payment Element embebido — sem PCI, sem
  dados de cartão a passar pelo Menooo, mobile-first, e o Stripe mostra automaticamente
  **cartão e MB Way** (métodos ativos na conta do restaurante).
- **Paga na hora, ao encomendar.** O pedido só entra na cozinha **depois de pago**.
- **Opção adicional:** "Pagar com cartão / MB Way" junta-se a Dinheiro / Cartão na
  entrega; **só aparece nas lojas que ligaram o Stripe** e têm `chargesEnabled`.
- **Fora de âmbito Fase 1:** reservas, pedidos à mesa por QR, faturação fiscal (o
  restaurante trata da sua faturação — o Menooo só trata do pagamento). Deixar o
  desenho preparado para estas fases, mas não construir.

**Separação crítica:** isto é DIFERENTE do Stripe da subscrição (Menooo a cobrar €9,90
ao restaurante, em `billing.service.ts` sobre `Account.stripeCustomerId`/
`stripeSubscriptionId`). Novo código em módulo próprio; **não** tocar no `BillingService`
nem reutilizar aqueles campos. Usa-se o MESMO `STRIPE_SECRET_KEY` (conta-plataforma),
mas em contexto de conta ligada.

## Modelo de dados (migração aditiva)

**`Tenant`** (segue o precedente dos campos de emparelhamento da cozinha — colunas
nuláveis no mesmo bloco):
- `stripeConnectAccountId String? @unique` — id da conta Stripe ligada (`acct_…`).
- `stripeChargesEnabled Boolean @default(false)` — pode receber pagamentos.
- `stripePayoutsEnabled Boolean @default(false)` — pode receber payouts (informativo).
- `stripeConnectedAt DateTime?`

**`Order`**:
- `stripePaymentIntentId String?` — id do PaymentIntent (para reembolso/estorno).
- Usar o `paymentStatus PaymentStatus @default(PENDING)` que **já existe** (enum
  `PENDING | PAID | FAILED | REFUNDED`), que hoje nunca é escrito.

Sem alterações destrutivas. `pg_dump` antes de aplicar a migração.

## Componentes

### Backend — `apps/api/src/modules/payments/` (novo módulo)
- **`PaymentsService`** — `new Stripe(process.env.STRIPE_SECRET_KEY)` (mesma init do
  billing). `isEnabled()` = `!!stripe && !!STRIPE_CONNECT_CLIENT_ID`. Métodos:
  - `startOnboarding(tenantId)` → devolve o URL de OAuth do Stripe
    (`https://connect.stripe.com/oauth/authorize?response_type=code&client_id=<CLIENT_ID>&scope=read_write&redirect_uri=<API>/connect/callback&state=<token assinado do tenantId>`).
    **Fallback:** se a conta-plataforma não tiver OAuth de Standard disponível, usa-se
    onboarding alojado equivalente (`accounts.create({ type:'standard' })` +
    `accountLinks.create({ type:'account_onboarding' })`) — mesmo resultado final (id da
    conta ligada guardado no `Tenant`), decidido no plano conforme o que a conta suporta.
  - `handleOauthCallback(code, state)` → valida o `state`, `stripe.oauth.token({ grant_type:'authorization_code', code })` → `stripe_user_id` → grava em `Tenant.stripeConnectAccountId` + `stripeChargesEnabled=true` + `stripeConnectedAt`. Redireciona para `${DASHBOARD_URL}/settings?connect=success` (ou `?connect=error`).
  - `createOrderCheckout(order, tenant)` → `stripe.checkout.sessions.create({ mode:'payment', line_items:[{ price_data:{ currency: tenant.currency, unit_amount: order.totalCents, product_data:{ name: 'Encomenda #'+order.number+' · '+tenant.name } }, quantity:1 }], success_url: '${STORE_URL}/${slug}/pedido/${trackToken}?pago=1', cancel_url: '${STORE_URL}/${slug}/checkout?cancelado=1', customer_email: order.customerEmail ?? undefined, metadata:{ orderId: order.id, tenantId: tenant.id }, payment_intent_data:{ metadata:{ orderId: order.id } }, locale:'pt' }, { stripeAccount: tenant.stripeConnectAccountId })` → devolve `session.url`. **Direct charge, sem application_fee.**
  - `handleConnectWebhook(rawBody, signature)` → `constructEvent(..., STRIPE_CONNECT_WEBHOOK_SECRET)`. Em `checkout.session.completed` (evento vem com `account` = conta ligada): ler `metadata.orderId`, **idempotente** (só age se `paymentStatus !== PAID`), grava `paymentStatus=PAID` + `stripePaymentIntentId`, e **emite o pedido para a cozinha** (`gateway.emitNewOrder(tenantId, order)`) — a emissão que o fluxo de criação NÃO fez para pedidos online. Tratar também `checkout.session.expired`/`async_payment_failed` → `paymentStatus=FAILED` (pedido não avança).
  - `refundOrder(order)` → `stripe.refunds.create({ payment_intent: order.stripePaymentIntentId }, { stripeAccount })` → `paymentStatus=REFUNDED`. Chamado quando um pedido pago online é cancelado/rejeitado no painel.
- **`PaymentsController`**:
  - `@Roles(OWNER) @Post('connect/onboard')` `@TenantId()` → `{ url }` (o painel faz `window.location.href = url`).
  - `@Public() @Get('connect/callback')` → recebe `code`+`state`, chama `handleOauthCallback`, redireciona para o painel.
  - `@Public() @Post('connect/webhook')` → webhook do Connect (usa `req.rawBody`, já ativo em `main.ts`).
  - `@Roles(OWNER) @Get('connect/status')` `@TenantId()` → `{ connected: boolean, chargesEnabled: boolean }` para o cartão do painel.
  - `@Roles(OWNER) @Delete('connect')` `@TenantId()` → desliga (limpa os campos; opcional `stripe.oauth.deauthorize`).

### Backend — alteração no fluxo de encomendas (`orders.service.ts`)
- No `createPublicOrder`: hoje `OFFLINE_METHODS = [CASH, CARD_ON_DELIVERY]` bloqueia
  online (linha ~73). Passa a: se `dto.paymentMethod === CARD_ONLINE`, **exigir**
  `tenant.stripeConnectAccountId && tenant.stripeChargesEnabled` (senão 400); criar o
  pedido com `paymentStatus=PENDING`; **NÃO** emitir para a cozinha; chamar
  `payments.createOrderCheckout(order, tenant)`; devolver na resposta
  `{ ...order, checkoutUrl }`. Para métodos offline: comportamento atual inalterado
  (emite já, sem checkoutUrl).
- Endpoint público da loja (`GET /public/stores/:slug`) passa a expor
  `onlinePaymentEnabled: boolean` (= tenant tem Connect ligado + chargesEnabled), para o
  storefront saber se mostra a opção.
- Ação de cancelar/rejeitar pedido no painel: se `paymentMethod===CARD_ONLINE && paymentStatus===PAID`, chamar `payments.refundOrder(order)` antes/junto de marcar cancelado.

### Storefront — `apps/storefront/src/app/[slug]/checkout/CheckoutClient.tsx`
- Nova `ChoiceButton` **"Pagar com cartão / MB Way"** (`CARD_ONLINE`), renderizada só se
  `store.onlinePaymentEnabled`. Alargar o tipo local `PaymentMethod` para incluir
  `'CARD_ONLINE'`.
- `submit()` ramifica: resposta com `checkoutUrl` (online) → `window.location.href =
  checkoutUrl` (vai para o Stripe); sem `checkoutUrl` (offline) → `router.push` para a
  página de acompanhamento (como hoje). O `success_url` do Stripe traz o cliente de volta
  a `/${slug}/pedido/${trackToken}?pago=1`.

### Dashboard — `apps/dashboard/src/app/settings/page.tsx`
- Substituir o cartão estático "Pagamento online dos clientes — Brevemente" (linhas
  ~262–284) por uma secção Connect, modelada no `BillingCard`:
  - Não ligado → botão **"Ligar pagamentos com Stripe"** → `POST /connect/onboard` →
    `window.location.href = url`.
  - Ligado → "✓ Pagamentos ativos" + botão "Desligar" (`DELETE /connect`).
  - Trata `?connect=success|error` no retorno (padrão já usado para `?billing=`).
- Hook novo em `settings-hooks.ts`: `useConnectStatus()` → `GET /connect/status`.

### Config / deploy (`docker-compose.prod.yml`, `.env.production.example`)
Novas variáveis, padrão `${VAR:-}` (vazias = funcionalidade desligada, como o billing):
- `STRIPE_CONNECT_CLIENT_ID` — client_id do Connect (das definições Stripe da conta-plataforma).
- `STRIPE_CONNECT_WEBHOOK_SECRET` — secret do webhook de eventos de **contas ligadas**
  (endpoint separado do webhook da subscrição).
Reutiliza-se `STRIPE_SECRET_KEY`, `DASHBOARD_URL`, `STORE_URL`, `PUBLIC_API_URL`.

## Segurança / robustez
- **Isolamento multi-tenant:** todas as rotas de dono usam `@Roles(OWNER)` + `@TenantId()`;
  a conta ligada é sempre resolvida pelo `tenantId` do token, nunca por input do cliente.
- **`state` do OAuth** assinado (JWT curto com o tenantId) para evitar CSRF/troca de conta.
- **Webhook** verificado por assinatura com secret próprio; **idempotente** (não repete o
  emitNewOrder nem duplica pagamentos).
- **Só lojas ligadas** podem criar checkout online (guard no `createPublicOrder`).
- **Nunca** emitir o pedido para a cozinha antes do `paymentStatus=PAID` no caminho online.
- Funcionalidade **inerte** sem `STRIPE_CONNECT_CLIENT_ID` (o painel não mostra "Ligar",
  o checkout não mostra a opção) — deploy seguro antes de haver config.

## Testes
- Unitários puros: `createOrderCheckout` monta a sessão com os parâmetros certos
  (currency, unit_amount = totalCents, sem application_fee, `stripeAccount` correto,
  metadata.orderId); guard do `createPublicOrder` rejeita `CARD_ONLINE` sem conta ligada;
  webhook idempotente (2º evento não re-emite); refund só em pedido PAID online.
- E2e/integração (com Stripe em modo teste + conta ligada de teste): onboarding OAuth →
  status ligado; encomenda online → checkoutUrl → (simular webhook PAID) → pedido emitido
  e `paymentStatus=PAID`; cancelar pedido pago → reembolso + `REFUNDED`.
- **NUNCA** correr e2e contra produção.

## Fora de âmbito (fases seguintes)
Pedidos à mesa por QR pagos online; sinal/depósito em reservas; Payment Element embebido;
Enhanced Conversions; faturação fiscal automática.
