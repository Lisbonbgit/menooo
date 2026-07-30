/**
 * E2e do fluxo do ESTAFETA (Delivery Fase 1, Task 6): CRUD de couriers + tenancy,
 * emparelhamento (código → pair → sessão presa ao tenant; 2º uso → neutro; lockout;
 * refresh mantém a unidade), atribuição de estafeta + guarda de OUT_FOR_DELIVERY,
 * endpoints do estafeta (GET /courier/orders, PATCH /courier/orders/:id/status),
 * ISOLAMENTO entre tenants (o estafeta de A não alcança pedidos de B; não se pode
 * atribuir a A um courier de B), apagar estafeta (courierId do pedido fica null), e a
 * projeção mínima de GET /tenants/me quando autenticado como COURIER.
 *
 * Requer a stack local: DB :5433 + API em http://localhost:3001 (build/watch).
 *   node scripts/e2e-delivery.mjs
 *
 * Self-contained (não depende da demo estar pristina): tenant A = pizzaria-demo
 * (produto já existente do seed); tenant B = nova unidade criada na conta do mesmo
 * dono (mesmo padrão do e2e-dine-in-orders.mjs — POST /tenants + ativar por prisma
 * direto [status ACTIVE + isOpen true, já que createPublicOrder chama
 * computeOpenNow] + /auth/switch), com o seu próprio produto de delivery. Cria
 * pedidos DELIVERY reais via checkout público (POST /public/stores/:slug/orders) em
 * cada tenant. Limpa o tenant B inteiro (cascade: couriers, pedidos, produtos,
 * categorias) no finally; os pedidos/estafetas criados em A (demo) ficam, mesmo
 * padrão de leftover do e2e-kitchen.mjs.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const BASE = process.env.API_URL ?? 'http://localhost:3001/api';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://comanda:comanda@localhost:5433/comanda?schema=public';
const SLUG_A = 'pizzaria-demo';
const RUN = Date.now();

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

async function req(method, path, { token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* respostas vazias */
  }
  return { status: res.status, json };
}

function jwtPayload(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

// procura recursivamente objetos que pareçam produtos (id + name + price-like)
function findProducts(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => findProducts(n, out));
  else if (node && typeof node === 'object') {
    if (node.id && node.name && ('price' in node || 'basePrice' in node)) out.push(node);
    Object.values(node).forEach((v) => findProducts(v, out));
  }
  return out;
}

