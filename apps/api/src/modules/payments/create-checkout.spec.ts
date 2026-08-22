import { PaymentsService } from './payments.service';

function makeService(sessionsCreate: jest.Mock) {
  const svc = new PaymentsService({} as any, { emitNewOrder: jest.fn() } as any);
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
