import { OrdersGateway } from './orders.gateway';

/** Cliente de socket mínimo para exercitar handleConnection sem servidor real. */
function makeClient(token: string) {
  return {
    handshake: { auth: { token }, headers: {} },
    data: {} as Record<string, unknown>,
    join: jest.fn(),
    disconnect: jest.fn(),
  };
}

function makeGateway(payload: unknown) {
  const jwt = { verifyAsync: jest.fn().mockResolvedValue(payload) };
  const gateway = new OrdersGateway(jwt as any);
  return { gateway, jwt };
}

describe('OrdersGateway.handleConnection', () => {
  it('recusa o COURIER: desliga o socket e não o junta a nenhuma sala', async () => {
    const { gateway } = makeGateway({ role: 'COURIER', tenantId: 't1' });
    const client = makeClient('tok');

    await gateway.handleConnection(client as any);

    expect(client.disconnect).toHaveBeenCalledTimes(1);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('STAFF junta-se à sala do tenant e à sala :staff (comportamento inalterado)', async () => {
    const { gateway } = makeGateway({ role: 'STAFF', tenantId: 't1' });
    const client = makeClient('tok');

    await gateway.handleConnection(client as any);

    expect(client.disconnect).not.toHaveBeenCalled();
    expect(client.join).toHaveBeenCalledWith('tenant:t1');
    expect(client.join).toHaveBeenCalledWith('tenant:t1:staff');
    expect(client.data.role).toBe('STAFF');
  });

  it('OWNER junta-se à sala do tenant e à sala :staff (comportamento inalterado)', async () => {
    const { gateway } = makeGateway({ role: 'OWNER', tenantId: 't1' });
    const client = makeClient('tok');

    await gateway.handleConnection(client as any);

    expect(client.disconnect).not.toHaveBeenCalled();
    expect(client.join).toHaveBeenCalledWith('tenant:t1');
    expect(client.join).toHaveBeenCalledWith('tenant:t1:staff');
  });

  it('KITCHEN junta-se só à sala do tenant, nunca à :staff (comportamento inalterado)', async () => {
    const { gateway } = makeGateway({ role: 'KITCHEN', tenantId: 't1' });
    const client = makeClient('tok');

    await gateway.handleConnection(client as any);

    expect(client.disconnect).not.toHaveBeenCalled();
    expect(client.join).toHaveBeenCalledWith('tenant:t1');
    expect(client.join).not.toHaveBeenCalledWith('tenant:t1:staff');
  });
});
