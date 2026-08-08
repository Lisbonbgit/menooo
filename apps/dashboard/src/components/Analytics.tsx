'use client';

import Script from 'next/script';

const GA4 = process.env.NEXT_PUBLIC_GA4_ID;
const ADS = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;

/**
 * Carrega o gtag (GA4 + Google Ads) com Consent Mode v2. INERTE se não houver IDs
 * (devolve null — nenhum script carrega). O consentimento nasce NEGADO; o banner
 * de cookies (CookieConsent) atualiza-o para "granted" quando o utilizador aceita.
 */
export function Analytics() {
  if (!GA4 && !ADS) return null;
  const primaryId = GA4 || ADS;
  return (
    <>
      <Script id="consent-default" strategy="beforeInteractive">
        {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.gtag=gtag;gtag('consent','default',{ad_storage:'denied',analytics_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',wait_for_update:500});`}
      </Script>
      <Script src={`https://www.googletagmanager.com/gtag/js?id=${primaryId}`} strategy="afterInteractive" />
      <Script id="gtag-init" strategy="afterInteractive">
        {`gtag('js',new Date());${GA4 ? `gtag('config','${GA4}');` : ''}${ADS ? `gtag('config','${ADS}');` : ''}`}
      </Script>
    </>
  );
}
