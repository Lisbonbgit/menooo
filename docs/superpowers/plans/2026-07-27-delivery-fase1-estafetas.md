# Delivery / Estafetas — Fase 1 — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para executar tarefa-a-tarefa. Os passos usam checkbox (`- [ ]`).

**Goal:** Adicionar a área de entrega — o dono gere estafetas e atribui-lhes pedidos de entrega; o estafeta vê os seus pedidos (nº, contacto, produtos, morada + Navegar) e marca "a caminho" e "entregue"; tudo isolado por loja.

**Architecture:** Backend NestJS+Prisma reutilizando o **molde da cozinha** (papel preso a um tenant + código de emparelhamento uso-único). Entidade `Courier` por loja com emparelhamento por-estafeta; `Order.courierId`; papel `COURIER`. A "app" é o dashboard Next.js em **modo estafeta** (como a cozinha é em modo cozinha) — testável no browser nesta fase; o APK é a Fase 2.

**Tech Stack:** NestJS 10, Prisma 6 (PostgreSQL), Next.js 14 (dashboard), @nestjs/throttler, argon2, jest, react-query, zustand.

## Global Constraints

- **PT-PT** em todo o texto visível ao utilizador.
- **Isolamento multi-tenant (topo):** papel `COURIER` preso à unidade via `User.courierTenantId` (imposto no `refresh()`); endpoints do dono com `@TenantId()` + `updateMany/deleteMany({ id, tenantId })`; endpoints do estafeta filtram por `tenantId` **e** pelo próprio `courierId`. Nunca confiar em id/tenant vindos do cliente.
- **Código de emparelhamento:** uso único **atómico** (`updateMany` com `pairId` no WHERE), `pairId @unique` global, hash argon2 do segredo, `MAX_ATTEMPTS=5` (lockout por tentativas), erro **sempre neutro** `Código inválido ou expirado.`, `@Throttle({ limit: 30, ttl: 60_000 })`.
- **Migração aditiva** (enum novo, colunas nullable, tabela nova). Escrita à mão + `prisma migrate deploy` (o `migrate dev` está bloqueado por drift pré-existente). `pg_dump` antes no deploy.
- **"Exige estafeta":** um pedido `DELIVERY` só pode ir `READY → OUT_FOR_DELIVERY` com `courierId` definido.
- **Navegar** usa a morada em texto (`https://www.google.com/maps/dir/?api=1&destination=<urlencoded>`), sem coordenadas.
- **Não duplicar:** reutilizar `pair-code.util.ts` (renomeado da cozinha), o molde `KitchenPairing`, `AppShell` (modo cozinha), `e2e-kitchen.mjs`.
- **Molde da cozinha (ler antes de cada tarefa relevante):** `apps/api/src/modules/auth/auth.service.ts` (`kitchenPair` ~369-448, `issueTokens` 473-497, `refresh` pin ~345-352); `apps/api/src/modules/tenants/{tenants.controller.ts,tenants.service.ts}` (endpoints kitchen); `apps/dashboard/src/components/{KitchenPairing.tsx,AppShell.tsx}`; `apps/dashboard/src/lib/auth-store.ts`; `apps/dashboard/src/lib/api.ts` (401→/pair); `apps/dashboard/src/app/pair/page.tsx`.

---

## Estrutura de ficheiros

**API (novos):**
- `apps/api/src/common/pair-code.util.ts` — renomeado de `kitchen-pair.util.ts` (funções já genéricas).
- `apps/api/src/modules/couriers/couriers.module.ts` / `.controller.ts` / `.service.ts`
- `apps/api/src/modules/couriers/dto/{create-courier.dto.ts,update-courier.dto.ts,assign-courier.dto.ts}`
- `apps/api/src/modules/couriers/courier-orders.controller.ts` (endpoints `@Roles(COURIER)`)
- `apps/api/src/modules/auth/dto/courier-pair.dto.ts`
- `apps/api/prisma/migrations/<ts>_delivery_couriers/migration.sql`
- `apps/api/scripts/e2e-delivery.mjs`

**API (modificados):** `prisma/schema.prisma`; `auth.service.ts` (+`courierPair`, TTLs/pin COURIER); `auth.controller.ts` (+`POST /auth/courier/pair`); `orders.service.ts` (+guarda, +`assignCourier`, +courier no select); `orders.controller.ts` (+`PATCH /orders/:id/courier`); `app.module.ts` (+CouriersModule); `tenants` (COURIER no `/tenants/me` mínimo).

**Dashboard (novos):**
- `apps/dashboard/src/app/delivery/page.tsx` — página de gestão de estafetas.
- `apps/dashboard/src/components/CouriersManager.tsx`
- `apps/dashboard/src/lib/couriers-hooks.ts`
- `apps/dashboard/src/app/estafeta/page.tsx` — lista de pedidos do estafeta.
- `apps/dashboard/src/app/estafeta/entrar/page.tsx` — ecrã de emparelhamento.
- `apps/dashboard/src/lib/courier-orders-hooks.ts`

**Dashboard (modificados):** `components/AppShell.tsx` (nav Delivery + modo estafeta); `lib/auth-store.ts` (+`courierDevice`); `lib/api.ts` (401→`/estafeta/entrar`); `app/orders/page.tsx` (+atribuir estafeta); `lib/types.ts` (+`courierId`/`courier` no Order).

---

## Task 1: Schema + migração (Courier, papel COURIER, Order.courierId)

**Files:**
- Modify: `apps/api/prisma/schema.prisma`
- Create: `apps/api/prisma/migrations/<ts>_delivery_couriers/migration.sql`

**Interfaces:**
- Produces: enum `UserRole.COURIER`; `model Courier { id, tenantId, name, phone?, active, sortOrder, userId?@unique, pairId?@unique, pairHash?, pairExpiresAt?, pairAttempts, pairedAt?, orders, createdAt, updatedAt }`; `User.courierTenantId String?` + `User.courier Courier?`; `Order.courierId String?` + `Order.courier Courier?`; `Tenant.couriers Courier[]`.

