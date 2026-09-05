import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PaymentStatus, OrderStatus } from '@prisma/client';

const ACCT = 'acct_rest1';
const INCLUDE_ITEMS = { items: { include: { modifiers: true } } };

function orderRow(over: Record<string, unknown> = {}) {
  return {
    id: 'ord_1',
    tenantId: 'ten_1',
    total: '12.50',
    paymentStatus: PaymentStatus.PENDING,
    status: OrderStatus.PENDING,
    tenant: { stripeConnectAccountId: ACCT, currency: 'EUR' },
    ...over,
  };
}

/** Evento do Connect: por defeito uma sessão paga de 12,50 € da conta do restaurante. */
function evt(
  type: string,
  session: Record<string, unknown> = {},
  account: string | undefined = ACCT,
) {
  return {
    type,
    account,
    data: {
      object: {
        metadata: { orderId: 'ord_1' },
        payment_intent: 'pi_1',
        payment_status: 'paid',
        amount_total: 1250,
        currency: 'eur',
        ...session,
      },
    },
  };
}

function svcWith(order: unknown, event: unknown = evt('checkout.session.completed')) {
  const prisma = {
    order: {
      // a 2.ª leitura (a que emite) traz os artigos do pedido
      findUnique: jest.fn().mockImplementation((args: any) =>
        Promise.resolve(order ? { ...(order as object), ...(args?.include ? { items: [] } : {}) } : null),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    tenant: { findUnique: jest.fn() },
  };
  const gateway = { emitNewOrder: jest.fn() };
  // o construtor recebe (prisma, gateway) — o gateway é injetado pelo Nest
  const svc = new PaymentsService(prisma as any, gateway as any);
  (svc as any).stripe = {
    webhooks: { constructEvent: jest.fn().mockReturnValue(event) },
    refunds: { create: jest.fn().mockResolvedValue({ id: 're_1' }) },
  };
  return { svc, prisma, gateway };
}

describe('handleConnectWebhook', () => {
  beforeEach(() => {
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = 'whsec_test';
  });

  it('marca PAID e emite para a cozinha COM os artigos quando o pedido está PENDING', async () => {
    const { svc, prisma, gateway } = svcWith(orderRow());
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');

    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'ord_1', paymentStatus: PaymentStatus.PENDING }),
        data: expect.objectContaining({
          paymentStatus: PaymentStatus.PAID,
          stripePaymentIntentId: 'pi_1',
        }),
      }),
    );
    // o pedido que entra na cozinha tem de trazer os artigos (o painel faz order.items.map)
    expect(prisma.order.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ord_1' }, include: INCLUDE_ITEMS }),
    );
    expect(gateway.emitNewOrder).toHaveBeenCalledTimes(1);
    expect(gateway.emitNewOrder).toHaveBeenCalledWith(
      'ten_1',
      expect.objectContaining({ items: expect.any(Array) }),
    );
  });

  it('aceita o payment_intent expandido (objeto) e guarda o id', async () => {
    const { svc, prisma } = svcWith(
      orderRow(),
      evt('checkout.session.completed', { payment_intent: { id: 'pi_9' } }),
    );
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ stripePaymentIntentId: 'pi_9' }),
      }),
    );
  });

  it('async_payment_succeeded (MB Way/Multibanco) marca PAID e emite', async () => {
    const { svc, prisma, gateway } = svcWith(
      orderRow(),
      evt('checkout.session.async_payment_succeeded'),
    );
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ paymentStatus: PaymentStatus.PAID }) }),
    );
    expect(gateway.emitNewOrder).toHaveBeenCalledTimes(1);
  });

  it('é idempotente: pedido já PAID não re-emite', async () => {
    const { svc, prisma, gateway } = svcWith(orderRow({ paymentStatus: PaymentStatus.PAID }));
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  it('duas entregas em simultâneo: quem não apanha o pedido (count 0) não emite', async () => {
    const { svc, prisma, gateway } = svcWith(orderRow());
    prisma.order.updateMany.mockResolvedValue({ count: 0 });
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  it('pagamento diferido: completed ainda por pagar não marca PAID nem emite', async () => {
    const { svc, prisma, gateway } = svcWith(
      orderRow(),
      evt('checkout.session.completed', { payment_status: 'unpaid', payment_intent: null }),
    );
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  it('evento de OUTRA conta ligada não mexe no pedido (isolamento multi-tenant)', async () => {
    const { svc, prisma, gateway } = svcWith(
      orderRow(),
      evt('checkout.session.completed', {}, 'acct_intruso'),
    );
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  it('valor pago diferente do total do pedido não marca PAID', async () => {
    const { svc, prisma, gateway } = svcWith(
      orderRow(),
      evt('checkout.session.completed', { amount_total: 100 }),
    );
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  it('moeda diferente da do restaurante não marca PAID', async () => {
    const { svc, prisma, gateway } = svcWith(
      orderRow(),
      evt('checkout.session.completed', { currency: 'usd' }),
    );
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  it('sessão expirada marca FAILED e nunca emite para a cozinha', async () => {
    const { svc, prisma, gateway } = svcWith(
      orderRow(),
      evt('checkout.session.expired', { payment_status: 'unpaid' }),
    );
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'ord_1', paymentStatus: PaymentStatus.PENDING }),
        data: expect.objectContaining({ paymentStatus: PaymentStatus.FAILED }),
      }),
    );
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  it('async_payment_failed marca FAILED (o pedido ficou PENDING à espera)', async () => {
    const { svc, prisma, gateway } = svcWith(
      orderRow(),
      evt('checkout.session.async_payment_failed', { payment_status: 'unpaid' }),
    );
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ paymentStatus: PaymentStatus.FAILED }) }),
    );
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  // Um CARD_ONLINE por pagar PODE ser recusado/cancelado no painel (senão ficava preso).
  // Se o dinheiro entrar depois disso — MB Way/Multibanco, ou o cliente que acaba o checkout
  // numa aba ainda aberta — o pedido não pode cair na cozinha nem ficar pago-e-recusado.
  it('pedido já recusado no painel: devolve o dinheiro e NÃO vai para a cozinha', async () => {
    const { svc, prisma, gateway } = svcWith(orderRow({ status: OrderStatus.REJECTED }));
    prisma.tenant.findUnique.mockResolvedValue({ stripeConnectAccountId: ACCT });
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect((svc as any).stripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1' },
      { stripeAccount: ACCT, idempotencyKey: 'refund_pi_1' },
    );
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'ord_1', paymentStatus: PaymentStatus.PENDING }),
        data: expect.objectContaining({
          paymentStatus: PaymentStatus.REFUNDED,
          stripePaymentIntentId: 'pi_1',
        }),
      }),
    );
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  it('cancelado e o Stripe recusa o reembolso: rebenta e deixa-o PENDING (o Stripe repete)', async () => {
    const { svc, prisma, gateway } = svcWith(orderRow({ status: OrderStatus.CANCELLED }));
    prisma.tenant.findUnique.mockResolvedValue({ stripeConnectAccountId: ACCT });
    (svc as any).stripe.refunds.create.mockRejectedValue(stripeError('api_connection_error'));
    await expect(svc.handleConnectWebhook(Buffer.from('{}'), 'sig')).rejects.toThrow(
      ServiceUnavailableException,
    );
    // nada gravado: na repetição do evento o pedido ainda está PENDING e tenta-se outra vez
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  // A leitura do pedido e a gravação do PAID não são o mesmo instante: o painel pode recusar
  // o pedido exatamente no meio. Sem o estado na guarda atómica, o webhook marcava PAID e
  // mandava para a cozinha um pedido já recusado — com o cliente cobrado e sem reembolso.
  it('recusado no painel ENTRE a leitura e a gravação: devolve o dinheiro e não emite', async () => {
    const { svc, prisma, gateway } = svcWith(orderRow());
    prisma.tenant.findUnique.mockResolvedValue({ stripeConnectAccountId: ACCT });
    prisma.order.findUnique
      .mockResolvedValueOnce(orderRow()) // leitura do evento: ainda de pé
      .mockResolvedValueOnce(orderRow({ status: OrderStatus.REJECTED })); // releitura: já recusado
    prisma.order.updateMany.mockResolvedValueOnce({ count: 0 }); // a guarda não o apanha

    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');

    expect(prisma.order.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          status: { notIn: [OrderStatus.REJECTED, OrderStatus.CANCELLED] },
        }),
      }),
    );
    expect((svc as any).stripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1' },
      { stripeAccount: ACCT, idempotencyKey: 'refund_pi_1' },
    );
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });

  // Sem payment intent não há por onde devolver pelo código. Rebentar aqui só fazia o Stripe
  // repetir o evento até desistir, com o pedido PENDING e o dinheiro do cliente retido — e
  // sem log nenhum (o Nest não regista HttpExceptions).
  it('pedido recusado e evento sem payment intent: grava, avisa no log e não rebenta', async () => {
    const erro = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { svc, prisma, gateway } = svcWith(
      orderRow({ status: OrderStatus.REJECTED }),
      evt('checkout.session.completed', { payment_intent: null }),
    );

    await expect(svc.handleConnectWebhook(Buffer.from('{}'), 'sig')).resolves.toBeUndefined();

    expect((svc as any).stripe.refunds.create).not.toHaveBeenCalled();
    expect(erro).toHaveBeenCalledWith(expect.stringContaining('à mão'));
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'ord_1', paymentStatus: PaymentStatus.PENDING }),
        data: expect.objectContaining({ paymentStatus: PaymentStatus.PAID }),
      }),
    );
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
    erro.mockRestore();
  });

  it('falha em vez de dar o evento por entregue quando falta o segredo do webhook', async () => {
    delete process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    const { svc, gateway } = svcWith(orderRow());
    await expect(svc.handleConnectWebhook(Buffer.from('{}'), 'sig')).rejects.toThrow();
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });
});

