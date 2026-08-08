# Medição de conversões (GA4 + Google Ads) + consentimento de cookies — Design

**Data:** 2026-07-30
**Ramo:** `matheus-analytics-ads`

## Objetivo
Preparar o Menooo para campanhas de Google Ads com medição de conversões e consentimento
RGPD, para não se anunciar às cegas. **Inerte até haver IDs** (nenhum script carrega sem eles).

## Decisões (aprovadas)
- **2 conversões:** `sign_up` (registo concluído = lead) e `purchase` (pagamento, valor €9,90).
- **GA4 nas 2 apps** (menooo.com + painel.menooo.com) com o mesmo Measurement ID → funil visto
  como uma jornada (cookie `_ga` no domínio registável `.menooo.com`, automático com `cookie_domain:'auto'`, que é o default do gtag para subdomínios).
- **Consent Mode v2:** por defeito consentimento NEGADO (`ad_storage`/`analytics_storage`/
  `ad_user_data`/`ad_personalization = denied`); um **banner de cookies** atualiza para `granted`
  no "Aceitar". Cumpre RGPD/ePrivacy. Antes de aceitar, o Google recebe pings sem cookies.
- **Ativação por env (build-time, `NEXT_PUBLIC_`):** `NEXT_PUBLIC_GA4_ID` (`G-…`),
  `NEXT_PUBLIC_GOOGLE_ADS_ID` (`AW-…`), `NEXT_PUBLIC_GADS_SIGNUP_LABEL` e
  `NEXT_PUBLIC_GADS_PURCHASE_LABEL` (`AW-…/label`). Vazios ⇒ nada carrega, nenhum banner.

## Pontos do funil (onde disparam os eventos)
- **`sign_up`** — `apps/dashboard/src/app/verify/page.tsx`, após `/auth/verify-email` com sucesso
  (antes do `router.replace('/overview')`).
- **`purchase`** — `apps/dashboard/src/app/settings/page.tsx`, quando o URL tem `?billing=success`
  (é o `success_url` do checkout Stripe: `${DASHBOARD_URL}/settings?billing=success`). Dispara uma
  só vez e limpa o query param (evita dupla-contagem em refresh).

## Componentes (por app — storefront e dashboard, duplicados; apps Next separados)
- `components/Analytics.tsx` — client; se `!GA4 && !ADS` devolve `null`. Senão: script inline
  `beforeInteractive` que define `dataLayer`/`gtag` e faz `gtag('consent','default', {…denied…, wait_for_update:500})`; carrega `gtag/js?id=<primeiro id>` `afterInteractive`; `gtag('js', new Date())` + `gtag('config', GA4)` + `gtag('config', ADS)`.
- `components/CookieConsent.tsx` — client; `null` se não houver IDs. Mostra a barra se não houver
  escolha guardada (`localStorage 'menoo-cookie-consent'`); "Aceitar"→`gtag('consent','update', granted)` + guarda; "Recusar"→guarda `denied`. Ao montar, se já estava `granted`, reaplica. Link "Saber mais" → `https://menooo.com/privacidade`.
- `lib/analytics.ts` — `trackSignup()` e `trackPurchase(value=9.9)`; no-op se `!window.gtag`;
  disparam o evento GA4 **e** o `gtag('event','conversion',{send_to: <label>})` do Google Ads se o label existir. Declara `window.gtag` (tipos).

## Ligação
- Ambos os `layout.tsx`: `<Analytics/>` (topo do body) + `<CookieConsent/>` (fim do body).
- `verify/page.tsx`: `trackSignup()` no sucesso. `settings/page.tsx`: detetar `?billing=success` → `trackPurchase()`.
- `docker-compose.prod.yml`: 4 build-args novos (como o `NEXT_PUBLIC_TURNSTILE_SITE_KEY`); `.env.production.example` documenta-os.

## Fora de âmbito
Gestão da conta Google Ads (do utilizador); Enhanced Conversions server-side; GTM. Sem alteração
de backend. O utilizador cria GA4 + Google Ads e fornece os IDs; ativa-se com um rebuild.

## Testes
- Sem IDs: `<Analytics/>`/`<CookieConsent/>` devolvem `null` (nada carrega, sem banner) — build limpo.
- Com um GA4 de teste (env local): o banner aparece; "Aceitar" carrega o gtag e atualiza o consentimento; a escolha persiste (não reaparece); os eventos `sign_up`/`purchase` chamam `window.gtag`.
- tsc + build verdes nas 2 apps; verificação no browser (banner, persistência, inerte sem IDs).
