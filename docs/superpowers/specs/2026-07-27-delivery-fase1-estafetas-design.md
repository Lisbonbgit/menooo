# Delivery / Estafetas — Fase 1 — Design

**Data:** 2026-07-27
**Ramo:** `matheus-delivery-fase1`
**Estado:** aprovado no brainstorming; a aguardar revisão do spec.

## 1. Contexto

O Menooo já recebe encomendas de entrega (`OrderType.DELIVERY`) mas não tem forma de
**atribuir a entrega a um estafeta** nem uma app para o estafeta ver e atualizar o pedido no
telemóvel. Esta funcionalidade nova adiciona a **área de entrega**: o dono gere estafetas no
backoffice, atribui cada pedido de entrega a um estafeta, e o estafeta vê os seus pedidos numa app
e marca **"a caminho"** e **"entregue"**.

Dividido em **2 fases**:
- **Fase 1 (este spec):** todo o backend + a página "Delivery" no backoffice + o **modo estafeta** da
  app (a app é a casca do painel, como a cozinha) — **testável no browser**, sem o APK empacotado.
- **Fase 2 (depois):** empacotar e assinar o **APK Android** (casca Capacitor) + descarregar a app
  no backoffice + página pública. Segue o molde da Fase 3 da cozinha.

**Decisões do utilizador (brainstorming):**
1. **Estafetas individuais** — o dono adiciona cada estafeta (nome/telefone), gera um código próprio
   para cada um, e atribui cada pedido a um estafeta específico; o estafeta só vê os dele.
2. **App Android (APK)**, casca Capacitor que carrega o painel — molde exato da cozinha. (O
   empacotamento é a Fase 2; a Fase 1 entrega o modo estafeta acessível no browser.)
3. **Localização por "Navegar"** — mostra a morada + botão que abre o Google/Apple Maps do
   telemóvel. Sem coordenadas guardadas, sem migração de geocoding.
4. **Exige estafeta** — um pedido DELIVERY só pode ir `READY → OUT_FOR_DELIVERY` depois de ter um
   estafeta atribuído.

## 2. Requisito de segurança (TOPO): isolamento multi-tenant

**Nada de um estafeta/pedido de uma loja alcançar outra.** Garantido por:
- O papel **`COURIER`** fica **preso a uma unidade** — campo `User.courierTenantId`, imposto no
  `refresh()` (ignora o `tenantId` do cliente), exatamente como o `KITCHEN`/`kitchenTenantId`.
- Todos os endpoints do dono usam `@TenantId()` + `updateMany/deleteMany({ id, tenantId })` como
  barreira (nunca `findUnique+update`).
- Os endpoints do estafeta filtram **sempre** por `tenantId` (da sessão) **e** pela sua própria
  identidade de estafeta (`courierId` resolvido do utilizador autenticado) — um estafeta nunca vê
  pedidos não atribuídos a ele nem de outra loja.
- O código de emparelhamento tem `pairId @unique` global (nenhuma loja pode ter o código de outra),
  hash argon2 do segredo, consumo **atómico de uso único**, lockout por tentativas e erros neutros.
- **Teste obrigatório:** um estafeta da loja A a pedir `/courier/orders` só recebe pedidos da loja A
  atribuídos a ele; nunca pedidos de B, nem pedidos de A atribuídos a outro estafeta.

## 3. Modelo de dados (migração aditiva; `pg_dump` antes)

- `enum UserRole` ganha **`COURIER`** (aditivo). Segue o precedente da migração
  `20260715175135_kitchen_role_pairing`.
- `User` ganha `courierTenantId String?` (unidade a que o estafeta está preso; null para os outros
  papéis) + `@@index([courierTenantId])`.
- Entidade nova **`Courier`** (o estafeta), com os campos de emparelhamento **por-estafeta** (a
  cozinha tinha-os no `Tenant` porque era um dispositivo por loja; aqui é um por estafeta):
  ```prisma
  model Courier {
    id            String    @id @default(cuid())
    tenantId      String
    tenant        Tenant    @relation(fields: [tenantId], references: [id], onDelete: Cascade)
    name          String                       // ex. "João"
    phone         String?                       // opcional
    active        Boolean   @default(true)
    sortOrder     Int       @default(0)
    userId        String?   @unique             // User (role=COURIER) criado no emparelhamento
    user          User?     @relation(fields: [userId], references: [id], onDelete: SetNull)
    pairId        String?   @unique             // parte pública do código (lookup indexado)
    pairHash      String?                       // argon2 do segredo
    pairExpiresAt DateTime?
    pairAttempts  Int       @default(0)
    pairedAt      DateTime?
    orders        Order[]
    createdAt     DateTime  @default(now())
    updatedAt     DateTime  @updatedAt
    @@index([tenantId])
  }
  ```
