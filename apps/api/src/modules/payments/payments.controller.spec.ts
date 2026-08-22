import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { PaymentsController } from './payments.controller';

describe('PaymentsController', () => {
  const service = {
    startOnboarding: jest.fn().mockResolvedValue({ url: 'https://connect.stripe/x' }),
    handleOauthCallback: jest.fn(),
    handleConnectWebhook: jest.fn(),
    getStatus: jest.fn().mockResolvedValue({ connected: true, chargesEnabled: true }),
    disconnect: jest.fn(),
  } as any;
  const ctrl = new PaymentsController(service);
  const res = () => {
    const r: any = { redirect: jest.fn() };
    return r;
  };
  const OLD = process.env.DASHBOARD_URL;
  beforeAll(() => {
    process.env.DASHBOARD_URL = 'https://painel.menooo.com';
  });
  afterAll(() => {
    process.env.DASHBOARD_URL = OLD;
  });
  beforeEach(() => jest.clearAllMocks());

  it('onboard delega no serviço', async () => {
    expect(await ctrl.onboard('ten_1')).toEqual({ url: 'https://connect.stripe/x' });
    expect(service.startOnboarding).toHaveBeenCalledWith('ten_1');
  });

  it('callback OK redireciona para o painel com sucesso', async () => {
    service.handleOauthCallback.mockResolvedValue({ tenantId: 'ten_1' });
    const r = res();
    await ctrl.callback('code1', 'state1', r);
    expect(r.redirect).toHaveBeenCalledWith('https://painel.menooo.com/settings?connect=success');
  });

  it('callback com erro redireciona com connect=error', async () => {
    service.handleOauthCallback.mockResolvedValue({ error: 'invalid_state' });
    const r = res();
    await ctrl.callback('code1', 'bad', r);
    expect(r.redirect).toHaveBeenCalledWith('https://painel.menooo.com/settings?connect=error');
  });

  it('status e disconnect delegam no serviço', async () => {
    expect(await ctrl.status('ten_1')).toEqual({ connected: true, chargesEnabled: true });
    expect(service.getStatus).toHaveBeenCalledWith('ten_1');
    expect(await ctrl.disconnect('ten_1')).toEqual({ ok: true });
    expect(service.disconnect).toHaveBeenCalledWith('ten_1');
  });

  describe('webhook', () => {
    const req = (rawBody?: Buffer) => ({ headers: {}, rawBody }) as any;

    it('entrega o corpo cru e a assinatura ao serviço', async () => {
      service.handleConnectWebhook.mockResolvedValue(undefined);
      const body = Buffer.from('{"id":"evt_1"}');
      expect(await ctrl.webhook(req(body), 'sig_1')).toEqual({ received: true });
      expect(service.handleConnectWebhook).toHaveBeenCalledWith(body, 'sig_1');
    });

    it('assinatura inválida vira 400 (senão o Stripe repetia o evento durante dias)', async () => {
      service.handleConnectWebhook.mockRejectedValue(
        new Error('No signatures found matching the expected signature for payload.'),
      );
      await expect(ctrl.webhook(req(Buffer.from('{}')), 'sig_falsa')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('sem assinatura ou sem corpo cru é 400, sem chegar ao serviço', async () => {
      await expect(ctrl.webhook(req(Buffer.from('{}')))).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(ctrl.webhook(req(undefined), 'sig_1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(service.handleConnectWebhook).not.toHaveBeenCalled();
    });

    it('falta de configuração continua a ser 503 (não vira 400 nem 200)', async () => {
      service.handleConnectWebhook.mockRejectedValue(
        new ServiceUnavailableException('Webhook do Connect não configurado.'),
      );
      await expect(ctrl.webhook(req(Buffer.from('{}')), 'sig_1')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });
});