- [ ] **Step 1: Editar o schema.** Em `apps/api/prisma/schema.prisma`:
  - No `enum UserRole`, após `KITCHEN`, adicionar: `COURIER // estafeta emparelhado a UMA unidade (só os seus pedidos)`.
  - No `model User`, junto a `kitchenTenantId String?`, adicionar `courierTenantId String? // unidade a que o estafeta está preso` e a relação inversa `courier Courier?`; adicionar `@@index([courierTenantId])`.
  - No `model Tenant`, adicionar a relação `couriers Courier[]`.
  - No `model Order`, adicionar `courierId String?` + `courier Courier? @relation(fields: [courierId], references: [id], onDelete: SetNull)` + `@@index([courierId])`.
  - Adicionar o modelo novo:
    ```prisma
    model Courier {
      id            String    @id @default(cuid())
      tenantId      String
      tenant        Tenant    @relation(fields: [tenantId], references: [id], onDelete: Cascade)
      name          String
      phone         String?
      active        Boolean   @default(true)
      sortOrder     Int       @default(0)
      userId        String?   @unique
      user          User?     @relation(fields: [userId], references: [id], onDelete: SetNull)
      pairId        String?   @unique
      pairHash      String?
      pairExpiresAt DateTime?
      pairAttempts  Int       @default(0)
      pairedAt      DateTime?
      orders        Order[]
      createdAt     DateTime  @default(now())
      updatedAt     DateTime  @updatedAt
      @@index([tenantId])
    }
    ```

- [ ] **Step 2: Escrever a migração à mão.** Criar `apps/api/prisma/migrations/<ts>_delivery_couriers/migration.sql` (usar timestamp no formato `AAAAMMDDHHMMSS`, posterior à última em `ls apps/api/prisma/migrations`). Conteúdo (aditivo; molde: `20260722123920_dine_in_orders/migration.sql`):
  ```sql
  ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'COURIER';

  ALTER TABLE "User" ADD COLUMN "courierTenantId" TEXT;
  CREATE INDEX "User_courierTenantId_idx" ON "User"("courierTenantId");

  CREATE TABLE "Courier" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "userId" TEXT,
    "pairId" TEXT,
    "pairHash" TEXT,
    "pairExpiresAt" TIMESTAMP(3),
    "pairAttempts" INTEGER NOT NULL DEFAULT 0,
    "pairedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Courier_pkey" PRIMARY KEY ("id")
  );
  CREATE UNIQUE INDEX "Courier_userId_key" ON "Courier"("userId");
  CREATE UNIQUE INDEX "Courier_pairId_key" ON "Courier"("pairId");
  CREATE INDEX "Courier_tenantId_idx" ON "Courier"("tenantId");

  ALTER TABLE "Courier" ADD CONSTRAINT "Courier_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  ALTER TABLE "Courier" ADD CONSTRAINT "Courier_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

  ALTER TABLE "Order" ADD COLUMN "courierId" TEXT;
  CREATE INDEX "Order_courierId_idx" ON "Order"("courierId");
  ALTER TABLE "Order" ADD CONSTRAINT "Order_courierId_fkey" FOREIGN KEY ("courierId") REFERENCES "Courier"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  ```

- [ ] **Step 3: Aplicar a migração no DB local e gerar o client.**
  Run:
  ```bash
  cd apps/api && DATABASE_URL="postgresql://comanda:comanda@localhost:5433/comanda?schema=public" pnpm exec prisma migrate deploy && pnpm exec prisma generate
  ```
  Expected: "1 migration ... applied" (a nova) e "Generated Prisma Client". Se o DB local não estiver a correr, arrancar o stack local primeiro.

- [ ] **Step 4: Verificar tipos.**
  Run: `pnpm --filter @comanda/api exec tsc --noEmit`
  Expected: sem erros (os tipos `Courier`, `UserRole.COURIER`, `Order.courierId` existem).

- [ ] **Step 5: Commit.**
  ```bash
  git add apps/api/prisma/schema.prisma apps/api/prisma/migrations
  git commit -m "feat(delivery): schema Courier + papel COURIER + Order.courierId"
  ```

---

## Task 2: Renomear util + emparelhamento do estafeta (auth)

**Files:**
- Rename: `apps/api/src/common/kitchen-pair.util.ts` → `apps/api/src/common/pair-code.util.ts`
- Modify: `apps/api/src/modules/auth/auth.service.ts`, `apps/api/src/modules/auth/auth.controller.ts`
- Create: `apps/api/src/modules/auth/dto/courier-pair.dto.ts`
- Modify: qualquer import de `kitchen-pair.util` (só o `auth.service.ts` o importa).

**Interfaces:**
- Consumes: `generatePairCode`, `normalizePairCode`, `splitPairCode`, `PAIR_CODE_TTL_MS` (de `pair-code.util.ts`); `UserRole.COURIER`, `Courier` (Task 1).
- Produces: `AuthService.courierPair(rawCode): Promise<{ tenant, courier:{id,name}, user, accessToken, refreshToken }>`; rota pública `POST /auth/courier/pair`.

- [ ] **Step 1: Renomear o util e corrigir o import.**
  ```bash
  git mv apps/api/src/common/kitchen-pair.util.ts apps/api/src/common/pair-code.util.ts
  ```
  Em `apps/api/src/modules/auth/auth.service.ts`, mudar o import de `'../../common/kitchen-pair.util'` para `'../../common/pair-code.util'`. Correr `grep -rn "kitchen-pair.util" apps/api/src` e corrigir qualquer outro (não deve haver).

