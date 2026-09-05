import { BadRequestException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { OrderStatus, OrderType, PaymentMethod, PaymentStatus } from '@prisma/client';
import { OrdersService } from './orders.service';

type AnyFn = jest.Mock;

function make() {
  const base = {
    id: 'o1',
    tenantId: 't1',
    number: 42,
    type: OrderType.PICKUP,
    status: OrderStatus.PENDING,
    customerName: 'Ana',
    customerEmail: 'ana@x.pt',
    total: 17,
    courierId: null as string | null,
    items: [{ name: 'Margherita', quantity: 2, total: 17, modifiers: [] }],
  };
  const prisma = {
    order: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    courier: {
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    tenant: {
      findUnique: jest.fn().mockResolvedValue({
        name: 'Pizzaria Demo',
        slug: 'pizzaria-demo',
        phone: '912345678',
        address: 'Rua das Flores 1',
        city: 'Lisboa',
      }),
    },
  };
  const gateway = { emitOrderUpdated: jest.fn() };
  const promotions = {};
  const mail = {
    sendOrderAccepted: jest.fn().mockResolvedValue(undefined),
    sendOrderReady: jest.fn().mockResolvedValue(undefined),
    sendOrderCompleted: jest.fn().mockResolvedValue(undefined),
    sendOrderCancelled: jest.fn().mockResolvedValue(undefined),
  };
  const payments = {
    createOrderCheckout: jest.fn(),
    refundOrder: jest.fn().mockResolvedValue(undefined),
    canRefund: jest.fn().mockReturnValue(true),
    // de propósito a FALSO: o client_id do Connect só serve para o onboarding OAuth.
    // Se o reembolso voltar a depender dele, os testes de devolução abaixo caem.
    isEnabled: jest.fn().mockReturnValue(false),
  };
  const svc = new OrdersService(
    prisma as any,
    gateway as any,
    promotions as any,
    mail as any,
    payments as any,
  );
  return { svc, prisma, gateway, mail, payments, base };
}

// Deixa correr o microtask do fire-and-forget antes de afirmar.
const flush = () => new Promise((r) => setImmediate(r));

describe('OrdersService.updateStatus — emails por transição', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('PENDING→ACCEPTED envia sendOrderAccepted com o nº e o email do cliente', async () => {
    const { svc, prisma, mail, base } = make();
    prisma.order.findFirst
      .mockResolvedValueOnce({ ...base, status: OrderStatus.PENDING }) // leitura-guarda
      .mockResolvedValue({ ...base, status: OrderStatus.ACCEPTED }); // getForTenant
    await svc.updateStatus('t1', 'o1', OrderStatus.ACCEPTED);
    await flush();
    expect(mail.sendOrderAccepted).toHaveBeenCalledTimes(1);
    expect(mail.sendOrderAccepted).toHaveBeenCalledWith(
      'ana@x.pt',
      'Ana',
      expect.objectContaining({ number: 42, type: OrderType.PICKUP }),
    );
  });

  it('ACCEPTED→PREPARING não envia email nenhum', async () => {
    const { svc, prisma, mail, base } = make();
    prisma.order.findFirst
      .mockResolvedValueOnce({ ...base, status: OrderStatus.ACCEPTED })
      .mockResolvedValue({ ...base, status: OrderStatus.PREPARING });
    await svc.updateStatus('t1', 'o1', OrderStatus.PREPARING);
    await flush();
    expect(mail.sendOrderAccepted).not.toHaveBeenCalled();
    expect(mail.sendOrderReady).not.toHaveBeenCalled();
    expect(mail.sendOrderCompleted).not.toHaveBeenCalled();
    expect(mail.sendOrderCancelled).not.toHaveBeenCalled();
  });

  it('READY→COMPLETED envia sendOrderCompleted', async () => {
    const { svc, prisma, mail, base } = make();
    prisma.order.findFirst
      .mockResolvedValueOnce({ ...base, status: OrderStatus.READY })
      .mockResolvedValue({ ...base, status: OrderStatus.COMPLETED });
    await svc.updateStatus('t1', 'o1', OrderStatus.COMPLETED);
    await flush();
    expect(mail.sendOrderCompleted).toHaveBeenCalledTimes(1);
  });

  it('PENDING→REJECTED envia sendOrderCancelled', async () => {
    const { svc, prisma, mail, base } = make();
    prisma.order.findFirst
      .mockResolvedValueOnce({ ...base, status: OrderStatus.PENDING })
      .mockResolvedValue({ ...base, status: OrderStatus.REJECTED });
    await svc.updateStatus('t1', 'o1', OrderStatus.REJECTED);
    await flush();
    expect(mail.sendOrderCancelled).toHaveBeenCalledTimes(1);
  });

  it('sem customerEmail → não envia (encomenda manual/telefone)', async () => {
    const { svc, prisma, mail, base } = make();
    const semEmail = { ...base, customerEmail: null };
    prisma.order.findFirst
      .mockResolvedValueOnce({ ...semEmail, status: OrderStatus.PENDING })
      .mockResolvedValue({ ...semEmail, status: OrderStatus.ACCEPTED });
    await svc.updateStatus('t1', 'o1', OrderStatus.ACCEPTED);
    await flush();
    expect(mail.sendOrderAccepted).not.toHaveBeenCalled();
  });

  it('fire-and-forget: um erro no email NÃO parte o updateStatus', async () => {
    const { svc, prisma, mail, base } = make();
    mail.sendOrderAccepted.mockRejectedValue(new Error('SMTP em baixo'));
    prisma.order.findFirst
      .mockResolvedValueOnce({ ...base, status: OrderStatus.PENDING })
      .mockResolvedValue({ ...base, status: OrderStatus.ACCEPTED });
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.ACCEPTED);
    await flush();
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.ACCEPTED }));
  });

  it('READY leva o type no info (para o texto diferir PICKUP/DELIVERY)', async () => {
    const { svc, prisma, mail, base } = make();
    const delivery = { ...base, type: OrderType.DELIVERY };
    prisma.order.findFirst
      .mockResolvedValueOnce({ ...delivery, status: OrderStatus.PREPARING })
      .mockResolvedValue({ ...delivery, status: OrderStatus.READY });
    await svc.updateStatus('t1', 'o1', OrderStatus.READY);
    await flush();
    expect(mail.sendOrderReady).toHaveBeenCalledWith(
      'ana@x.pt',
      'Ana',
      expect.objectContaining({ type: OrderType.DELIVERY }),
    );
  });
});