async function main() {
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  let tokenA;
  const created = { tenantBId: null };

  try {
    // =========================================================================
    // 0. Setup: login do dono A + tenant B (nova unidade da mesma conta) + produto
    //    de B + 1 pedido DELIVERY real em cada tenant
    // =========================================================================
    console.log('— 0. login owner A + setup tenant B');
    const login = await req('POST', '/auth/login', {
      body: { email: 'dono@pizzaria-demo.pt', password: 'demo1234' },
    });
    check('owner A login 201', login.status === 201, `got ${login.status}`);
    tokenA = login.json?.accessToken;
    check('accessToken A obtido', !!tokenA);
    const tenantAId = jwtPayload(tokenA).tenantId;

    const unitB = await req('POST', '/tenants', {
      token: tokenA,
      body: { name: 'Delivery E2E', slug: `delivery-e2e-${RUN}` },
    });
    check('tenant B criado 201', unitB.status === 201, `got ${unitB.status} ${JSON.stringify(unitB.json)}`);
    created.tenantBId = unitB.json?.id;

    // ativar B por prisma direto: status ACTIVE (POST /tenants deixa PENDING) e
    // isOpen=true (default É false — sem isto, createPublicOrder recusa com "loja fechada")
    await prisma.tenant.update({
      where: { id: created.tenantBId },
      data: { status: 'ACTIVE', isOpen: true },
    });

    const switchRes = await req('POST', '/auth/switch', { token: tokenA, body: { tenantId: created.tenantBId } });
    check('switch para tenant B 201', switchRes.status === 201, `got ${switchRes.status}`);
    const tokenB = switchRes.json?.accessToken;
    check('accessToken B obtido', !!tokenB);
    const tenantBId = jwtPayload(tokenB).tenantId;
    check('tenantId do token B = tenant B recém-criado', tenantBId === created.tenantBId);

    console.log('— catálogo de B: 1 produto de delivery');
    const catB = await req('POST', '/catalog/categories', { token: tokenB, body: { name: `Delivery E2E ${RUN}` } });
    check('categoria de B criada 201', catB.status === 201, `got ${catB.status} ${JSON.stringify(catB.json)}`);
    const prodB = await req('POST', '/catalog/products', {
      token: tokenB,
      body: { categoryId: catB.json?.id, name: 'Pizza B E2E', price: 9 },
    });
    check('produto de B criado 201', prodB.status === 201, `got ${prodB.status} ${JSON.stringify(prodB.json)}`);
    const productB = prodB.json;

    console.log('— pedido DELIVERY real em A (demo)');
    const menuA = await req('GET', `/public/stores/${SLUG_A}/menu`);
    const productA = findProducts(menuA.json)[0];
    check('há produto na loja A (demo)', !!productA);
    const priceA = Number(productA?.price ?? productA?.basePrice ?? 0);
    // minOrderValue da demo = 10€ — garante quantidade suficiente
    const qtyA = priceA > 0 ? Math.max(1, Math.ceil(10 / priceA)) : 2;
    const deliveryOrder = (slug, productId, quantity) => ({
      items: [{ productId, quantity }],
      type: 'DELIVERY',
      customerName: 'Cliente E2E Delivery',
      customerPhone: '912345678',
      deliveryAddress: 'Rua de Teste, 123',
      deliveryCity: 'Lisboa',
      deliveryZipCode: '1000-001',
      paymentMethod: 'CASH',
    });
    const orderA = await req('POST', `/public/stores/${SLUG_A}/orders`, {
      body: deliveryOrder(SLUG_A, productA.id, qtyA),
    });
    check('pedido DELIVERY de A criado 201', orderA.status === 201, `got ${orderA.status} ${JSON.stringify(orderA.json)}`);
    check('pedido A type DELIVERY', orderA.json?.type === 'DELIVERY');
    const orderAId = orderA.json?.id;

    console.log('— um 2º pedido em A (para testar "pedido não-atribuído")');
    const orderA2 = await req('POST', `/public/stores/${SLUG_A}/orders`, {
      body: deliveryOrder(SLUG_A, productA.id, qtyA),
    });
    check('2º pedido de A criado 201', orderA2.status === 201, `got ${orderA2.status}`);
    const orderA2Id = orderA2.json?.id;

    console.log('— pedido DELIVERY real em B');
    const orderB = await req('POST', `/public/stores/${unitB.json?.slug}/orders`, {
      body: deliveryOrder(unitB.json?.slug, productB.id, 1),
    });
    check('pedido DELIVERY de B criado 201', orderB.status === 201, `got ${orderB.status} ${JSON.stringify(orderB.json)}`);
    const orderBId = orderB.json?.id;

    // =========================================================================
    // 1. CRUD de estafetas + tenancy
    // =========================================================================
    console.log('— 1. CRUD de estafetas (tenant A)');
    const createCourier = await req('POST', '/couriers', { token: tokenA, body: { name: 'João' } });
    check('POST /couriers 201', createCourier.status === 201, `got ${createCourier.status} ${JSON.stringify(createCourier.json)}`);
    check('novo courier paired=false', createCourier.json?.paired === false, JSON.stringify(createCourier.json));
    const courierAId = createCourier.json?.id;

    const listCouriersA = await req('GET', '/couriers', { token: tokenA });
    check('GET /couriers (A) 200', listCouriersA.status === 200, `got ${listCouriersA.status}`);
    check('João aparece na lista de A', listCouriersA.json?.some((c) => c.id === courierAId));

    const patchCourier = await req('PATCH', `/couriers/${courierAId}`, {
      token: tokenA,
      body: { phone: '910000001', active: true },
    });
    check('PATCH /couriers/:id (A) 200', patchCourier.status === 200, `got ${patchCourier.status}`);

    // tenancy: dono de B não vê nem edita o courier de A
    console.log('— tenancy: dono de B não vê/edita o courier de A');
    const listCouriersB = await req('GET', '/couriers', { token: tokenB });
    check('GET /couriers (B) 200', listCouriersB.status === 200, `got ${listCouriersB.status}`);
    check(
      'B não vê o courier de A na lista',
      Array.isArray(listCouriersB.json) && !listCouriersB.json.some((c) => c.id === courierAId),
      JSON.stringify(listCouriersB.json),
    );
    const patchFromB = await req('PATCH', `/couriers/${courierAId}`, { token: tokenB, body: { active: false } });
    check('*** TENANCY *** B PATCH courier de A → 404', patchFromB.status === 404, `got ${patchFromB.status}`);

    // courier de B (Ana), usado mais tarde no teste de isolamento de atribuição
    const createCourierB = await req('POST', '/couriers', { token: tokenB, body: { name: 'Ana' } });
    check('POST /couriers (B) 201', createCourierB.status === 201, `got ${createCourierB.status}`);
    const courierBId = createCourierB.json?.id;

    // =========================================================================
    // 2. Emparelhamento: código → pair → sessão presa ao tenant; 2º uso → neutro;
    //    lockout de tentativas erradas; refresh mantém a unidade
    // =========================================================================
    console.log('— 2. emparelhar o estafeta de A');
    const genA1 = await req('POST', `/couriers/${courierAId}/pair-code`, { token: tokenA });
    check('pair-code 201', genA1.status === 201, `got ${genA1.status}`);
    check('pair-code devolve display, não segredo', typeof genA1.json?.display === 'string' && !('secret' in (genA1.json ?? {})));

    const pairA1 = await req('POST', '/auth/courier/pair', { body: { code: genA1.json.display } });
    check('pair 201', pairA1.status === 201, `got ${pairA1.status} ${JSON.stringify(pairA1.json)}`);
    check('role COURIER', pairA1.json?.user?.role === 'COURIER', JSON.stringify(pairA1.json?.user));
    check('courier.id devolvido = courierAId', pairA1.json?.courier?.id === courierAId);
    check('tem refreshToken', !!pairA1.json?.refreshToken);
    check('sessão presa ao tenant A', jwtPayload(pairA1.json.accessToken).tenantId === tenantAId);

    console.log('— uso-único: reusar o mesmo código falha (neutro)');
    const reuse = await req('POST', '/auth/courier/pair', { body: { code: genA1.json.display } });
    check('reuso do código → 401', reuse.status === 401, `got ${reuse.status}`);

    console.log('— lockout: 5 tentativas erradas bloqueiam o novo código');
    const genA2 = await req('POST', `/couriers/${courierAId}/pair-code`, { token: tokenA });
    check('2º pair-code 201', genA2.status === 201, `got ${genA2.status}`);
    const code2 = genA2.json.display;
    const wrong = code2.slice(0, -4) + (code2.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    let lastWrong;
    for (let i = 0; i < 5; i++) {
      lastWrong = await req('POST', '/auth/courier/pair', { body: { code: wrong } });
      check(`tentativa errada ${i + 1} → 401`, lastWrong.status === 401, `got ${lastWrong.status}`);
    }
    const lockedTry = await req('POST', '/auth/courier/pair', { body: { code: code2 } });
    check('código certo mas bloqueado → 401', lockedTry.status === 401, `got ${lockedTry.status}`);
    // neutro: reuso, código errado e código bloqueado têm de dar a MESMA mensagem
    // (senão um atacante distingue "existe mas bloqueado" de "não existe")
    check(
      'erro neutro: reuso/errado/bloqueado → mesma mensagem',
      typeof reuse.json?.message === 'string' &&
        reuse.json.message === lastWrong.json?.message &&
        reuse.json.message === lockedTry.json?.message,
      `reuse="${reuse.json?.message}" wrong="${lastWrong.json?.message}" locked="${lockedTry.json?.message}"`,
    );

    console.log('— novo código depois do lockout → emparelha na mesma (courier reutilizado)');
    const genA3 = await req('POST', `/couriers/${courierAId}/pair-code`, { token: tokenA });
    const pairA3 = await req('POST', '/auth/courier/pair', { body: { code: genA3.json.display } });
    check('re-pair 201', pairA3.status === 201, `got ${pairA3.status} ${JSON.stringify(pairA3.json)}`);
    check('mesmo user (courier reutilizado)', pairA3.json?.user?.id === pairA1.json?.user?.id, JSON.stringify(pairA3.json?.user));
    const courierAToken = pairA3.json.accessToken;
    const courierARefresh = pairA3.json.refreshToken;

    console.log('— pin de unidade: refresh ignora tenantId de outra unidade');
    const refCourier = await req('POST', '/auth/refresh', {
      body: { refreshToken: courierARefresh, tenantId: tenantBId },
    });
    check('refresh do COURIER 201', refCourier.status === 201, `got ${refCourier.status}`);
    check('token continua preso ao tenant A (ignora tenantId do cliente)', jwtPayload(refCourier.json.accessToken).tenantId === tenantAId, `got ${jwtPayload(refCourier.json.accessToken).tenantId}`);

    // =========================================================================
    // 3. Atribuição + guarda: OUT_FOR_DELIVERY sem estafeta → 400; com → ok
    // =========================================================================
    console.log('— 3. avançar o pedido de A até READY');
    for (const status of ['ACCEPTED', 'PREPARING', 'READY']) {
      const r = await req('PATCH', `/orders/${orderAId}/status`, { token: tokenA, body: { status } });
      check(`PATCH status → ${status} 200`, r.status === 200, `got ${r.status} ${JSON.stringify(r.json)}`);
    }

    console.log('— guarda: OUT_FOR_DELIVERY sem estafeta atribuído');
    const guardNoCourier = await req('PATCH', `/orders/${orderAId}/status`, {
      token: tokenA,
      body: { status: 'OUT_FOR_DELIVERY' },
    });
    check('*** GUARDA *** OUT_FOR_DELIVERY sem estafeta → 400', guardNoCourier.status === 400, `got ${guardNoCourier.status} ${JSON.stringify(guardNoCourier.json)}`);
    check('mensagem "Atribui um estafeta"', /atribui um estafeta/i.test(guardNoCourier.json?.message ?? ''), JSON.stringify(guardNoCourier.json));

    console.log('— atribuir o estafeta e reenviar');
    const assign = await req('PATCH', `/orders/${orderAId}/courier`, { token: tokenA, body: { courierId: courierAId } });
    check('PATCH /orders/:id/courier 200', assign.status === 200, `got ${assign.status} ${JSON.stringify(assign.json)}`);
    check('pedido tem courierId = courierAId', assign.json?.courierId === courierAId, JSON.stringify(assign.json?.courierId));

    const outForDelivery = await req('PATCH', `/orders/${orderAId}/status`, { token: tokenA, body: { status: 'OUT_FOR_DELIVERY' } });
    check('OUT_FOR_DELIVERY com estafeta → 200', outForDelivery.status === 200, `got ${outForDelivery.status} ${JSON.stringify(outForDelivery.json)}`);

    // =========================================================================
    // 4. Endpoints do estafeta (token do estafeta de A)
    // =========================================================================
    console.log('— 4. GET /courier/orders (token do estafeta de A)');
    const myOrders = await req('GET', '/courier/orders', { token: courierAToken });
    check('GET /courier/orders 200', myOrders.status === 200, `got ${myOrders.status}`);
    check('só o pedido atribuído aparece', Array.isArray(myOrders.json) && myOrders.json.length === 1 && myOrders.json[0]?.id === orderAId, JSON.stringify(myOrders.json?.map((o) => o.id)));

    console.log('— estado não permitido → 400');
    const badStatus = await req('PATCH', `/courier/orders/${orderAId}/status`, { token: courierAToken, body: { status: 'PREPARING' } });
    check('*** ESTADO NÃO PERMITIDO *** PREPARING → 400', badStatus.status === 400, `got ${badStatus.status} ${JSON.stringify(badStatus.json)}`);

    console.log('— pedido não-atribuído (2º pedido de A, sem courier) → 404');
    const notMine = await req('PATCH', `/courier/orders/${orderA2Id}/status`, { token: courierAToken, body: { status: 'COMPLETED' } });
    check('*** NÃO É MEU *** pedido não-atribuído → 404', notMine.status === 404, `got ${notMine.status} ${JSON.stringify(notMine.json)}`);

    console.log('— completar o pedido atribuído');
    const complete = await req('PATCH', `/courier/orders/${orderAId}/status`, { token: courierAToken, body: { status: 'COMPLETED' } });
    check('PATCH /courier/orders/:id/status COMPLETED → 200', complete.status === 200, `got ${complete.status} ${JSON.stringify(complete.json)}`);
    check('estado devolvido COMPLETED', complete.json?.status === 'COMPLETED', JSON.stringify(complete.json?.status));

    // =========================================================================
    // 5. Isolamento entre tenants
    // =========================================================================
    console.log('— 5. isolamento: estafeta de A ataca um pedido de B (id conhecido)');
    const crossTenant = await req('PATCH', `/courier/orders/${orderBId}/status`, { token: courierAToken, body: { status: 'COMPLETED' } });
    check('*** ISOLAMENTO *** estafeta A → pedido de B → 404', crossTenant.status === 404, `got ${crossTenant.status} ${JSON.stringify(crossTenant.json)}`);

    console.log('— isolamento: GET /courier/orders de A não inclui pedido de B');
    check('pedido de B não aparece nos pedidos do estafeta de A', !myOrders.json?.some((o) => o.id === orderBId));

    console.log('— isolamento: atribuir a um pedido de A um courierId de B → 400');
    const crossAssign = await req('PATCH', `/orders/${orderA2Id}/courier`, { token: tokenA, body: { courierId: courierBId } });
    check('*** ISOLAMENTO *** atribuir courier de B a pedido de A → 400', crossAssign.status === 400, `got ${crossAssign.status} ${JSON.stringify(crossAssign.json)}`);

    // =========================================================================
    // 6. Apagar o estafeta → pedido fica com courierId=null (não desaparece)
    // =========================================================================
    console.log('— 6. apagar o estafeta de A');
    const removeCourier = await req('DELETE', `/couriers/${courierAId}`, { token: tokenA });
    check('DELETE /couriers/:id 200', removeCourier.status === 200, `got ${removeCourier.status}`);
    const orderAfterDelete = await req('GET', `/orders/${orderAId}`, { token: tokenA });
    check('pedido continua a existir', orderAfterDelete.status === 200, `got ${orderAfterDelete.status}`);
    check('*** APAGAR ESTAFETA *** courierId do pedido = null', orderAfterDelete.json?.courierId === null, JSON.stringify(orderAfterDelete.json?.courierId));

    // =========================================================================
    // EXTRA: GET /tenants/me como COURIER → projeção mínima (sem dados de conta)
    // =========================================================================
    console.log('— EXTRA: GET /tenants/me autenticado como estafeta');
    const meAsCourier = await req('GET', '/tenants/me', { token: courierAToken });
    check('GET /tenants/me (courier) 200', meAsCourier.status === 200, `got ${meAsCourier.status}`);
    check('tem id', typeof meAsCourier.json?.id === 'string');
    check('tem name', typeof meAsCourier.json?.name === 'string');
    check('tem slug', typeof meAsCourier.json?.slug === 'string');
    check('*** SEM subscription ***', !('subscription' in (meAsCourier.json ?? {})), JSON.stringify(meAsCourier.json));
    check('*** SEM stripeSubscriptionId ***', !('stripeSubscriptionId' in (meAsCourier.json ?? {})), JSON.stringify(meAsCourier.json));
    check('*** SEM paidUntil ***', !('paidUntil' in (meAsCourier.json ?? {})), JSON.stringify(meAsCourier.json));
  } catch (e) {
    console.error('erro fatal durante os testes:', e);
    failed++;
  } finally {
    // Limpeza: apagar o tenant B inteiro (cascade: couriers, pedidos, produtos, categorias).
    try {
      if (created.tenantBId) {
        await prisma.tenant.delete({ where: { id: created.tenantBId } }).catch(() => {});
      }
    } catch (e) {
      console.error('  limpeza falhou:', e?.message ?? e);
    }
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('erro fatal fora do main:', e);
  process.exit(1);
});