- [ ] **Step 2: TTLs e pin do COURIER no `issueTokens` e `refresh`.**
  Em `auth.service.ts`, `issueTokens` (~473), substituir a escolha de TTL por (mantendo o comportamento KITCHEN):
  ```ts
  const deviceAccessTtl =
    user.role === UserRole.COURIER ? (process.env.COURIER_ACCESS_TTL ?? '5m')
    : user.role === UserRole.KITCHEN ? (process.env.KITCHEN_ACCESS_TTL ?? '5m')
    : null;
  const deviceRefreshTtl =
    user.role === UserRole.COURIER ? (process.env.COURIER_REFRESH_TTL ?? '5d')
    : user.role === UserRole.KITCHEN ? (process.env.KITCHEN_REFRESH_TTL ?? '5d')
    : null;
  ```
  e usar `expiresIn: deviceAccessTtl ?? (process.env.JWT_ACCESS_TTL ?? '15m')` no access, e `parseDurationMs(deviceRefreshTtl ?? (process.env.JWT_REFRESH_TTL ?? '7d'))` no refresh.
  No `refresh` (~345), estender o pin:
  ```ts
  const activeTenantId =
    user.role === UserRole.KITCHEN ? (user.kitchenTenantId ?? null)
    : user.role === UserRole.COURIER ? (user.courierTenantId ?? null)
    : await this.resolveTenantId(user, tenantId);
  ```

- [ ] **Step 3: DTO.** Criar `apps/api/src/modules/auth/dto/courier-pair.dto.ts`:
  ```ts
  import { IsString, MinLength } from 'class-validator';
  export class CourierPairDto {
    @IsString()
    @MinLength(1)
    code!: string;
  }
  ```

- [ ] **Step 4: `courierPair` no `auth.service.ts`.** Adicionar (molde: `kitchenPair`, mas por `Courier`):
  ```ts
  /** Emparelha um estafeta com um código de uso-único. Resposta NEUTRA em qualquer falha. */
  async courierPair(rawCode: string) {
    const invalid = () => new UnauthorizedException('Código inválido ou expirado.');
    const parsed = splitPairCode(normalizePairCode(rawCode));
    if (!parsed) throw invalid();

    const courier = await this.prisma.courier.findUnique({ where: { pairId: parsed.id } });
    if (!courier || !courier.pairHash || !courier.pairExpiresAt) throw invalid();
    if (courier.pairExpiresAt.getTime() < Date.now()) throw invalid();
    if (courier.pairAttempts >= MAX_ATTEMPTS) throw invalid();
    if (!courier.active) throw invalid();

    const ok = await argon2.verify(courier.pairHash, parsed.secret).catch(() => false);
    if (!ok) {
      await this.prisma.courier.update({ where: { id: courier.id }, data: { pairAttempts: { increment: 1 } } });
      throw invalid();
    }

    const tenant = await this.prisma.tenant.findUnique({ where: { id: courier.tenantId } });
    if (!tenant) throw invalid();
    const account = await this.prisma.account.findUnique({ where: { id: tenant.accountId }, select: { status: true } });
    if (account?.status === 'BANNED') throw invalid();

    // uso-único ATÓMICO
    const consumed = await this.prisma.courier.updateMany({
      where: { id: courier.id, pairId: parsed.id },
      data: { pairId: null, pairHash: null, pairExpiresAt: null, pairAttempts: 0, pairedAt: new Date() },
    });
    if (consumed.count === 0) throw invalid();

    // um User COURIER por estafeta — reutiliza o já ligado, senão cria e liga
    let user = courier.userId
      ? await this.prisma.user.findUnique({ where: { id: courier.userId } })
      : null;
    if (!user) {
      user = await this.prisma.user.create({
        data: {
          accountId: tenant.accountId,
          email: `courier-${courier.id}@menooo.local`,
          passwordHash: await argon2.hash(randomBytes(32).toString('hex')),
          name: courier.name,
          role: UserRole.COURIER,
          courierTenantId: tenant.id,
          emailVerifiedAt: new Date(),
        },
      });
      await this.prisma.courier.update({ where: { id: courier.id }, data: { userId: user.id } });
    }

    const tokens = await this.issueTokens(user, tenant.id);
    return {
      tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug },
      courier: { id: courier.id, name: courier.name },
      user: this.sanitizeUser(user),
      ...tokens,
    };
  }
  ```

- [ ] **Step 5: Rota pública.** Em `auth.controller.ts`, junto ao `kitchenPair` (~81), adicionar (importar `CourierPairDto`):
  ```ts
  /** Emparelha o telemóvel do estafeta com um código de uso-único (throttle dedicado). */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('courier/pair')
  courierPair(@Body() dto: CourierPairDto) {
    return this.auth.courierPair(dto.code);
  }
  ```

- [ ] **Step 6: Verificar tipos.**
  Run: `pnpm --filter @comanda/api exec tsc --noEmit`
  Expected: sem erros.

- [ ] **Step 7: Commit.**
  ```bash
  git add apps/api/src/common/pair-code.util.ts apps/api/src/modules/auth
  git commit -m "feat(delivery): emparelhamento do estafeta (POST /auth/courier/pair) + TTLs/pin COURIER"
  ```

---

## Task 3: Módulo `couriers` do dono (CRUD + código + desemparelhar)

**Files:**
- Create: `apps/api/src/modules/couriers/{couriers.module.ts,couriers.controller.ts,couriers.service.ts}`
- Create: `apps/api/src/modules/couriers/dto/{create-courier.dto.ts,update-courier.dto.ts}`
- Modify: `apps/api/src/app.module.ts` (registar `CouriersModule`)

**Interfaces:**
- Consumes: `pair-code.util` (`generatePairCode`, `PAIR_CODE_TTL_MS`), `@TenantId()`, `@Roles`, `RolesGuard`.
- Produces: rotas `GET/POST/PATCH/DELETE /couriers`, `POST /couriers/:id/pair-code` (`{ display }`), `GET /couriers/:id` (status), `DELETE /couriers/:id/pair`.

- [ ] **Step 1: DTOs.**
  `create-courier.dto.ts`:
  ```ts
  import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
  export class CreateCourierDto {
    @IsString() @MinLength(1) @MaxLength(60) name!: string;
    @IsOptional() @IsString() @MaxLength(30) phone?: string;
  }
  ```
  `update-courier.dto.ts`:
  ```ts
  import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
  export class UpdateCourierDto {
    @IsOptional() @IsString() @MinLength(1) @MaxLength(60) name?: string;
    @IsOptional() @IsString() @MaxLength(30) phone?: string;
    @IsOptional() @IsBoolean() active?: boolean;
  }
  ```

