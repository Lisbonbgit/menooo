import { createHmac, timingSafeEqual } from 'crypto';

// Segredo reaproveitado do JWT (já existe em produção). Estado de OAuth de curta duração.
function secret(): string {
  return process.env.JWT_ACCESS_SECRET ?? 'dev-secret';
}

const TTL_MS = 15 * 60 * 1000;

export function signState(tenantId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ t: tenantId, e: Date.now() + TTL_MS }),
  ).toString('base64url');
  const sig = createHmac('sha256', secret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyState(state: string): string | null {
  const [payload, sig] = (state ?? '').split('.');
  if (!payload || !sig) return null;
  const expected = createHmac('sha256', secret()).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const { t, e } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (typeof t !== 'string' || Date.now() > e) return null;
    return t;
  } catch {
    return null;
  }
}
