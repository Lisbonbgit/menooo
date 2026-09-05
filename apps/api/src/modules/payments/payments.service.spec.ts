import { ServiceUnavailableException } from '@nestjs/common';
import { PaymentsService } from './payments.service';

describe('startOnboarding', () => {
  const OLD = process.env.STRIPE_CONNECT_CLIENT_ID;
  afterEach(() => {
    process.env.STRIPE_CONNECT_CLIENT_ID = OLD;
  });

  it('responde 503 (não um Error cru) quando a feature está inerte', async () => {
    delete process.env.STRIPE_CONNECT_CLIENT_ID;
    const s = new PaymentsService({} as any, { emitNewOrder: jest.fn() } as any);
    (s as any).stripe = {}; // simula STRIPE_SECRET_KEY configurada — só falta o client_id do Connect
    await expect(s.startOnboarding('ten_1')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('getStatus', () => {
  const OLD = process.env.STRIPE_CONNECT_CLIENT_ID;
  afterEach(() => {
    process.env.STRIPE_CONNECT_CLIENT_ID = OLD;
  });

  function svc(tenant: unknown) {
    const prisma = { tenant: { findUnique: jest.fn().mockResolvedValue(tenant) } };
    const s = new PaymentsService(prisma as any, { emitNewOrder: jest.fn() } as any);
    (s as any).stripe = {}; // simula STRIPE_SECRET_KEY configurada
    return s;
  }

  it('inclui enabled=true quando a feature está configurada (client_id presente)', async () => {
    process.env.STRIPE_CONNECT_CLIENT_ID = 'ca_x';
    const s = svc({ stripeConnectAccountId: 'acct_1', stripeChargesEnabled: true });
    expect(await s.getStatus('ten_1')).toEqual({
      connected: true,
      chargesEnabled: true,
      enabled: true,
    });
  });

  it('inclui enabled=false sem STRIPE_CONNECT_CLIENT_ID — o painel não deve mostrar "Ligar"', async () => {
    delete process.env.STRIPE_CONNECT_CLIENT_ID;
    const s = svc({ stripeConnectAccountId: null, stripeChargesEnabled: false });
    expect(await s.getStatus('ten_1')).toEqual({
      connected: false,
      chargesEnabled: false,
      enabled: false,
    });
  });
});
