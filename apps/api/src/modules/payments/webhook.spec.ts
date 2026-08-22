import { PaymentsService } from './payments.service';
import { PaymentStatus, OrderStatus } from '@prisma/client';

function svcWith(order: any, event?: any) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue({ ...order, paymentStatus: PaymentStatus.PAID }),
    },
  };
  const gateway = { emitNewOrder: jest.fn() };
  // o construtor recebe (prisma, gateway) — o gateway é injetado pelo Nest
  const svc = new PaymentsService(prisma as any, gateway as any);
  (svc as any).stripe = {
    webhooks: {
      constructEvent: jest.fn().mockReturnValue(
        event ?? {
          type: 'checkout.session.completed',
          data: { object: { metadata: { orderId: 'ord_1' }, payment_intent: 'pi_1' } },
        },
      ),
    },
  };
  return { svc, prisma, gateway };
}

describe('handleConnectWebhook', () => {
  beforeEach(() => {
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = 'whsec_test';
  });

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

  it('sessão expirada marca FAILED e nunca emite para a cozinha', async () => {
    const order = { id: 'ord_1', tenantId: 'ten_1', paymentStatus: PaymentStatus.PENDING, status: OrderStatus.PENDING };
    const { svc, prisma, gateway } = svcWith(order, {
      type: 'checkout.session.expired',
      data: { object: { metadata: { orderId: 'ord_1' } } },
    });
    await svc.handleConnectWebhook(Buffer.from('{}'), 'sig');
    expect(prisma.order.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ord_1' }, data: expect.objectContaining({ paymentStatus: PaymentStatus.FAILED }) }),
    );
    expect(gateway.emitNewOrder).not.toHaveBeenCalled();
  });
});