- [ ] **Step 2: Serviço.** `couriers.service.ts` (padrão tenancy `updateMany/deleteMany({id,tenantId})`; código: molde `TenantsService.generateKitchenPairCode`):
  ```ts
  import { Injectable, NotFoundException } from '@nestjs/common';
  import * as argon2 from 'argon2';
  import { Prisma } from '@prisma/client';
  import { PrismaService } from '../../prisma/prisma.service';
  import { generatePairCode, PAIR_CODE_TTL_MS } from '../../common/pair-code.util';
  import { CreateCourierDto } from './dto/create-courier.dto';
  import { UpdateCourierDto } from './dto/update-courier.dto';

  @Injectable()
  export class CouriersService {
    constructor(private readonly prisma: PrismaService) {}

    async list(tenantId: string) {
      const rows = await this.prisma.courier.findMany({
        where: { tenantId },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        include: { user: { select: { refreshTokens: { where: { revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } } } } },
      });
      return rows.map((c) => ({
        id: c.id, name: c.name, phone: c.phone, active: c.active, sortOrder: c.sortOrder,
        paired: (c.user?.refreshTokens.length ?? 0) > 0, pairedAt: c.pairedAt,
        pendingCode: !!c.pairId,
      }));
    }

    async create(tenantId: string, dto: CreateCourierDto) {
      const max = await this.prisma.courier.aggregate({ where: { tenantId }, _max: { sortOrder: true } });
      const courier = await this.prisma.courier.create({
        data: { tenantId, name: dto.name.trim(), phone: dto.phone?.trim() || null, sortOrder: (max._max.sortOrder ?? 0) + 1 },
      });
      return { id: courier.id, name: courier.name, phone: courier.phone, active: courier.active, sortOrder: courier.sortOrder, paired: false, pairedAt: null, pendingCode: false };
    }

    async update(tenantId: string, id: string, dto: UpdateCourierDto) {
      const data: Prisma.CourierUpdateManyMutationInput = {};
      if (dto.name !== undefined) data.name = dto.name.trim();
      if (dto.phone !== undefined) data.phone = dto.phone?.trim() || null;
      if (dto.active !== undefined) data.active = dto.active;
      const res = await this.prisma.courier.updateMany({ where: { id, tenantId }, data });
      if (res.count === 0) throw new NotFoundException('Estafeta não encontrado.');
      return { ok: true };
    }

    async remove(tenantId: string, id: string) {
      // revoga a sessão do estafeta (se emparelhado) antes de apagar
      const courier = await this.prisma.courier.findFirst({ where: { id, tenantId }, select: { userId: true } });
      if (!courier) throw new NotFoundException('Estafeta não encontrado.');
      if (courier.userId) await this.prisma.refreshToken.deleteMany({ where: { userId: courier.userId } });
      await this.prisma.courier.deleteMany({ where: { id, tenantId } });
      return { ok: true };
    }

    async pairCode(tenantId: string, id: string) {
      const courier = await this.prisma.courier.findFirst({ where: { id, tenantId }, select: { id: true } });
      if (!courier) throw new NotFoundException('Estafeta não encontrado.');
      for (let attempt = 0; attempt < 3; attempt++) {
        const { id: pairId, secret, display } = generatePairCode();
        try {
          await this.prisma.courier.update({
            where: { id },
            data: { pairId, pairHash: await argon2.hash(secret), pairExpiresAt: new Date(Date.now() + PAIR_CODE_TTL_MS), pairAttempts: 0 },
          });
          return { display };
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
          throw e;
        }
      }
      throw new Error('Não foi possível gerar o código. Tenta de novo.');
    }

    async unpair(tenantId: string, id: string) {
      const courier = await this.prisma.courier.findFirst({ where: { id, tenantId }, select: { userId: true } });
      if (!courier) throw new NotFoundException('Estafeta não encontrado.');
      if (courier.userId) await this.prisma.refreshToken.deleteMany({ where: { userId: courier.userId } });
      await this.prisma.courier.updateMany({ where: { id, tenantId }, data: { pairId: null, pairHash: null, pairExpiresAt: null, pairAttempts: 0 } });
      return { ok: true };
    }
  }
  ```

- [ ] **Step 3: Controller.** `couriers.controller.ts`:
  ```ts
  import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
  import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
  import { UserRole } from '@prisma/client';
  import { CouriersService } from './couriers.service';
  import { CreateCourierDto } from './dto/create-courier.dto';
  import { UpdateCourierDto } from './dto/update-courier.dto';
  import { Roles } from '../../common/decorators/roles.decorator';
  import { RolesGuard } from '../../common/guards/roles.guard';
  import { TenantId } from '../../common/decorators/tenant-id.decorator';

  @ApiTags('couriers')
  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.OWNER, UserRole.STAFF)
  @Controller('couriers')
  export class CouriersController {
    constructor(private readonly couriers: CouriersService) {}

    @Get()
    list(@TenantId() tenantId: string) { return this.couriers.list(tenantId); }

    @Roles(UserRole.OWNER)
    @Post()
    create(@TenantId() tenantId: string, @Body() dto: CreateCourierDto) { return this.couriers.create(tenantId, dto); }

    @Roles(UserRole.OWNER)
    @Patch(':id')
    update(@TenantId() tenantId: string, @Param('id') id: string, @Body() dto: UpdateCourierDto) { return this.couriers.update(tenantId, id, dto); }

    @Roles(UserRole.OWNER)
    @Delete(':id')
    remove(@TenantId() tenantId: string, @Param('id') id: string) { return this.couriers.remove(tenantId, id); }

    @Roles(UserRole.OWNER)
    @Post(':id/pair-code')
    pairCode(@TenantId() tenantId: string, @Param('id') id: string) { return this.couriers.pairCode(tenantId, id); }

    @Roles(UserRole.OWNER)
    @Delete(':id/pair')
    unpair(@TenantId() tenantId: string, @Param('id') id: string) { return this.couriers.unpair(tenantId, id); }
  }
  ```

