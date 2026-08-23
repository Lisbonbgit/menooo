import { BadRequestException, HttpException, Logger } from '@nestjs/common';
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
    order: { findMany: jest.fn(), count: jest.fn(), delete: jest.fn().mockResolvedValue({}) },
    coupon: { update: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn((fn: any) => fn(tx)),
  };
  const gateway = { emitNewOrder: jest.fn(), emitOrderUpdated: jest.fn() };
  const promotions = {
    resolveDelivery: jest.fn().mockReturnValue({ feeCents: 0, minOrderCents: 0 }),
    evaluateCoupon: jest.fn(),
  };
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
  return { svc, prisma, tx, gateway, payments, promotions, tenant };
}

const dto = (
  paymentMethod: PaymentMethod,
  extra: Partial<CreatePublicOrderDto> = {},
): CreatePublicOrderDto => ({
  type: OrderType.PICKUP,
  customerName: 'Ana',
  customerPhone: '912345678',
  customerEmail: 'ana@x.pt',
  paymentMethod,
  items: [{ productId: 'p1', quantity: 1 }],
  ...extra,
});

describe('OrdersService.createPublicOrder — CARD_ONLINE', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('recusa CARD_ONLINE se a loja não tem Stripe ligado', async () => {
    const { svc, tx, payments } = make();
    // a mensagem exata importa: o guard ANTIGO já rejeitava CARD_ONLINE com
    // 'Método de pagamento indisponível.' — afirmar só BadRequestException seria verde
    // sem esta funcionalidade nenhuma.
    await expect(svc.createPublicOrder('pizzaria-demo', dto(PaymentMethod.CARD_ONLINE))).rejects.toThrow(
      'Pagamento online indisponível nesta loja.',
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
    // nunca nasce pago: o create ou não leva paymentStatus (default PENDING do schema)
    // ou leva PENDING — leve PAID e este teste fica vermelho.
    expect([undefined, PaymentStatus.PENDING]).toContain(created.data.paymentStatus);
    expect(res.paymentStatus).toBe(PaymentStatus.PENDING);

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

  it('recusa CARD_ONLINE quando o total fica abaixo do mínimo do Stripe (0,50 €)', async () => {
    // cupão de 100% + levantamento = 0,00 € a pagar. O Stripe não abre sessões abaixo
    // de 0,50 €: sem esta guarda o cliente levava um erro do gateway já com o pedido
    // gravado e o cupão queimado.
    const { svc, tx, payments, promotions } = make({
      stripeConnectAccountId: 'acct_1',
      stripeChargesEnabled: true,
    });
    promotions.evaluateCoupon.mockResolvedValue({
      valid: true,
      discountCents: 1000,
      couponId: 'c1',
      code: 'TUDOGRATIS',
    });

    const err: any = await svc
      .createPublicOrder('pizzaria-demo', dto(PaymentMethod.CARD_ONLINE, { couponCode: 'tudogratis' }))
      .catch((e) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toContain('0,50 €');
    expect(tx.order.create).not.toHaveBeenCalled();
    expect(tx.coupon.update).not.toHaveBeenCalled();
    expect(payments.createOrderCheckout).not.toHaveBeenCalled();
  });

  it('se o checkout do Stripe rebentar, desfaz o pedido e devolve a utilização do cupão', async () => {
    // Sem compensação ficava um pedido fantasma PENDING (que o painel esconde) e uma
    // utilização de cupão limitado gasta sem venda nenhuma — e o cliente com um 500 cru.
    const { svc, prisma, tx, gateway, payments, promotions } = make({
      stripeConnectAccountId: 'acct_1',
      stripeChargesEnabled: true,
    });
    promotions.evaluateCoupon.mockResolvedValue({
      valid: true,
      discountCents: 100,
      couponId: 'c1',
      code: 'MENOS1',
    });
    payments.createOrderCheckout.mockRejectedValue(new Error('Stripe em baixo'));

    const err: any = await svc
      .createPublicOrder('pizzaria-demo', dto(PaymentMethod.CARD_ONLINE, { couponCode: 'menos1' }))
      .catch((e) => e);

    // nada de 500 cru: o cliente recebe uma explicação
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).not.toBe(500);
    expect(err.message).toMatch(/pagamento/i);
    expect(err.message).not.toContain('Stripe em baixo');

    // o cupão chegou a ser consumido dentro da transação...
    expect(tx.coupon.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { usedCount: { increment: 1 } },
    });
    // ...e é devolvido, tal como o pedido fantasma é apagado
    expect(prisma.order.delete).toHaveBeenCalledWith({ where: { id: 'o1' } });
    expect(prisma.coupon.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { usedCount: { decrement: 1 } },
    });
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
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