- `Order` ganha `courierId String?` + `courier Courier? @relation(onDelete: SetNull)` +
  `@@index([courierId])`. `SET NULL` = apagar um estafeta não apaga nem quebra os pedidos.
- `Tenant` e `User` ganham as relações inversas (`couriers Courier[]`, `courier Courier?`).

Migração **aditiva** (enum novo, colunas nullable, tabela nova). Sem backfill. `pg_dump` antes.

## 4. Emparelhamento e sessão do estafeta (molde da cozinha)

- **Reutilizar** `apps/api/src/common/kitchen-pair.util.ts` (é genérico: `id` público de 4 chars +
  `secret` de 8 chars base32, TTL 10min, `normalize/split`). Renomear para um nome neutro (ex.
  `pair-code.util.ts`) e usar tanto na cozinha como no estafeta — **não duplicar**.
- **Gerar (dono):** `POST /couriers/:id/pair-code` `@Roles(OWNER)` → gera `id+secret`,
  `argon2.hash(secret)`, grava em `Courier.pair*` (attempts=0), retry em colisão de `pairId`.
  Devolve o `display` "XXXX-XXXX-XXXX" para o dono mostrar/ditar ao estafeta.
- **Consumir (app estafeta, público):** `POST /auth/courier/pair` `{ code }` — `@Public()`,
  `@Throttle({ limit: 30, ttl: 60_000 })`, erro **sempre neutro** `Código inválido ou expirado.`:
  1. normaliza/parse; lookup `Courier` por `pairId @unique` (sem scan).
  2. falha neutra se ausente/expirado/`pairAttempts >= MAX_ATTEMPTS` (=5) ou `Courier.active=false`.
  3. `argon2.verify`; se falhar, incrementa `pairAttempts` e erro neutro (lockout por tentativas).
  4. valida `Account.status !== 'BANNED'` (neutro).
  5. **consumo atómico uso-único:** `updateMany({ where: { id, pairId }, data: { pairId:null,
     pairHash:null, pairExpiresAt:null, pairedAt: now } })` — `count===0` (corrida) → neutro.
  6. cria (ou reutiliza/reata, com tratamento de corrida P2002) um `User` `role=COURIER`,
     `courierTenantId = tenant.id`, email sintético `courier-${courierId}@menooo.local`, password
     aleatória inutilizável; liga `Courier.userId`.
  7. `issueTokens(user, tenant.id)` → `{ tenant:{id,name,slug}, courier:{id,name}, user, accessToken,
     refreshToken }`.
- **TTLs curtos** (dispositivo físico; revogação por expiração, não push): env
  `COURIER_ACCESS_TTL ?? '5m'`, `COURIER_REFRESH_TTL ?? '5d'` (como a cozinha).
- **Pin no refresh:** em `AuthService.refresh()`, `activeTenantId = role===COURIER ?
  user.courierTenantId : ...` — o estafeta ignora sempre o `tenantId` do cliente.
- **Desemparelhar (dono):** `DELETE /couriers/:id/pair` `@Roles(OWNER)` → apaga os `RefreshToken`s do
  `User` ligado + limpa `Courier.pair*` (a sessão do telemóvel cai quando o access de 5min expira).

## 5. API — endpoints do dono (módulo novo `couriers`)

Todos `@TenantId()`; escrita `@Roles(OWNER)`, leitura `@Roles(OWNER, STAFF)`; tenancy por
`updateMany/deleteMany({ id, tenantId })`.
- `GET /couriers` — lista os estafetas da loja (por `sortOrder`), com estado de emparelhamento
  (paired = tem `userId` com refreshTokens ativos; `pairedAt`).
- `POST /couriers { name, phone? }` — cria um estafeta.
- `PATCH /couriers/:id { name?, phone?, active? }` — edita.
- `DELETE /couriers/:id` — apaga (os pedidos ficam com `courierId=null` por `SET NULL`); revoga a
  sessão (apaga RefreshTokens do user ligado).
- `POST /couriers/:id/pair-code` — gera o código de emparelhamento (secção 4).
- `DELETE /couriers/:id/pair` — desemparelha (secção 4).

## 6. API — atribuição e guarda "exige estafeta"