- [ ] **Step 4: Módulo + registo.** `couriers.module.ts`:
  ```ts
  import { Module } from '@nestjs/common';
  import { CouriersController } from './couriers.controller';
  import { CouriersService } from './couriers.service';
  import { PrismaModule } from '../../prisma/prisma.module';

  @Module({ imports: [PrismaModule], controllers: [CouriersController], providers: [CouriersService] })
  export class CouriersModule {}
  ```
  Em `app.module.ts`, importar e adicionar `CouriersModule` ao array `imports` (confirmar o nome real do `PrismaModule`/`PrismaService` seguindo um módulo vizinho, ex. `dine-tables.module.ts`).

- [ ] **Step 5: Verificar tipos.** Run: `pnpm --filter @comanda/api exec tsc --noEmit` — Expected: sem erros.

- [ ] **Step 6: Commit.**
  ```bash
  git add apps/api/src/modules/couriers apps/api/src/app.module.ts
  git commit -m "feat(delivery): módulo couriers (CRUD + código de emparelhamento + desemparelhar)"
  ```

---

## Task 4: Atribuição + guarda "exige estafeta" + courier nas projeções

**Files:**
- Modify: `apps/api/src/modules/orders/orders.service.ts`, `apps/api/src/modules/orders/orders.controller.ts`
- Create: `apps/api/src/modules/orders/dto/assign-courier.dto.ts`

**Interfaces:**
- Consumes: `OrderStatus`, `OrderType` (Prisma), `updateStatus` existente.
- Produces: `OrdersService.assignCourier(tenantId, id, courierId|null)`; rota `PATCH /orders/:id/courier`; `listForTenant`/`getForTenant` passam a incluir `courier: { id, name }`; a guarda em `updateStatus`.

- [ ] **Step 1: DTO.** `assign-courier.dto.ts`:
  ```ts
  import { IsOptional, IsString } from 'class-validator';
  export class AssignCourierDto {
    @IsOptional() @IsString() courierId!: string | null;
  }
  ```

- [ ] **Step 2: Guarda "exige estafeta" no `updateStatus`.** Em `orders.service.ts`, dentro de `updateStatus`, logo a seguir ao bloco `if (!TRANSITIONS[...].includes(status)) {...}`:
  ```ts
  if (
    status === OrderStatus.OUT_FOR_DELIVERY &&
    order.type === OrderType.DELIVERY &&
    !order.courierId
  ) {
    throw new BadRequestException('Atribui um estafeta antes de enviar para entrega.');
  }
  ```
  (Confirmar que `OrderType` está importado de `@prisma/client` no topo; se não, adicionar.)

- [ ] **Step 3: `assignCourier`.** Em `orders.service.ts`:
  ```ts
  async assignCourier(tenantId: string, id: string, courierId: string | null) {
    const order = await this.prisma.order.findFirst({ where: { id, tenantId } });
    if (!order) throw new NotFoundException('Encomenda não encontrada.');
    if (order.type !== OrderType.DELIVERY) throw new BadRequestException('Só pedidos de entrega têm estafeta.');
    if (courierId) {
      const courier = await this.prisma.courier.findFirst({ where: { id: courierId, tenantId, active: true }, select: { id: true } });
      if (!courier) throw new BadRequestException('Estafeta inválido.');
    }
    await this.prisma.order.updateMany({ where: { id, tenantId }, data: { courierId } });
    const updated = await this.getForTenant(tenantId, id);
    this.gateway.emitOrderUpdated(tenantId, updated);
    return updated;
  }
  ```

- [ ] **Step 4: Incluir `courier` nas projeções.** Em `listForTenant` e `getForTenant`, no `include`, adicionar `courier: { select: { id: true, name: true } }` (a par do `dineTable` já existente).

- [ ] **Step 5: Rota no controller.** Em `orders.controller.ts` (importar `AssignCourierDto`), adicionar (classe já `@Roles(OWNER, STAFF)`):
  ```ts
  @Patch(':id/courier')
  assignCourier(@TenantId() tenantId: string, @Param('id') id: string, @Body() dto: AssignCourierDto) {
    return this.orders.assignCourier(tenantId, id, dto.courierId ?? null);
  }
  ```

- [ ] **Step 6: Verificar tipos.** Run: `pnpm --filter @comanda/api exec tsc --noEmit` — Expected: sem erros.

- [ ] **Step 7: Commit.**
  ```bash
  git add apps/api/src/modules/orders
  git commit -m "feat(delivery): atribuir estafeta + guarda exige-estafeta + courier nas projeções"
  ```

---

## Task 5: Endpoints do estafeta (`@Roles(COURIER)`) + /tenants/me

**Files:**
- Create: `apps/api/src/modules/couriers/courier-orders.controller.ts`
- Modify: `apps/api/src/modules/couriers/couriers.service.ts`, `apps/api/src/modules/couriers/couriers.module.ts`
- Modify: o método `GET /tenants/me` (adicionar `UserRole.COURIER` ao `@Roles`)

**Interfaces:**
- Consumes: `CurrentUser`/`@TenantId`, `OrdersService.updateStatus`, `OrderStatus`.
- Produces: `GET /courier/orders`, `PATCH /courier/orders/:id/status`; `CouriersService.myOrders(userId, tenantId)`, `CouriersService.myOrderStatus(userId, tenantId, id, status)`.

