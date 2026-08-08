// Eventos de conversão (GA4 + Google Ads). No-op se o gtag não estiver carregado
// (sem IDs, ou antes do consentimento). Os `send_to` são os labels do Google Ads.

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    dataLayer?: unknown[];
  }
}

/** Registo concluído (lead). */
export function trackSignup() {
  if (typeof window === 'undefined' || !window.gtag) return;
  window.gtag('event', 'sign_up');
  const label = process.env.NEXT_PUBLIC_GADS_SIGNUP_LABEL;
  if (label) window.gtag('event', 'conversion', { send_to: label });
}

/** Pagamento da subscrição (valor em €). */
export function trackPurchase(value = 9.9) {
  if (typeof window === 'undefined' || !window.gtag) return;
  window.gtag('event', 'purchase', { value, currency: 'EUR' });
  const label = process.env.NEXT_PUBLIC_GADS_PURCHASE_LABEL;
  if (label) window.gtag('event', 'conversion', { send_to: label, value, currency: 'EUR' });
}

export {};