- **Atribuir:** `PATCH /orders/:id/courier { courierId | null }` `@Roles(OWNER, STAFF)`, `@TenantId`.
  Valida: o pedido é `DELIVERY` e existe (na loja); `courierId` (se não-null) pertence à loja e está
  `active`. `updateMany({ id, tenantId })`. Emite `order.updated` (a Receção já ouve o socket).
  Atribuir/reatribuir é permitido enquanto o pedido não estiver terminal.
- **Guarda "exige estafeta"** em `OrdersService.updateStatus`: se o destino é `OUT_FOR_DELIVERY` e
  `order.type === DELIVERY` e `!order.courierId` → `BadRequestException('Atribui um estafeta antes de
  enviar para entrega.')`. Aplica-se ao staff **e** ao estafeta (o do estafeta já vem atribuído, por
  isso passa). Nota: hoje `TRANSITIONS` é global e não olha ao `type`; esta guarda é a única lógica
  condicionada ao `type`, colocada no `updateStatus` (não na matriz).

## 7. API — endpoints do estafeta (`@Roles(COURIER)`, preso ao tenant)

O `courierId` do pedido resolve-se do utilizador autenticado: `Courier` onde `userId = req.user.id`
e `tenantId = req.user.tenantId`. Se não resolver → 403 neutro.
- `GET /courier/orders` — os pedidos **atribuídos a este estafeta** (`courierId = meu`,
  `tenantId = meu`) com `status ∈ { READY, OUT_FOR_DELIVERY }`, ordenados por `createdAt`. Projeção
  **com** o que o estafeta precisa para entregar (é autenticado e restrito a ELE): `number`,
  `customerName`, `customerPhone`, `deliveryAddress`, `deliveryCity`, `deliveryZipCode`, `notes`,
  `items[{name, quantity, modifiers[{name}]}]`, `total`, `paymentMethod`, `changeFor`, `type`,
  `status`, `createdAt`.
- `PATCH /courier/orders/:id/status { status }` — só aceita `OUT_FOR_DELIVERY` e `COMPLETED`, e só em
  pedidos onde `courierId = meu` e `tenantId = meu` (senão 404 neutro). Reencaminha para a mesma
  lógica de `updateStatus` (valida `TRANSITIONS`, emite `order.updated`, chama `afterStatusChange`).
  A página de acompanhamento do cliente avança **de graça** nos dois estados; quanto a email, o
  `COMPLETED` envia o email "entregue" (já existente) e o `OUT_FOR_DELIVERY` é **silencioso por
  email** (comportamento atual — não inventar um email novo nesta fase).
- `GET /tenants/me` — acrescentar `COURIER` à matriz `@Roles` da projeção mínima (nome/slug, para o
  cabeçalho da app), como já se fez para `KITCHEN`.

**Matriz `@Roles` (COURIER):** pode `GET /courier/orders`, `PATCH /courier/orders/:id/status`,
`GET /tenants/me` (mínimo). **Excluído** de tudo o resto — `/orders*` do staff, `/couriers*`,
`summary`, `catalog`, `/auth/switch`, `hours`, reservas, etc. (override por método sobre a classe,
como o KITCHEN).

## 8. Backoffice — página "Delivery" (`apps/dashboard`)

- **Nova página na navegação** `/delivery` (item "Delivery", ícone `Bike`), visível a `OWNER/STAFF`
  (guard existente do AppShell; escondida do modo estafeta e da cozinha). É uma **página própria**
  (como `/reservations`), não uma secção das Definições (as Definições são secções empilhadas).
- **Gestão de estafetas:** lista (adicionar/editar nome+telefone/ativar-desativar/remover); por
  estafeta, **"Gerar código"** que mostra o `display` "XXXX-XXXX-XXXX" (padrão do `KitchenPairing`)
  + estado (emparelhado / por emparelhar) + **"Desemparelhar"**. Hooks react-query novos
  (`useCouriers`, `useCreateCourier`, `useCourierPairCode`, ...), padrão `useLiveOrders`/mutations.
- **Descarregar a app:** cartão "App do estafeta" — na Fase 1 mostra *"em breve / abrir modo estafeta
  no browser para testar"* (o link do modo estafeta); o **APK real chega na Fase 2**.
- **Receção (`/orders`):** num pedido `DELIVERY` em `READY`, em vez de "Enviar" mostrar **"Atribuir
  estafeta"** (dropdown dos estafetas ativos) → `PATCH /orders/:id/courier`. Depois de atribuído,
  mostrar **"Estafeta: X"** no `OrderDetails` e permitir reatribuir; o "Enviar" (OUT_FOR_DELIVERY)
  fica **bloqueado** enquanto não houver estafeta (a guarda do backend é a fonte de verdade; a UI só
  reflete). O tipo `Order` (dashboard) ganha `courierId?` e `courier?: { id, name }`.