/** Erro do Stripe tal como o SDK o atira (tem `code`). */
function stripeError(code: string) {
  return Object.assign(new Error(code), { code, type: 'StripeInvalidRequestError' });
}

describe('refundOrder', () => {
  it('reembolsa na conta ligada do restaurante, com chave de idempotencia', async () => {
    const { svc, prisma } = svcWith(orderRow());
    prisma.tenant.findUnique.mockResolvedValue({ stripeConnectAccountId: ACCT });
    await svc.refundOrder({ stripePaymentIntentId: 'pi_1', tenantId: 'ten_1' });
    expect((svc as any).stripe.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1' },
      // sem chave, uma 2.a tentativa de cancelar devolvia o dinheiro DUAS vezes
      { stripeAccount: ACCT, idempotencyKey: 'refund_pi_1' },
    );
  });

  it('dinheiro ja devolvido (charge_already_refunded) nao rebenta: o cancelar nao pode ficar preso', async () => {
    const { svc, prisma } = svcWith(orderRow());
    prisma.tenant.findUnique.mockResolvedValue({ stripeConnectAccountId: ACCT });
    (svc as any).stripe.refunds.create.mockRejectedValue(stripeError('charge_already_refunded'));
    await expect(
      svc.refundOrder({ stripePaymentIntentId: 'pi_1', tenantId: 'ten_1' }),
    ).resolves.toBeUndefined();
  });

  it('erro de rede do Stripe rebenta (o pedido nao pode ser dado como reembolsado)', async () => {
    const { svc, prisma } = svcWith(orderRow());
    prisma.tenant.findUnique.mockResolvedValue({ stripeConnectAccountId: ACCT });
    (svc as any).stripe.refunds.create.mockRejectedValue(stripeError('api_connection_error'));
    await expect(
      svc.refundOrder({ stripePaymentIntentId: 'pi_1', tenantId: 'ten_1' }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('falha (não devolve em silêncio) quando o pedido não tem pagamento online', async () => {
    const { svc } = svcWith(orderRow());
    await expect(
      svc.refundOrder({ stripePaymentIntentId: null, tenantId: 'ten_1' }),
    ).rejects.toThrow();
    expect((svc as any).stripe.refunds.create).not.toHaveBeenCalled();
  });

  it('falha quando o restaurante já não tem Stripe ligado', async () => {
    const { svc, prisma } = svcWith(orderRow());
    prisma.tenant.findUnique.mockResolvedValue({ stripeConnectAccountId: null });
    await expect(
      svc.refundOrder({ stripePaymentIntentId: 'pi_1', tenantId: 'ten_1' }),
    ).rejects.toThrow();
    expect((svc as any).stripe.refunds.create).not.toHaveBeenCalled();
  });
});
