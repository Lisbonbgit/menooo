import {
  BadRequestException,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { THROTTLER_SKIP } from '@nestjs/throttler/dist/throttler.constants';
import Stripe from 'stripe';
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
    const assinaturaInvalida = () =>
      new Stripe.errors.StripeSignatureVerificationError('sig_falsa', '{}', {
        message: 'No signatures found matching the expected signature for payload.',
      });

    it('entrega o corpo cru e a assinatura ao serviço', async () => {
      service.handleConnectWebhook.mockResolvedValue(undefined);
      const body = Buffer.from('{"id":"evt_1"}');
      expect(await ctrl.webhook(req(body), 'sig_1')).toEqual({ received: true });
      expect(service.handleConnectWebhook).toHaveBeenCalledWith(body, 'sig_1');
    });

    it('assinatura inválida do SDK vira 400 — o que nunca pode acontecer é responder 200, porque o Stripe dava o evento por entregue e o pagamento por confirmar desaparecia em silêncio', async () => {
      service.handleConnectWebhook.mockRejectedValue(assinaturaInvalida());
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

    it('erro cru a confirmar o pagamento sobe como 500 (não 400) e fica logado com a causa', async () => {
      const causa = new Error('a base de dados está em baixo');
      service.handleConnectWebhook.mockRejectedValue(causa);
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        const promessa = ctrl.webhook(req(Buffer.from('{}')), 'sig_1');
        await expect(promessa).rejects.toBeInstanceOf(InternalServerErrorException);
        await expect(promessa).rejects.not.toBeInstanceOf(BadRequestException);
        expect(log).toHaveBeenCalledWith(
          expect.stringContaining('a base de dados está em baixo'),
          causa.stack,
        );
      } finally {
        log.mockRestore();
      }
    });

    it('fica fora do limitador de pedidos (uma rajada do Stripe não pode dar 429 e atrasar a cozinha)', () => {
      expect(
        Reflect.getMetadata(`${THROTTLER_SKIP}default`, PaymentsController.prototype.webhook),
      ).toBe(true);
    });
  });
});