## 9. Modo estafeta (a "app", em web — testável no browser)

A app é o painel em **modo estafeta**, como a cozinha é o painel em modo cozinha:
- Flag **`courierDevice`** no `auth-store` (Zustand persist) que sobrevive ao `logout()` (o
  telemóvel desemparelhado volta ao ecrã de entrar do estafeta, não ao `/login`), a par do
  `kitchenDevice`.
- **Ecrã de entrar** `/estafeta/entrar`: input do código → `POST /auth/courier/pair` → `setAuth` +
  `setCourierDevice(true)` → navega para `/estafeta`.
- **Ecrã dos pedidos** `/estafeta`: lista de `GET /courier/orders` com **polling** react-query
  (`refetchInterval` ~15s; pára em erro), cada pedido num cartão com:
  - nº do pedido, nome do cliente;
  - **"Ligar"** (`tel:` para `customerPhone`);
  - produtos + `modifiers` + `notes`;
  - morada (address+CP+cidade) + **"Navegar"** — abre
    `https://www.google.com/maps/dir/?api=1&destination=<morada urlencoded>` (o SO abre a app de
    mapas);
  - troco a levar se `paymentMethod=CASH` e `changeFor` presente;
  - botões conforme o estado: `READY` → **"A caminho"** (`OUT_FOR_DELIVERY`); `OUT_FOR_DELIVERY` →
    **"Entregue"** (`COMPLETED`) — via `PATCH /courier/orders/:id/status`.
- `AppShell` em **modo estafeta** (quando `user.role==='COURIER'`): navegação só para `/estafeta`,
  sem seletor de unidade/banners; "Desemparelhar" local; guarda que manda para `/estafeta/entrar`.
- Interceptor 401 (`api.ts`): com `courierDevice`, o destino do logout automático é
  `/estafeta/entrar` (a par da lógica `kitchenDevice → /pair`).

## 10. Testes

- **Isolamento (obrigatório):** estafeta de A → `/courier/orders` só devolve pedidos de A atribuídos
  a ELE; nunca de B, nem de A atribuídos a outro estafeta; `PATCH /courier/orders/:id/status` num
  pedido não-seu → 404 neutro.
- **Emparelhamento:** gerar código → `pair` → sessão COURIER presa ao tenant (refresh ignora
  `tenantId` do cliente); código de uso único (2º uso → neutro); lockout às `MAX_ATTEMPTS`;
  desemparelhar → refresh falha.
- **Guarda "exige estafeta":** `READY → OUT_FOR_DELIVERY` num DELIVERY sem `courierId` → 400;
  atribuir estafeta → passa. PICKUP/DINE_IN não são afetados.
- **Atribuição:** atribuir estafeta de outra loja → recusa; atribuir a pedido não-DELIVERY → recusa;
  reatribuir muda o `courierId`; apagar o estafeta → `Order.courierId` fica null (pedido intacto).
- **Fluxo do estafeta:** ver pedido atribuído → "A caminho" (OUT_FOR_DELIVERY) → "Entregue"
  (COMPLETED); confirma que dispara os emails ao cliente e a página de acompanhamento avança.
- **e2e novo** `apps/api/scripts/e2e-delivery.mjs` (molde do `e2e-kitchen.mjs`) + verificação no
  browser (gerar código → entrar no modo estafeta → ver o pedido → Navegar/Ligar → A caminho →
  Entregue; e Receção com "Atribuir estafeta" + bloqueio sem estafeta).

## 11. Fora de âmbito / riscos

- **Fase 2:** empacotar/assinar o APK Android (casca Capacitor `com.menooo.estafeta` → painel),
  descarregar no backoffice, página pública. (A Fase 1 já entrega o modo estafeta no browser.)
- **Não entra (YAGNI):** o estafeta aceitar/recusar (só vê → a caminho → entregue); GPS ao vivo do
  estafeta no mapa do cliente; coordenadas guardadas (Navegar usa a morada em texto); múltiplos
  dispositivos por estafeta (um estafeta = uma sessão lógica, como a cozinha); o estafeta ver o total
  da loja/receita.
- **Polling** no modo estafeta (não socket) na Fase 1 — mais simples e robusto; o socket pode entrar
  depois se for preciso tempo-real. A Receção continua a usar o socket que já tem.
- Migração aditiva; `pg_dump` antes. Reutilizar `kitchen-pair.util` (renomear), o padrão
  `KitchenPairing` e o molde `e2e-kitchen` — não duplicar.
