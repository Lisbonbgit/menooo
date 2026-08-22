import { BadRequestException } from '@nestjs/common';
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus } from '@prisma/client';
import { OrdersService } from './orders.service';
import { CreatePublicOrderDto } from './dto/create-order.dto';

/**
 * Ramo `CARD_ONLINE` da criação pública + listagem do painel.
 *
 * O que aqui se protege é dinheiro: um pedido pago online só é um pedido depois
 * de o webhook do Stripe o marcar PAID. Até lá não vai para a cozinha — nem pelo
 * websocket (emitNewOrder), nem pela listagem que o painel/tablet recarrega.
 */

const OPEN_TENANT = {
  id: 't1',
  slug: 'pizzaria-demo',
  name: 'Pizzaria Demo',
  currency: 'EUR',
  status: 'ACTIVE',
  isOpen: true,
  timezone: 'Europe/Lisbon',
  acceptsDelivery: true,
  acceptsPickup: true,
  deliveryFee: 0,
  minOrderValue: 0,
  openingHours: [],
  deliveryZones: [],
  account: { status: 'ACTIVE', lifetimeAccess: true, trialEndsAt: null, paidUntil: null },
  stripeConnectAccountId: null as string | null,
  stripeChargesEnabled: false,
};

function make(tenantOverrides: Partial<typeof OPEN_TENANT> = {}) {
  const tenant = { ...OPEN_TENANT, ...tenantOverrides };
  const tx = {
    order: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'o1', trackToken: 'tok', paymentStatus: PaymentStatus.PENDING, ...data, items: [] }),
      ),
    },
    coupon: { update: jest.fn() },
  };
  const prisma = {
    tenant: { findUnique: jest.fn().mockResolvedValue(tenant) },
    product: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'p1', name: 'Margherita', price: 10, vatRate: 23, modifierGroupLinks: [] },
      ]),
    },
    order: { findMany: jest.fn(), count: jest.fn() },
    $transaction: jest.fn((fn: any) => fn(tx)),
  };
  const gateway = { emitNewOrder: jest.fn(), emitOrderUpdated: jest.fn() };
  const promotions = { resolveDelivery: jest.fn().mockReturnValue({ feeCents: 0, minOrderCents: 0 }) };
  const mail = {};
  const payments = {
    createOrderCheckout: jest.fn().mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_1' }),
  };
  const svc = new OrdersService(
    prisma as any,
    gateway as any,
    promotions as any,
    mail as any,
    payments as any,
  );
  return { svc, prisma, tx, gateway, payments, tenant };
}

const dto = (paymentMethod: PaymentMethod): CreatePublicOrderDto => ({
  type: OrderType.PICKUP,
  customerName: 'Ana',
  customerPhone: '912345678',
  customerEmail: 'ana@x.pt',
  paymentMethod,
  items: [{ productId: 'p1', quantity: 1 }],
});

describe('OrdersService.createPublicOrder — CARD_ONLINE', () => {
  it('recusa CARD_ONLINE se a loja não tem Stripe ligado', async () => {
    const { svc, tx, payments } = make();
    await expect(svc.createPublicOrder('pizzaria-demo', dto(PaymentMethod.CARD_ONLINE))).rejects.toThrow(
      BadRequestException,
    );
    expect(tx.order.create).not.toHaveBeenCalled();
    expect(payments.createOrderCheckout).not.toHaveBeenCalled();
  });

  it('recusa CARD_ONLINE se o onboarding ficou a meio (charges desligados)', async () => {
    const { svc, tx } = make({ stripeConnectAccountId: 'acct_1', stripeChargesEnabled: false });
    await expect(svc.createPublicOrder('pizzaria-demo', dto(PaymentMethod.CARD_ONLINE))).rejects.toThrow(
      'Pagamento online indisponível nesta loja.',
    );
    expect(tx.order.create).not.toHaveBeenCalled();
  });

  it('com Stripe ligado: cria o pedido por pagar, NÃO emite para a cozinha e devolve checkoutUrl', async () => {
    const { svc, tx, gateway, payments, tenant } = make({
      stripeConnectAccountId: 'acct_1',
      stripeChargesEnabled: true,
    });
    const res = await svc.createPublicOrder('pizzaria-demo', dto(PaymentMethod.CARD_ONLINE));

    const created = tx.order.create.mock.calls[0][0];
    expect(created.data.paymentMethod).toBe(PaymentMethod.CARD_ONLINE);
    // nunca nasce pago: ou não se passa paymentStatus (default PENDING) ou passa-se PENDING
    expect(created.data.paymentStatus ?? PaymentStatus.PENDING).toBe(PaymentStatus.PENDING);

    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
    expect(payments.createOrderCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'o1', number: 1 }),
      expect.objectContaining({ id: tenant.id, stripeConnectAccountId: 'acct_1' }),
    );
    expect(res).toMatchObject({ id: 'o1', checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1' });
  });

  it('CASH mantém o comportamento de sempre: emite já e não fala com o Stripe', async () => {
    const { svc, gateway, payments } = make();
    const res = await svc.createPublicOrder('pizzaria-demo', dto(PaymentMethod.CASH));
    expect(gateway.emitNewOrder).toHaveBeenCalledTimes(1);
    expect(payments.createOrderCheckout).not.toHaveBeenCalled();
    expect('checkoutUrl' in res).toBe(false);
  });

  it('MBWAY continua indisponível', async () => {
    const { svc } = make({ stripeConnectAccountId: 'acct_1', stripeChargesEnabled: true });
    await expect(svc.createPublicOrder('pizzaria-demo', dto(PaymentMethod.MBWAY))).rejects.toThrow(
      'Método de pagamento indisponível.',
    );
  });
});