describe('OrdersService.updateStatus — guarda "exige estafeta"', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('recusa READY→OUT_FOR_DELIVERY num DELIVERY sem courierId, quando a loja tem estafetas ativos', async () => {
    const { svc, prisma, base } = make();
    const delivery = { ...base, type: OrderType.DELIVERY, courierId: null, status: OrderStatus.READY };
    prisma.order.findFirst.mockResolvedValueOnce(delivery);
    prisma.courier.count.mockResolvedValueOnce(1); // a loja usa estafetas
    await expect(svc.updateStatus('t1', 'o1', OrderStatus.OUT_FOR_DELIVERY)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('permite READY→OUT_FOR_DELIVERY num DELIVERY sem courierId, quando a loja NÃO tem estafetas ativos', async () => {
    const { svc, prisma, base } = make();
    const delivery = { ...base, type: OrderType.DELIVERY, courierId: null, status: OrderStatus.READY };
    prisma.order.findFirst
      .mockResolvedValueOnce(delivery) // leitura-guarda
      .mockResolvedValue({ ...delivery, status: OrderStatus.OUT_FOR_DELIVERY }); // getForTenant
    prisma.courier.count.mockResolvedValueOnce(0); // loja sem estafetas cadastrados/ativos
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.OUT_FOR_DELIVERY);
    expect(prisma.courier.count).toHaveBeenCalledWith({ where: { tenantId: 't1', active: true } });
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { status: OrderStatus.OUT_FOR_DELIVERY },
    });
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.OUT_FOR_DELIVERY }));
  });

  it('permite READY→OUT_FOR_DELIVERY num DELIVERY com courierId atribuído', async () => {
    const { svc, prisma, base } = make();
    const delivery = { ...base, type: OrderType.DELIVERY, courierId: 'c1', status: OrderStatus.READY };
    prisma.order.findFirst
      .mockResolvedValueOnce(delivery) // leitura-guarda
      .mockResolvedValue({ ...delivery, status: OrderStatus.OUT_FOR_DELIVERY }); // getForTenant
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.OUT_FOR_DELIVERY);
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.OUT_FOR_DELIVERY }));
  });

  it('não bloqueia READY→OUT_FOR_DELIVERY num PICKUP (a guarda só se aplica a DELIVERY)', async () => {
    const { svc, prisma, base } = make();
    // PICKUP nunca deveria transitar para OUT_FOR_DELIVERY na prática, mas a guarda
    // não deve ser o motivo do erro quando type !== DELIVERY — aqui isolamos só a guarda.
    const pickup = { ...base, type: OrderType.PICKUP, courierId: null, status: OrderStatus.READY };
    prisma.order.findFirst
      .mockResolvedValueOnce(pickup)
      .mockResolvedValue({ ...pickup, status: OrderStatus.OUT_FOR_DELIVERY });
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.OUT_FOR_DELIVERY);
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.OUT_FOR_DELIVERY }));
  });
});