- [ ] **Step 1: Resolver o estafeta + métodos no serviço.** Em `couriers.service.ts`, injetar também `OrdersService` (adicionar `OrdersModule`/export ou importar o serviço — seguir como outro módulo reutiliza um serviço; se `OrdersService` não estiver exportado, importar `OrdersModule` em `couriers.module.ts`). Adicionar:
  ```ts
  private async resolveCourier(userId: string, tenantId: string) {
    const courier = await this.prisma.courier.findFirst({ where: { userId, tenantId }, select: { id: true } });
    if (!courier) throw new ForbiddenException('Sessão de estafeta inválida.');
    return courier.id;
  }

  async myOrders(userId: string, tenantId: string) {
    const courierId = await this.resolveCourier(userId, tenantId);
    return this.prisma.order.findMany({
      where: { tenantId, courierId, status: { in: [OrderStatus.READY, OrderStatus.OUT_FOR_DELIVERY] } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, number: true, status: true, type: true, createdAt: true,
        customerName: true, customerPhone: true,
        deliveryAddress: true, deliveryCity: true, deliveryZipCode: true, notes: true,
        total: true, paymentMethod: true, changeFor: true,
        items: { select: { name: true, quantity: true, modifiers: { select: { name: true } } } },
      },
    });
  }

  async myOrderStatus(userId: string, tenantId: string, id: string, status: OrderStatus) {
    const courierId = await this.resolveCourier(userId, tenantId);
    if (status !== OrderStatus.OUT_FOR_DELIVERY && status !== OrderStatus.COMPLETED) {
      throw new BadRequestException('Estado não permitido.');
    }
    const owns = await this.prisma.order.findFirst({ where: { id, tenantId, courierId }, select: { id: true } });
    if (!owns) throw new NotFoundException('Encomenda não encontrada.');
    return this.orders.updateStatus(tenantId, id, status); // reusa transições + emails + socket
  }
  ```
  (Importar `ForbiddenException`, `BadRequestException`, `NotFoundException`, `OrderStatus`, e injetar `private readonly orders: OrdersService` no construtor.)

- [ ] **Step 2: Controller do estafeta.** `courier-orders.controller.ts` (reutiliza `UpdateStatusDto` dos orders):
  ```ts
  import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
  import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
  import { UserRole } from '@prisma/client';
  import { CouriersService } from './couriers.service';
  import { UpdateStatusDto } from '../orders/dto/update-status.dto';
  import { Roles } from '../../common/decorators/roles.decorator';
  import { RolesGuard } from '../../common/guards/roles.guard';
  import { TenantId } from '../../common/decorators/tenant-id.decorator';
  import { CurrentUser } from '../../common/decorators/current-user.decorator';
  import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';

  @ApiTags('courier')
  @ApiBearerAuth()
  @UseGuards(RolesGuard)
  @Roles(UserRole.COURIER)
  @Controller('courier')
  export class CourierOrdersController {
    constructor(private readonly couriers: CouriersService) {}

    @Get('orders')
    myOrders(@CurrentUser() user: AuthenticatedUser, @TenantId() tenantId: string) {
      return this.couriers.myOrders(user.id, tenantId);
    }

    @Patch('orders/:id/status')
    myOrderStatus(@CurrentUser() user: AuthenticatedUser, @TenantId() tenantId: string, @Param('id') id: string, @Body() dto: UpdateStatusDto) {
      return this.couriers.myOrderStatus(user.id, tenantId, id, dto.status);
    }
  }
  ```
  (Confirmar a assinatura exata de `@CurrentUser`/`AuthenticatedUser` seguindo `orders`/`auth` — usar o mesmo import path e o campo do id, ex. `user.id` ou `user.userId`.) Registar `CourierOrdersController` em `couriers.module.ts` (controllers array) e importar `OrdersModule`.

- [ ] **Step 3: COURIER no `/tenants/me`.** No `tenants.controller.ts`, no método `GET /tenants/me` (o mínimo), adicionar `UserRole.COURIER` ao `@Roles(...)` (a par de KITCHEN). Verificar que a projeção devolvida não expõe dados a mais (é a mesma mínima já usada por KITCHEN).

- [ ] **Step 4: Verificar tipos.** Run: `pnpm --filter @comanda/api exec tsc --noEmit` — Expected: sem erros.

- [ ] **Step 5: Commit.**
  ```bash
  git add apps/api/src/modules/couriers apps/api/src/modules/tenants
  git commit -m "feat(delivery): endpoints do estafeta (ver/atualizar os seus pedidos) + COURIER em /tenants/me"
  ```

---

## Task 6: e2e-delivery (fluxo completo + isolamento)

**Files:**
- Create: `apps/api/scripts/e2e-delivery.mjs`

**Interfaces:**
- Consumes: todos os endpoints das Tasks 2–5. Molde: `apps/api/scripts/e2e-kitchen.mjs` (mesma base HTTP, criação de tenant/login, asserts).

- [ ] **Step 1: Escrever o e2e.** `e2e-delivery.mjs` — ler `e2e-kitchen.mjs` para a base (BASE_URL, helper `api()`, login do dono). Cobrir, com contadores de checks (padrão dos outros e2e):
  1. **Setup:** criar/usar 2 tenants (A e B) com um pedido `DELIVERY` em cada (via criação pública ou seed); login do dono de A.
  2. **CRUD:** `POST /couriers` (A cria "João"), `GET /couriers` (aparece, `paired:false`), `PATCH` (muda telefone/active), verificar tenancy (dono de B não vê/edita o de A).
  3. **Emparelhamento:** `POST /couriers/:id/pair-code` → `display`; `POST /auth/courier/pair {code}` → tokens + `courier.id`; 2º uso do mesmo código → 401 neutro; código errado incrementa attempts; `refresh` mantém a unidade (não muda com `tenantId` do cliente).
  4. **Atribuição + guarda:** avançar o pedido de A até `READY`; `PATCH /orders/:id/status {OUT_FOR_DELIVERY}` **sem** estafeta → 400; `PATCH /orders/:id/courier {courierId}` → ok; agora `OUT_FOR_DELIVERY` (via estafeta) → ok.
  5. **Endpoints do estafeta (com o token do estafeta de A):** `GET /courier/orders` → só o pedido atribuído a ELE; `PATCH /courier/orders/:id/status {COMPLETED}` → ok; um pedido não-atribuído → 404; `{PREPARING}` → 400 (estado não permitido).
  6. **Isolamento:** o estafeta de A a atacar um pedido de B (id conhecido) → 404; atribuir a A um `courierId` de B → 400.
  7. **Apagar:** `DELETE /couriers/:id` → o pedido fica com `courierId=null` (o pedido não desaparece).

