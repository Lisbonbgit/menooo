import { signState, verifyState } from './state.util';

describe('connect state token', () => {
  const OLD = process.env.JWT_ACCESS_SECRET;
  beforeAll(() => { process.env.JWT_ACCESS_SECRET = 'test-secret'; });
  afterAll(() => { process.env.JWT_ACCESS_SECRET = OLD; });

  it('assina e verifica o tenantId', () => {
    const s = signState('tenant-123');
    expect(verifyState(s)).toBe('tenant-123');
  });
  it('rejeita assinatura adulterada', () => {
    const s = signState('tenant-123');
    const tampered = s.slice(0, -2) + (s.endsWith('aa') ? 'bb' : 'aa');
    expect(verifyState(tampered)).toBeNull();
  });
  it('rejeita lixo', () => {
    expect(verifyState('nonsense')).toBeNull();
    expect(verifyState('')).toBeNull();
  });
});