describe('OrdersService.assignCourier', () => {
  it('recusa atribuir estafeta a um pedido que não é DELIVERY', async () => {
    const { svc, prisma, base } = make();
    prisma.order.findFirst.mockResolvedValueOnce({ ...base, type: OrderType.PICKUP });
    await expect(svc.assignCourier('t1', 'o1', 'c1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('recusa um courier de outra loja (não encontrado no tenant)', async () => {
    const { svc, prisma, base } = make();
    prisma.order.findFirst.mockResolvedValueOnce({ ...base, type: OrderType.DELIVERY });
    prisma.courier.findFirst.mockResolvedValueOnce(null); // filtro tenantId+active exclui-o
    await expect(svc.assignCourier('t1', 'o1', 'c-outra-loja')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('recusa um courier inativo', async () => {
    const { svc, prisma, base } = make();
    prisma.order.findFirst.mockResolvedValueOnce({ ...base, type: OrderType.DELIVERY });
    prisma.courier.findFirst.mockResolvedValueOnce(null); // active: true no where exclui-o
    await expect(svc.assignCourier('t1', 'o1', 'c-inativo')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('atribui um courier válido, escreve isolado por tenantId e reemite order.updated', async () => {
    const { svc, prisma, gateway, base } = make();
    const delivery = { ...base, type: OrderType.DELIVERY };
    prisma.order.findFirst
      .mockResolvedValueOnce(delivery) // validação
      .mockResolvedValue({ ...delivery, courierId: 'c1' }); // getForTenant
    prisma.courier.findFirst.mockResolvedValueOnce({ id: 'c1' });
    prisma.order.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await svc.assignCourier('t1', 'o1', 'c1');

    expect(prisma.courier.findFirst).toHaveBeenCalledWith({
      where: { id: 'c1', tenantId: 't1', active: true },
      select: { id: true },
    });
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', tenantId: 't1' },
      data: { courierId: 'c1' },
    });
    expect(gateway.emitOrderUpdated).toHaveBeenCalledWith('t1', expect.objectContaining({ courierId: 'c1' }));
    expect(res).toEqual(expect.objectContaining({ courierId: 'c1' }));
  });

  it('desatribui (courierId = null) sem validar courier nenhum', async () => {
    const { svc, prisma, gateway, base } = make();
    const delivery = { ...base, type: OrderType.DELIVERY, courierId: 'c1' };
    prisma.order.findFirst
      .mockResolvedValueOnce(delivery)
      .mockResolvedValue({ ...delivery, courierId: null });
    prisma.order.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await svc.assignCourier('t1', 'o1', null);

    expect(prisma.courier.findFirst).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', tenantId: 't1' },
      data: { courierId: null },
    });
    expect(res).toEqual(expect.objectContaining({ courierId: null }));
    expect(gateway.emitOrderUpdated).toHaveBeenCalled();
  });

  it('trata courierId string vazia (\'\') como desatribuir: não valida e grava null', async () => {
    const { svc, prisma, base } = make();
    const delivery = { ...base, type: OrderType.DELIVERY, courierId: 'c1' };
    prisma.order.findFirst
      .mockResolvedValueOnce(delivery)
      .mockResolvedValue({ ...delivery, courierId: null });
    prisma.order.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await svc.assignCourier('t1', 'o1', '');

    expect(prisma.courier.findFirst).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', tenantId: 't1' },
      data: { courierId: null },
    });
    expect(res).toEqual(expect.objectContaining({ courierId: null }));
  });
});

describe('OrdersService.updateStatus — não se confeciona o que não está pago', () => {
  // Esconder o pedido da listagem não chega: quem souber o id (a cozinha inclusive)
  // podia aceitar e fazer uma encomenda online que nunca foi paga. A porta fecha-se
  // na máquina de estados. Recusar/cancelar tem de continuar possível — senão o
  // checkout abandonado ficava preso para sempre.
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const porPagar = (over: Record<string, unknown> = {}) => ({
    paymentMethod: PaymentMethod.CARD_ONLINE,
    paymentStatus: PaymentStatus.PENDING,
    ...over,
  });

  it('recusa PENDING→ACCEPTED num CARD_ONLINE por pagar', async () => {
    const { svc, prisma, base } = make();
    prisma.order.findFirst.mockResolvedValue({ ...base, ...porPagar(), status: OrderStatus.PENDING });
    const err: any = await svc.updateStatus('t1', 'o1', OrderStatus.ACCEPTED).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toContain('ainda não foi paga');
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('recusa ACCEPTED→PREPARING num CARD_ONLINE cujo pagamento falhou', async () => {
    const { svc, prisma, base } = make();
    prisma.order.findFirst.mockResolvedValue({
      ...base,
      ...porPagar({ paymentStatus: PaymentStatus.FAILED }),
      status: OrderStatus.ACCEPTED,
    });
    await expect(svc.updateStatus('t1', 'o1', OrderStatus.PREPARING)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('deixa RECUSAR um CARD_ONLINE por pagar (não pode ficar preso)', async () => {
    const { svc, prisma, base } = make();
    const row = { ...base, ...porPagar(), status: OrderStatus.PENDING };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.REJECTED });
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.REJECTED);
    await flush();
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PENDING },
      data: { status: OrderStatus.REJECTED },
    });
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.REJECTED }));
  });

  it('deixa CANCELAR um CARD_ONLINE por pagar', async () => {
    const { svc, prisma, base } = make();
    const row = { ...base, ...porPagar(), status: OrderStatus.ACCEPTED };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.CANCELLED });
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.CANCELLED);
    await flush();
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.CANCELLED }));
  });

  it('não estorva o caminho normal: CARD_ONLINE já PAID aceita-se como sempre', async () => {
    const { svc, prisma, base } = make();
    const row = { ...base, ...porPagar({ paymentStatus: PaymentStatus.PAID }), status: OrderStatus.PENDING };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.ACCEPTED });
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.ACCEPTED);
    await flush();
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.ACCEPTED }));
  });
});

