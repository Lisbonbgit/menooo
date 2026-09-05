#!/usr/bin/env node
// Verificação estática (sem framework de testes no storefront): prova que o caminho de
// pagamento ONLINE do checkout nunca esvazia o carrinho antes de redirecionar para o Stripe.
// Se alguém reintroduzir `clear()` antes do `window.location.href` no ramo `checkoutUrl`,
// este script falha (exit 1). Corre com: node apps/storefront/test/checkout-cart-survives-redirect.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const file = join(here, '..', 'src', 'app', '[slug]', 'checkout', 'CheckoutClient.tsx');
const src = readFileSync(file, 'utf8');

function fail(msg) {
  console.error(`FALHOU: ${msg}`);
  process.exit(1);
}

const marker = 'if (data.checkoutUrl)';
const start = src.indexOf(marker);
if (start === -1) fail(`não encontrei "${marker}" em ${file} — o ramo de pagamento online existe?`);

// isola o corpo do bloco `if (data.checkoutUrl) { ... }` por contagem de chavetas
const braceStart = src.indexOf('{', start);
if (braceStart === -1) fail('bloco if sem chaveta de abertura');
let depth = 0;
let i = braceStart;
for (; i < src.length; i++) {
  if (src[i] === '{') depth++;
  else if (src[i] === '}') {
    depth--;
    if (depth === 0) break;
  }
}
const ifBody = src.slice(braceStart + 1, i);
const afterIf = src.slice(i + 1, i + 400); // texto logo a seguir ao bloco if (o ramo offline)

if (ifBody.includes('clear()'))
  fail('o ramo online (`data.checkoutUrl`) chama clear() antes do redirecionamento — ' +
    'o carrinho fica vazio se o cliente desistir/falhar no Stripe e voltar ao checkout.');

if (!ifBody.includes('window.location.href = data.checkoutUrl'))
  fail('o ramo online não redireciona para data.checkoutUrl');

if (!ifBody.includes('return'))
  fail('o ramo online não retorna (cairia para o clear()+router.push do caminho offline)');

if (!/clear\(\)\s*;[\s\S]*?router\.push\(/.test(afterIf))
  fail('o caminho offline (fora do if) já não faz clear()+router.push — comportamento alterado');

console.log('OK: caminho online redireciona sem clear(); caminho offline mantém clear()+router.push.');

// segunda metade: a página de acompanhamento tem de limpar o carrinho quando o Stripe confirma
// o pagamento (?pago=1 no success_url), senão o carrinho nunca é esvaziado no caminho online.
const trackFile = join(here, '..', 'src', 'app', '[slug]', 'pedido', '[token]', 'TrackClient.tsx');
const trackSrc = readFileSync(trackFile, 'utf8');

if (!trackSrc.includes("get('pago') === '1'"))
  fail(`${trackFile} não lê o query param ?pago=1`);
if (!/pago.*\n?.*clear/.test(trackSrc))
  fail(`${trackFile} lê ?pago=1 mas não parece chamar clear() do carrinho perto disso`);

console.log('OK: TrackClient limpa o carrinho quando ?pago=1 confirma o pagamento.');