- [ ] **Step 2: Correr o e2e no stack local.**
  Run: `cd apps/api && node scripts/e2e-delivery.mjs` (com o stack local a correr).
  Expected: todos os checks a verde (`OK`), 0 falhas.

- [ ] **Step 3: Validar por mutação (1 check).** Comentar temporariamente a guarda "exige estafeta" (Task 4, Step 2), correr o e2e → o check 4 (400 sem estafeta) deve **falhar**; repor a guarda → volta a verde. (Não commitar a mutação.)

- [ ] **Step 4: Commit.**
  ```bash
  git add apps/api/scripts/e2e-delivery.mjs
  git commit -m "test(delivery): e2e do fluxo do estafeta + isolamento"
  ```

---

## Task 7: Backoffice — página Delivery + gestão de estafetas

**Files:**
- Create: `apps/dashboard/src/app/delivery/page.tsx`, `apps/dashboard/src/components/CouriersManager.tsx`, `apps/dashboard/src/lib/couriers-hooks.ts`
- Modify: `apps/dashboard/src/components/AppShell.tsx` (item de nav "Delivery")

**Interfaces:**
- Consumes: endpoints da Task 3; `api` (axios) de `@/lib/api`; react-query.
- Produces: hooks `useCouriers`, `useCreateCourier`, `useUpdateCourier`, `useDeleteCourier`, `useCourierPairCode`, `useUnpairCourier`; rota `/delivery`.

- [ ] **Step 1: Hooks.** `couriers-hooks.ts` (molde: `dine-tables-hooks.ts`): `useCouriers()` = `useQuery(['couriers'], GET /couriers)`; mutations `POST /couriers`, `PATCH /couriers/:id`, `DELETE /couriers/:id`, `POST /couriers/:id/pair-code` (devolve `{display}`), `DELETE /couriers/:id/pair` — cada uma invalida `['couriers']`. Tipos: `Courier = { id, name, phone: string|null, active, sortOrder, paired, pairedAt: string|null, pendingCode }`.

- [ ] **Step 2: Componente.** `CouriersManager.tsx` (molde visual: `DineTablesTab.tsx` + `KitchenPairing.tsx` para o bloco do código): lista de estafetas (nome, telefone, chip "Emparelhado"/"Por emparelhar", toggle ativo); "Adicionar estafeta" (nome+telefone); por estafeta "Gerar código" (mostra o `display` "XXXX-XXXX-XXXX" + expira em 10 min), "Desemparelhar", "Remover" (confirmar). Texto PT-PT. Incluir um cartão "App do estafeta" com nota *"A app Android chega em breve; para testar, abre o modo estafeta no telemóvel e usa o código."* + link para `/estafeta/entrar`.

- [ ] **Step 3: Página + nav.** `app/delivery/page.tsx`: `<AppShell title="Delivery"><CouriersManager/></AppShell>`. Em `AppShell.tsx`, no array `NAV` (linha 24), adicionar após Reservas: `{ href: '/delivery', label: 'Delivery', icon: Bike }` (importar `Bike` de `lucide-react` se ainda não estiver). O gating de KITCHEN existente (`navItems = kitchen ? ... : NAV`) já esconde tudo à cozinha; garantir que o modo estafeta (Task 9) também só vê `/estafeta`.

- [ ] **Step 4: Verificar build.** Run: `pnpm --filter @comanda/dashboard build` — Expected: compila, rota `/delivery` listada.

- [ ] **Step 5: Commit.**
  ```bash
  git add apps/dashboard/src/app/delivery apps/dashboard/src/components/CouriersManager.tsx apps/dashboard/src/lib/couriers-hooks.ts apps/dashboard/src/components/AppShell.tsx
  git commit -m "feat(delivery): página Delivery + gestão de estafetas no backoffice"
  ```

---

## Task 8: Receção — atribuir estafeta ao pedido

**Files:**
- Modify: `apps/dashboard/src/app/orders/page.tsx`, `apps/dashboard/src/lib/types.ts`, `apps/dashboard/src/lib/orders-hooks.ts`

**Interfaces:**
- Consumes: `PATCH /orders/:id/courier` (Task 4); `useCouriers` (Task 7).
- Produces: `useAssignCourier()`; UI de atribuição no pedido DELIVERY.

- [ ] **Step 1: Tipo.** Em `lib/types.ts`, no tipo `Order`, adicionar `courierId?: string | null` e `courier?: { id: string; name: string } | null`.

- [ ] **Step 2: Hook.** Em `orders-hooks.ts` (molde `useUpdateOrderStatus`): `useAssignCourier()` = `useMutation((v: { id: string; courierId: string | null }) => api.patch('/orders/'+v.id+'/courier', { courierId: v.courierId }))`.

- [ ] **Step 3: UI.** Em `orders/page.tsx`:
  - No `OrderDetails` (onde já mostra a morada quando `order.type==='DELIVERY' && order.deliveryAddress`), a seguir à morada mostrar "Estafeta: {order.courier?.name ?? '— por atribuir'}".
  - Num pedido `DELIVERY` em `READY`, mostrar um seletor de estafeta (dos `useCouriers()` ativos) + botão "Atribuir" que chama `useAssignCourier().mutateAsync({id, courierId})` e faz `setOrders` local (molde do `advance`).
  - O botão "Enviar" (OUT_FOR_DELIVERY) para DELIVERY fica **desativado** enquanto `!order.courier` (a guarda do backend é a fonte de verdade; a UI só reflete — não reimplementar a regra, só desativar o botão e mostrar dica "Atribui um estafeta primeiro").

- [ ] **Step 4: Verificar build.** Run: `pnpm --filter @comanda/dashboard build` — Expected: compila.

- [ ] **Step 5: Commit.**
  ```bash
  git add apps/dashboard/src/app/orders/page.tsx apps/dashboard/src/lib/types.ts apps/dashboard/src/lib/orders-hooks.ts
  git commit -m "feat(delivery): atribuir estafeta na Receção + Estafeta nos detalhes"
  ```