describe('OrdersService.updateStatus — reembolso ao cancelar/recusar pedido pago online', () => {
  // Cancelar um pedido que o cliente já pagou tem de devolver o dinheiro. Mas nunca à custa
  // de prender o pedido no painel: sem forma de reembolsar (sem payment intent, sem Stripe,
  // ou o restaurante já desligou a conta) cancela-se na mesma e fica o erro no log.
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const pagoOnline = (over: Record<string, unknown> = {}) => ({
    paymentMethod: PaymentMethod.CARD_ONLINE,
    paymentStatus: PaymentStatus.PAID,
    stripePaymentIntentId: 'pi_123',
    tenant: { stripeConnectAccountId: 'acct_1' },
    ...over,
  });

  it('ACCEPTED→CANCELLED de um CARD_ONLINE pago devolve o dinheiro e marca REFUNDED', async () => {
    const { svc, prisma, payments, base } = make();
    const row = { ...base, ...pagoOnline(), status: OrderStatus.ACCEPTED };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.CANCELLED });
    await svc.updateStatus('t1', 'o1', OrderStatus.CANCELLED);
    await flush();
    expect(payments.refundOrder).toHaveBeenCalledTimes(1);
    expect(payments.refundOrder).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'o1', stripePaymentIntentId: 'pi_123' }),
    );
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PAID },
      data: { status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.REFUNDED },
    });
  });

  it('PENDING→REJECTED de um CARD_ONLINE pago também devolve o dinheiro', async () => {
    const { svc, prisma, payments, base } = make();
    const row = { ...base, ...pagoOnline(), status: OrderStatus.PENDING };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.REJECTED });
    await svc.updateStatus('t1', 'o1', OrderStatus.REJECTED);
    await flush();
    expect(payments.refundOrder).toHaveBeenCalledTimes(1);
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PAID },
      data: { status: OrderStatus.REJECTED, paymentStatus: PaymentStatus.REFUNDED },
    });
  });

  it('pedido a dinheiro (mesmo marcado PAID) não reembolsa nada', async () => {
    const { svc, prisma, payments, base } = make();
    const row = {
      ...base,
      paymentMethod: PaymentMethod.CASH,
      paymentStatus: PaymentStatus.PAID,
      status: OrderStatus.ACCEPTED,
    };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.CANCELLED });
    await svc.updateStatus('t1', 'o1', OrderStatus.CANCELLED);
    await flush();
    expect(payments.refundOrder).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PAID },
      data: { status: OrderStatus.CANCELLED },
    });
  });

  it('pago online mas sem payment intent: cancela na mesma, sem reembolso nem REFUNDED', async () => {
    const { svc, prisma, payments, base } = make();
    const row = { ...base, ...pagoOnline({ stripePaymentIntentId: null }), status: OrderStatus.ACCEPTED };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.CANCELLED });
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.CANCELLED);
    await flush();
    expect(payments.refundOrder).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PAID },
      data: { status: OrderStatus.CANCELLED },
    });
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.CANCELLED }));
  });

  it('restaurante já desligou o Stripe: cancela na mesma, sem reembolso nem REFUNDED', async () => {
    const { svc, prisma, payments, base } = make();
    const row = {
      ...base,
      ...pagoOnline({ tenant: { stripeConnectAccountId: null } }),
      status: OrderStatus.ACCEPTED,
    };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.CANCELLED });
    const res = await svc.updateStatus('t1', 'o1', OrderStatus.CANCELLED);
    await flush();
    expect(payments.refundOrder).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PAID },
      data: { status: OrderStatus.CANCELLED },
    });
    expect(res).toEqual(expect.objectContaining({ status: OrderStatus.CANCELLED }));
  });

  it('sem chave do Stripe na API: cancela na mesma, sem reembolso', async () => {
    const { svc, prisma, payments, base } = make();
    payments.canRefund.mockReturnValue(false);
    const row = { ...base, ...pagoOnline(), status: OrderStatus.ACCEPTED };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.CANCELLED });
    await svc.updateStatus('t1', 'o1', OrderStatus.CANCELLED);
    await flush();
    expect(payments.refundOrder).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PAID },
      data: { status: OrderStatus.CANCELLED },
    });
  });

  // Fixa a condição ABANDON_STATUSES do `refundable`: aceitar um pedido pago é o caminho
  // normal e NUNCA pode devolver o dinheiro ao cliente. Sem este caso, apagar essa condição
  // não partia nada — e um "Aceitar" passava a reembolsar.
  it('ACEITAR um CARD_ONLINE pago não devolve nada ao cliente', async () => {
    const { svc, prisma, payments, base } = make();
    const row = { ...base, ...pagoOnline(), status: OrderStatus.PENDING };
    prisma.order.findFirst
      .mockResolvedValueOnce(row)
      .mockResolvedValue({ ...row, status: OrderStatus.ACCEPTED });
    await svc.updateStatus('t1', 'o1', OrderStatus.ACCEPTED);
    await flush();
    expect(payments.refundOrder).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PAID },
      data: { status: OrderStatus.ACCEPTED },
    });
  });

  // Corrida com o webhook do Stripe: o `refundable` decide-se pelo paymentStatus LIDO. Se o
  // dinheiro entrar entre a leitura e a gravação, gravar à bruta deixava o pedido RECUSADO e
  // PAGO sem reembolso nenhum (e sem sequer um aviso no log).
  it('pagamento entra entre a leitura e a gravação: recomeça e devolve o dinheiro', async () => {
    const { svc, prisma, payments, base } = make();
    const porPagar = {
      ...base,
      ...pagoOnline({ paymentStatus: PaymentStatus.PENDING, stripePaymentIntentId: null }),
      status: OrderStatus.PENDING,
    };
    const pago = { ...base, ...pagoOnline(), status: OrderStatus.PENDING };
    prisma.order.findFirst
      .mockResolvedValueOnce(porPagar) // 1.ª leitura: ainda por pagar
      .mockResolvedValueOnce(pago) // o webhook entrou: na 2.ª volta já está pago
      .mockResolvedValue({ ...pago, status: OrderStatus.REJECTED, paymentStatus: PaymentStatus.REFUNDED });
    // a gravação condicionada ao pagamento lido não apanha o pedido
    prisma.order.updateMany.mockResolvedValueOnce({ count: 0 });

    await svc.updateStatus('t1', 'o1', OrderStatus.REJECTED);
    await flush();

    expect(prisma.order.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'o1', paymentStatus: PaymentStatus.PENDING },
      data: { status: OrderStatus.REJECTED },
    });
    expect(payments.refundOrder).toHaveBeenCalledTimes(1);
    expect(prisma.order.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'o1', paymentStatus: PaymentStatus.PAID },
      data: { status: OrderStatus.REJECTED, paymentStatus: PaymentStatus.REFUNDED },
    });
  });

  it('se o reembolso rebentar, o erro sobe ao painel e o pedido NÃO muda de estado', async () => {
    const { svc, prisma, payments, base } = make();
    payments.refundOrder.mockRejectedValue(
      new ServiceUnavailableException('Não deu para devolver o dinheiro no Stripe.'),
    );
    const row = { ...base, ...pagoOnline(), status: OrderStatus.ACCEPTED };
    prisma.order.findFirst.mockResolvedValue(row);
    await expect(svc.updateStatus('t1', 'o1', OrderStatus.CANCELLED)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });
});

describe('OrdersService.getPublicTracking', () => {
  it('devolve o estado do pagamento (a página só limpa o carrinho com o pedido PAGO)', async () => {
    const { svc, prisma } = make();
    prisma.order.findUnique.mockResolvedValue({
      number: 42,
      status: OrderStatus.PENDING,
      type: OrderType.PICKUP,
      createdAt: new Date(),
      total: 17,
      paymentStatus: PaymentStatus.PAID,
      tenant: { name: 'Pizzaria Demo', slug: 'pizzaria-demo' },
      items: [{ name: 'Margherita', quantity: 2 }],
    });

    const res = await svc.getPublicTracking('tok_1');

    expect(res.paymentStatus).toBe(PaymentStatus.PAID);
    expect(prisma.order.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ paymentStatus: true }) }),
    );
  });
});