/**
 * Aplica um `where` do Prisma (só o subconjunto que estas queries usam: igualdade,
 * `{ in: [...] }`, `{ gte }` e `NOT`, que nega a conjunção do que tem dentro) a linhas
 * em memória — assim o teste prova o FILTRO e não a forma literal do objeto.
 */
function matches(where: any, row: any): boolean {
  return Object.entries(where).every(([key, cond]: [string, any]) => {
    if (key === 'NOT') return !matches(cond, row);
    if (cond && typeof cond === 'object' && Array.isArray(cond.in)) return cond.in.includes(row[key]);
    if (cond && typeof cond === 'object' && cond.gte !== undefined) return row[key] >= cond.gte;
    return row[key] === cond;
  });
}

describe('OrdersService.listForTenant — pedidos online por pagar não são pedidos', () => {
  const rows = [
    { id: 'online-pendente', tenantId: 't1', paymentMethod: PaymentMethod.CARD_ONLINE, paymentStatus: PaymentStatus.PENDING },
    { id: 'online-falhado', tenantId: 't1', paymentMethod: PaymentMethod.CARD_ONLINE, paymentStatus: PaymentStatus.FAILED },
    { id: 'online-pago', tenantId: 't1', paymentMethod: PaymentMethod.CARD_ONLINE, paymentStatus: PaymentStatus.PAID },
    { id: 'online-reembolsado', tenantId: 't1', paymentMethod: PaymentMethod.CARD_ONLINE, paymentStatus: PaymentStatus.REFUNDED },
    { id: 'dinheiro', tenantId: 't1', paymentMethod: PaymentMethod.CASH, paymentStatus: PaymentStatus.PENDING },
    { id: 'de-outra-loja', tenantId: 't2', paymentMethod: PaymentMethod.CASH, paymentStatus: PaymentStatus.PENDING },
  ];

  it('esconde CARD_ONLINE por pagar/falhado e mostra o resto', async () => {
    const { svc, prisma } = make();
    prisma.order.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(rows.filter((r) => matches(where, r))),
    );
    const list = await svc.listForTenant('t1');
    expect(list.map((o: any) => o.id)).toEqual([
      'online-pago',
      'online-reembolsado',
      'dinheiro',
    ]);
  });
});

describe('OrdersService.summaryForTenant — pedidos online por pagar não contam', () => {
  // O painel não pode contradizer-se: a mesma encomenda que a listagem esconde não
  // pode aparecer na "Receita hoje" nem nos "pedidos em curso na cozinha". Um
  // checkout abandonado não é receita nem trabalho.
  const meioDia = new Date();
  meioDia.setHours(12, 0, 0, 0);
  const row = (over: Record<string, unknown>) => ({
    tenantId: 't1',
    createdAt: meioDia,
    status: OrderStatus.PENDING,
    paymentMethod: PaymentMethod.CASH,
    paymentStatus: PaymentStatus.PENDING,
    total: 0,
    ...over,
  });
  const rows = [
    row({ id: 'online-pendente', paymentMethod: PaymentMethod.CARD_ONLINE, total: 25 }),
    row({
      id: 'online-falhado',
      paymentMethod: PaymentMethod.CARD_ONLINE,
      paymentStatus: PaymentStatus.FAILED,
      total: 40,
    }),
    row({
      id: 'online-pago',
      paymentMethod: PaymentMethod.CARD_ONLINE,
      paymentStatus: PaymentStatus.PAID,
      status: OrderStatus.PREPARING,
      total: 10,
    }),
    row({ id: 'dinheiro', total: 5 }),
    row({ id: 'dinheiro-recusado', status: OrderStatus.REJECTED, total: 100 }),
    row({ id: 'de-outra-loja', tenantId: 't2', total: 999 }),
  ];

  const wire = (prisma: any) => {
    prisma.order.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(rows.filter((r) => matches(where, r))),
    );
    prisma.order.count.mockImplementation(({ where }: any) =>
      Promise.resolve(rows.filter((r) => matches(where, r)).length),
    );
  };

  it('a receita de hoje ignora os CARD_ONLINE por pagar/falhados', async () => {
    const { svc, prisma } = make();
    wire(prisma);
    const s = await svc.summaryForTenant('t1');
    expect(s.todayRevenue).toBe(15); // 10 (online pago) + 5 (dinheiro); nunca 25/40/100/999
    expect(s.todayCount).toBe(2);
    expect(s.avgTicket7d).toBe(7.5);
    expect(s.series[s.series.length - 1]).toMatchObject({ count: 2, revenue: 15 });
  });

  it('os "pedidos em curso na cozinha" batem certo com a lista visível', async () => {
    const { svc, prisma } = make();
    wire(prisma);
    const s = await svc.summaryForTenant('t1');
    expect(s.activeCount).toBe(2); // online-pago + dinheiro
  });
});