---

## Task 9: Modo estafeta (a "app" em web)

**Files:**
- Create: `apps/dashboard/src/app/estafeta/page.tsx`, `apps/dashboard/src/app/estafeta/entrar/page.tsx`, `apps/dashboard/src/lib/courier-orders-hooks.ts`
- Modify: `apps/dashboard/src/lib/auth-store.ts`, `apps/dashboard/src/lib/api.ts`, `apps/dashboard/src/components/AppShell.tsx`

**Interfaces:**
- Consumes: `POST /auth/courier/pair` (Task 2), `GET /courier/orders` + `PATCH /courier/orders/:id/status` (Task 5).
- Produces: flag `courierDevice` no store; ecrãs `/estafeta` e `/estafeta/entrar`.

- [ ] **Step 1: `courierDevice` no store.** Em `auth-store.ts`, a par de `kitchenDevice`, adicionar `courierDevice: boolean` (persist), `setCourierDevice(v)`. O `logout()` **preserva** `courierDevice` (como preserva `kitchenDevice`).

- [ ] **Step 2: 401 → /estafeta/entrar.** Em `api.ts` (interceptor 401, onde já decide `/pair` vs `/login` por `kitchenDevice`), adicionar: se `courierDevice`, destino `'/estafeta/entrar'`.

- [ ] **Step 3: Ecrã de entrar.** `app/estafeta/entrar/page.tsx` (molde `app/pair/page.tsx`): input do código → `POST /auth/courier/pair { code }` → `setAuth(...)` + `setCourierDevice(true)` → `router.replace('/estafeta')`. Erro → toast "Código inválido ou expirado.".

- [ ] **Step 4: Hooks do estafeta.** `courier-orders-hooks.ts`: `useCourierOrders()` = `useQuery(['courier-orders'], GET /courier/orders, { refetchInterval: 15000, retry: false })` (pára o polling em erro via `enabled`/`onError`); `useCourierAdvance()` = `useMutation((v:{id:string;status:'OUT_FOR_DELIVERY'|'COMPLETED'}) => api.patch('/courier/orders/'+v.id+'/status', { status: v.status }))` com invalidação de `['courier-orders']`.

- [ ] **Step 5: Ecrã dos pedidos.** `app/estafeta/page.tsx`: lista de `useCourierOrders()`, cada cartão com nº + nome; "Ligar" (`<a href={'tel:'+phone}>`); produtos+modifiers+notas; morada + "Navegar" (`<a href={'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent([address,zip,city].filter(Boolean).join(', '))} target="_blank">`); troco se `paymentMethod==='CASH' && changeFor`; botão conforme estado: `READY`→"A caminho" (`OUT_FOR_DELIVERY`), `OUT_FOR_DELIVERY`→"Entregue" (`COMPLETED`) via `useCourierAdvance`. Guard: sem token → `router.replace('/estafeta/entrar')`.

- [ ] **Step 6: AppShell modo estafeta.** Em `AppShell.tsx`, a par de `const kitchen = user?.role === 'KITCHEN'`, adicionar `const courier = user?.role === 'COURIER'`. Quando `courier`: redirecionar para `/estafeta` se `pathname` não começar por `/estafeta`; `navItems` vazio (ou só "Sair"); sem seletor de unidade/banners. O guard de rotas do dashboard não deve deixar um COURIER entrar em `/orders` etc. (espelhar a lógica de `kitchen`).

- [ ] **Step 7: Verificar build.** Run: `pnpm --filter @comanda/dashboard build` — Expected: compila; rotas `/estafeta` e `/estafeta/entrar` listadas.

- [ ] **Step 8: Commit.**
  ```bash
  git add apps/dashboard/src/app/estafeta apps/dashboard/src/lib/courier-orders-hooks.ts apps/dashboard/src/lib/auth-store.ts apps/dashboard/src/lib/api.ts apps/dashboard/src/components/AppShell.tsx
  git commit -m "feat(delivery): modo estafeta (entrar + lista de pedidos + navegar/ligar/estados)"
  ```

---

## Task 10: Verificação integrada no browser

**Files:** nenhum (verificação manual guiada; corrige onde falhar e re-commita na tarefa respetiva).

- [ ] **Step 1: Preparar.** Arrancar o stack local; login do dono; em `/delivery` criar um estafeta e "Gerar código".
- [ ] **Step 2: Modo estafeta.** Noutra aba/sessão (ou browser privado), abrir `/estafeta/entrar`, introduzir o código → deve entrar em `/estafeta` (lista vazia).
- [ ] **Step 3: Fluxo.** Criar um pedido DELIVERY na loja (checkout público); na Receção avançá-lo até `READY`; confirmar que "Enviar" está **desativado**; "Atribuir" o estafeta; confirmar que o pedido aparece no `/estafeta`; tocar "Navegar" (abre o mapa com a morada), "Ligar" (link tel:), "A caminho" → estado muda; "Entregue" → sai da lista; confirmar que a página de acompanhamento do cliente (`/[slug]/pedido/[token]`) reflete "a caminho"/"entregue".
- [ ] **Step 4: Isolamento (sanidade).** Confirmar (via o e2e da Task 6, já validado) que o estafeta só vê os seus pedidos.
- [ ] **Step 5: Registar o resultado** no relatório da tarefa (o que passou; qualquer correção feita).

---

## Notas de execução
- **Modelos:** implementadores em `sonnet`; revisor por tarefa em `sonnet`; **revisão final do ramo em `opus`**.
- **Ordem:** Tasks 1→6 (backend, sequenciais por dependência de tipos) antes de 7→9 (dashboard). Task 10 no fim.
- **Deploy (após a revisão final e aprovação do utilizador que NOMEIE o host):** migração aditiva → `pg_dump` antes; rsync `git ls-files` `--exclude .env*` sem `--delete`; `build` + `up -d` (o entrypoint corre `migrate deploy`). Confirmar `COURIER_ACCESS_TTL`/`COURIER_REFRESH_TTL` (opcionais; default 5m/5d).
