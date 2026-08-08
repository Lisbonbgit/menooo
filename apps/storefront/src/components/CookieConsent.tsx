'use client';

import { useEffect, useState } from 'react';

const KEY = 'menoo-cookie-consent';
const HAS_TAGS = !!(process.env.NEXT_PUBLIC_GA4_ID || process.env.NEXT_PUBLIC_GOOGLE_ADS_ID);

function apply(granted: boolean) {
  if (typeof window === 'undefined' || !window.gtag) return;
  const v = granted ? 'granted' : 'denied';
  window.gtag('consent', 'update', {
    ad_storage: v,
    analytics_storage: v,
    ad_user_data: v,
    ad_personalization: v,
  });
}

/**
 * Banner de consentimento de cookies (RGPD / Consent Mode v2). Só aparece se houver
 * tags de medição configurados. Guarda a escolha em localStorage; ao voltar, reaplica
 * o "granted" (o default de cada carregamento é "denied").
 */
export function CookieConsent() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (!HAS_TAGS) return;
    const stored = localStorage.getItem(KEY);
    if (stored === 'granted') apply(true);
    else if (!stored) setShow(true);
  }, []);

  if (!HAS_TAGS || !show) return null;

  function decide(granted: boolean) {
    localStorage.setItem(KEY, granted ? 'granted' : 'denied');
    apply(granted);
    setShow(false);
  }

  return (
    <div className="fixed inset-x-0 bottom-0 z-[100] border-t border-line bg-white/95 px-4 py-3 backdrop-blur">
      <div className="mx-auto flex max-w-4xl flex-col items-center gap-3 sm:flex-row sm:justify-between">
        <p className="text-[13px] leading-relaxed text-ink-soft">
          Usamos cookies para medir o tráfego e melhorar o Menooo. Podes aceitar ou recusar.{' '}
          <a
            href="https://menooo.com/privacidade"
            className="font-medium text-brand underline"
            target="_blank"
            rel="noreferrer"
          >
            Saber mais
          </a>
        </p>
        <div className="flex shrink-0 gap-2">
          <button
            onClick={() => decide(false)}
            className="rounded-lg border border-line px-3.5 py-2 text-[13px] font-medium text-ink-soft hover:bg-paper"
          >
            Recusar
          </button>
          <button
            onClick={() => decide(true)}
            className="rounded-lg bg-brand px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-brand-dark"
          >
            Aceitar
          </button>
        </div>
      </div>
    </div>
  );
}
