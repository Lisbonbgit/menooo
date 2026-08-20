import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import {
  Flame,
  ArrowRight,
  Check,
  ShoppingBag,
  CalendarClock,
  QrCode,
  Globe,
  Zap,
  Printer,
} from 'lucide-react';

const DASHBOARD_URL = process.env.NEXT_PUBLIC_DASHBOARD_URL ?? 'http://187.124.4.163:8081';
const REGISTER = `${DASHBOARD_URL}/register`;

export const metadata: Metadata = {
  title: 'Loja online para o teu restaurante, sem comissões · Menooo',
  description:
    'Cria a loja de encomendas online do teu restaurante em minutos — encomendas, reservas e pedidos à mesa por QR, por €9,90/mês fixos e sem comissões. A alternativa self-hosted ao GloriaFood. 7 dias grátis, sem cartão.',
  alternates: { canonical: '/restaurantes' },
  openGraph: {
    type: 'website',
    siteName: 'Menooo',
    title: 'Loja online para o teu restaurante, sem comissões',
    description:
      'Encomendas, reservas e pedidos à mesa por QR num só sistema. €9,90/mês fixos, sem comissões. 7 dias grátis, sem cartão.',
  },
};

/* ---------------- botão primário reutilizável ---------------- */
function PrimaryCTA({
  children,
  className = '',
}: {
  children?: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={REGISTER}
      className={`group inline-flex items-center gap-2.5 rounded-lg bg-brand-dark px-7 py-3.5 text-[14.5px] font-semibold text-white shadow-lift transition-colors hover:bg-brand-ink ${className}`}
    >
      {children ?? 'Criar a minha loja grátis'}
      <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" />
    </a>
  );
}

/* ---------------- mockup: a loja num telemóvel ---------------- */
function PhoneStore() {
  const items = [
    ['Margherita', 'Molho de tomate, mozzarella, manjericão', '8,50'],
    ['Diavola', 'Salame picante, mozzarella, orégãos', '9,50'],
    ['Quatro Queijos', 'Mozzarella, gorgonzola, parmesão, brie', '10,00'],
  ];
  return (
    <div aria-hidden className="relative mx-auto w-[248px] select-none">
      {/* moldura */}
      <div className="rounded-[2.2rem] border border-black/20 bg-[#0d0a08] p-2 shadow-2xl">
        <div className="overflow-hidden rounded-[1.7rem] bg-paper">
          {/* barra de estado */}
          <div className="flex items-center justify-between px-5 pb-1 pt-2.5 text-[9px] font-semibold text-ink">
            <span>9:41</span>
            <span className="h-1.5 w-16 rounded-full bg-black/10" />
            <span>●●●</span>
          </div>
          {/* capa da loja */}
          <div className="relative h-20 bg-gradient-to-br from-brand to-brand-dark">
            <div className="absolute -bottom-5 left-4 flex h-11 w-11 items-center justify-center rounded-xl border-2 border-paper bg-espresso">
              <Flame size={18} className="text-brand" />
            </div>
          </div>
          <div className="px-4 pb-4 pt-7">
            <p className="font-display text-[15px] font-semibold leading-none text-ink">
              Pizzaria da Praça
            </p>
            <p className="mt-1.5 flex items-center gap-1.5 text-[10px] font-medium text-ink-mute">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-green-500" /> Aberto agora ·
              Entrega e levantamento
            </p>

            <div className="mt-3.5 space-y-2">
              {items.map(([name, desc, price]) => (
                <div
                  key={name}
                  className="flex items-center gap-2.5 rounded-lg border border-line bg-white p-2"
                >
                  <div className="h-9 w-9 shrink-0 rounded-md bg-gradient-to-br from-brand-soft to-line" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11px] font-semibold text-ink">{name}</p>
                    <p className="truncate text-[9px] leading-tight text-ink-mute">{desc}</p>
                  </div>
                  <span className="font-display text-[11px] font-semibold text-ink">€{price}</span>
                </div>
              ))}
            </div>

            <div className="mt-3.5 flex items-center justify-center gap-2 rounded-lg bg-brand-dark py-2.5 text-[11.5px] font-semibold text-white">
              <ShoppingBag size={13} /> Ver carrinho · €18,00
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const PILLARS = [
  {
    icon: ShoppingBag,
    t: 'Encomendas online',
    d: 'A tua loja com menu, tamanhos e extras. O cliente encomenda pelo link ou por um QR na montra — direto para o balcão, sem intermediários.',
  },
  {
    icon: CalendarClock,
    t: 'Reservas de mesas',
    d: 'Recebe reservas online e gere tudo no painel: confirmações, lotação e horários. Menos telefonemas, menos no-shows.',
  },
  {
    icon: QrCode,
    t: 'Pedidos à mesa por QR',
    d: 'Um QR em cada mesa: o cliente vê o menu e pede pelo telemóvel, sem instalar nada. O pedido cai direto na cozinha.',
  },
];

const EXTRAS = [
  { icon: Zap, t: 'Tempo real', d: 'Pedidos ao vivo no balcão, com alarme sonoro.' },
  { icon: Printer, t: 'Talão automático', d: 'Impressão na térmica do balcão ou pelo browser.' },
  { icon: Globe, t: 'Widget no teu site', d: 'Botão de "Encomendar" no teu site, numa linha.' },
];

const FAQS = [
  ['Preciso de cartão de crédito para experimentar?', 'Não. Crias a loja e usas 7 dias grátis sem inserir cartão. Só pagas se decidires continuar.'],
  ['Cobram comissão sobre as encomendas?', 'Nunca. É uma mensalidade fixa de €9,90 — cada euro que vendes é teu, ao contrário das apps de entrega que ficam com 20–30%.'],
  ['Tem fidelização?', 'Não. Cancelas quando quiseres, sem contratos nem penalizações.'],
  ['Funciona no meu site atual?', 'Sim. Podes partilhar o link da tua loja Menooo, um QR, ou colar um botão de encomendas no teu site com uma linha de código.'],
  ['Quanto tempo demoro a estar online?', 'Minutos. Registas o restaurante, montas o menu e partilhas o link — sem instalações nem técnicos.'],
];

export default function RestaurantesLanding() {
  return (
    <main className="bg-paper text-ink">
      {/* ============ HERO ============ */}
      <header className="relative overflow-hidden bg-espresso text-cream">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.04]"
          style={{
            backgroundImage: 'radial-gradient(#F3EBDF 1px, transparent 1px)',
            backgroundSize: '24px 24px',
          }}
        />
        <div className="relative mx-auto max-w-5xl px-6">
          {/* nav mínima — sem distrações */}
          <nav className="flex items-center justify-between py-6">
            <div className="flex items-center gap-2">
              <Flame size={20} strokeWidth={2.4} className="text-brand" />
              <span className="font-display text-[19px] font-semibold tracking-tight">Menooo</span>
            </div>
            <a
              href={`${DASHBOARD_URL}/login`}
              className="text-[13px] font-medium text-cream/50 transition-colors hover:text-cream"
            >
              Já tenho conta
            </a>
          </nav>

          <div className="grid items-center gap-12 py-12 md:grid-cols-[1.1fr_0.9fr] md:py-16">
            <div>
              <p className="mb-5 text-[11.5px] font-semibold uppercase tracking-[0.22em] text-brand">
                Para restaurantes · sem comissões
              </p>
              <h1 className="font-display text-[38px] font-semibold leading-[1.05] tracking-tight sm:text-[50px]">
                A tua loja de encomendas online. E o dinheiro é <em className="text-brand">todo teu.</em>
              </h1>
              <p className="mt-6 max-w-md text-[15.5px] leading-relaxed text-cream/60">
                Encomendas, reservas e pedidos à mesa por QR — tudo num só sistema, por{' '}
                <strong className="font-semibold text-cream">€9,90/mês fixos</strong>, sem
                percentagens por encomenda. A alternativa self-hosted ao GloriaFood.
              </p>
              <div className="mt-8">
                <PrimaryCTA />
              </div>
              <p className="mt-4 text-[12.5px] text-cream/45">
                7 dias grátis · sem cartão de crédito · cancela quando quiseres
              </p>
            </div>

            <PhoneStore />
          </div>
        </div>

        {/* barra de confiança — acima/junto à dobra */}
        <div className="relative border-t border-cream/10">
          <div className="mx-auto grid max-w-5xl grid-cols-2 gap-y-4 px-6 py-5 sm:grid-cols-4">
            {[
              ['0%', 'de comissões'],
              ['7 dias', 'grátis, sem cartão'],
              ['€9,90', 'por mês, fixo'],
              ['Sem', 'fidelização'],
            ].map(([v, l]) => (
              <div key={l} className="flex items-center gap-2.5 sm:justify-center">
                <Check size={15} className="shrink-0 text-brand" />
                <span className="text-[13px] text-cream/70">
                  <strong className="font-semibold text-cream">{v}</strong> {l}
                </span>
              </div>
            ))}
          </div>
        </div>
      </header>

      {/* ============ PROVA (loja demo real) ============ */}
      <section className="border-b border-line">
        <div className="mx-auto flex max-w-5xl flex-col items-center gap-5 px-6 py-8 text-center sm:flex-row sm:justify-between sm:text-left">
          <p className="text-[14px] text-ink-soft">
            <strong className="font-semibold text-ink">Não acreditas?</strong> Abre uma loja Menooo a
            funcionar a sério e experimenta a encomendar.
          </p>
          <a
            href="/pizzaria-demo"
            className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-ink/15 px-5 py-2.5 text-[13.5px] font-semibold text-ink transition-colors hover:border-brand-dark hover:text-brand-dark"
          >
            Ver loja de exemplo <ArrowRight size={15} />
          </a>
        </div>
      </section>

      {/* ============ PROBLEMA / BENEFÍCIO — sem comissões ============ */}
      <section className="mx-auto max-w-5xl px-6 py-20">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.22em] text-brand-dark">
            O que está em jogo
          </p>
          <h2 className="mt-3 font-display text-[30px] font-semibold leading-tight tracking-tight">
            As apps de entrega ficam com uma fatia de cada encomenda. O Menooo, com nada.
          </h2>
        </div>
        <div className="mx-auto mt-10 grid max-w-2xl gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-line bg-white p-6 text-center">
            <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-ink-mute">
              Apps de entrega
            </p>
            <p className="mt-3 font-display text-[42px] font-semibold leading-none text-ink">−20% a 30%</p>
            <p className="mt-2 text-[13px] text-ink-soft">de comissão em cada encomenda</p>
          </div>
          <div className="rounded-xl border-2 border-brand-dark bg-brand-soft/40 p-6 text-center">
            <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-brand-dark">
              A tua loja Menooo
            </p>
            <p className="mt-3 font-display text-[42px] font-semibold leading-none text-brand-dark">€0</p>
            <p className="mt-2 text-[13px] text-ink-soft">por encomenda · €9,90/mês fixos</p>
          </div>
        </div>
        <p className="mx-auto mt-6 max-w-lg text-center text-[13.5px] leading-relaxed text-ink-soft">
          Num mês de €5.000 em encomendas, uma comissão de 25% são ~€1.250. Com o Menooo, esse
          dinheiro fica no teu bolso.
        </p>
      </section>

      {/* ============ FUNCIONALIDADES — 3 pilares ============ */}
      <section className="border-y border-line bg-cream/40">
        <div className="mx-auto max-w-5xl px-6 py-20">
          <div className="mx-auto max-w-2xl text-center">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.22em] text-brand-dark">
              Tudo num só sistema
            </p>
            <h2 className="mt-3 font-display text-[30px] font-semibold leading-tight tracking-tight">
              Encomendas, reservas e mesa — sem três apps diferentes.
            </h2>
          </div>
          <div className="mt-12 grid gap-5 md:grid-cols-3">
            {PILLARS.map(({ icon: Icon, t, d }) => (
              <div key={t} className="rounded-xl border border-line bg-white p-6">
                <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-brand-soft">
                  <Icon size={20} className="text-brand-dark" />
                </div>
                <h3 className="mt-4 text-[16px] font-semibold">{t}</h3>
                <p className="mt-2 text-[13.5px] leading-relaxed text-ink-soft">{d}</p>
              </div>
            ))}
          </div>
          <div className="mt-5 grid gap-5 sm:grid-cols-3">
            {EXTRAS.map(({ icon: Icon, t, d }) => (
              <div key={t} className="flex items-start gap-3 rounded-xl border border-line bg-white/60 p-4">
                <Icon size={17} className="mt-0.5 shrink-0 text-brand-dark" />
                <div>
                  <p className="text-[13.5px] font-semibold">{t}</p>
                  <p className="mt-0.5 text-[12.5px] leading-snug text-ink-soft">{d}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ============ COMO FUNCIONA — 3 passos ============ */}
      <section className="mx-auto max-w-5xl px-6 py-20">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.22em] text-brand-dark">
            Em minutos, não em dias
          </p>
          <h2 className="mt-3 font-display text-[30px] font-semibold leading-tight tracking-tight">
            Como funciona
          </h2>
        </div>
        <div className="mt-12 grid gap-10 md:grid-cols-3">
          {[
            ['1', 'Cria a tua loja', 'Nome do restaurante, endereço próprio e dados de acesso. Dois minutos, sem cartão.'],
            ['2', 'Monta o menu e as mesas', 'Produtos, tamanhos e extras. Ativa reservas e gera os QR das mesas se quiseres.'],
            ['3', 'Recebe pedidos', 'Partilha o link ou o QR. Os pedidos caem no balcão ao vivo, com alarme e talão.'],
          ].map(([n, t, d]) => (
            <div key={n} className="relative">
              <span className="font-display text-[40px] font-semibold leading-none text-brand">{n}</span>
              <h3 className="mt-3 text-[15px] font-semibold">{t}</h3>
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-soft">{d}</p>
            </div>
          ))}
        </div>
        <div className="mt-12 flex justify-center">
          <PrimaryCTA />
        </div>
      </section>

      {/* ============ PREÇO ============ */}
      <section className="border-y border-line bg-cream/40">
        <div className="mx-auto max-w-5xl px-6 py-20">
          <div className="mx-auto max-w-md rounded-2xl border border-ink/15 bg-white px-8 py-10 text-center shadow-card">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.22em] text-brand-dark">
              Um plano, sem letras pequenas
            </p>
            <p className="mt-5 font-display text-[54px] font-semibold leading-none tracking-tight">
              €9,90
              <span className="font-sans text-[15px] font-medium text-ink-mute"> /mês</span>
            </p>
            <p className="mt-2 text-[13px] text-ink-mute">depois de 7 dias de teste gratuito</p>
            <ul className="mx-auto mt-7 max-w-xs space-y-2.5 text-left text-[13.5px] text-ink-soft">
              {[
                'Encomendas ilimitadas, sem comissões',
                'Reservas de mesas e pedidos à mesa por QR',
                'Receção em tempo real e impressão de talões',
                'Widget para o teu site e código QR',
                'Cancela quando quiseres, sem fidelização',
              ].map((li) => (
                <li key={li} className="flex gap-3">
                  <Check size={16} className="mt-0.5 shrink-0 text-brand-dark" />
                  {li}
                </li>
              ))}
            </ul>
            <div className="mt-9 flex justify-center">
              <PrimaryCTA />
            </div>
          </div>
        </div>
      </section>

      {/* ============ FAQ — tira objeções ============ */}
      <section className="mx-auto max-w-2xl px-6 py-20">
        <h2 className="text-center font-display text-[28px] font-semibold leading-tight tracking-tight">
          Perguntas frequentes
        </h2>
        <div className="mt-10 divide-y divide-line border-y border-line">
          {FAQS.map(([q, a]) => (
            <details key={q} className="group py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[14.5px] font-semibold">
                {q}
                <span className="text-ink-mute transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="mt-2.5 text-[13.5px] leading-relaxed text-ink-soft">{a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* ============ CTA FINAL ============ */}
      <section className="bg-espresso text-cream">
        <div className="mx-auto max-w-5xl px-6 py-20 text-center">
          <h2 className="mx-auto max-w-xl font-display text-[32px] font-semibold leading-tight tracking-tight">
            Põe o teu restaurante a vender online hoje.
          </h2>
          <p className="mx-auto mt-4 max-w-md text-[14.5px] leading-relaxed text-cream/60">
            Sete dias grátis, sem cartão. Se gostares, ficam €9,90/mês — sem comissões e sem
            fidelização.
          </p>
          <div className="mt-8 flex justify-center">
            <PrimaryCTA />
          </div>
          <ul className="mx-auto mt-9 flex max-w-lg flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[12.5px] text-cream/50">
            {['Sem comissões', 'Sem cartão para começar', 'Sem fidelização', 'Apoio em português'].map(
              (li) => (
                <li key={li} className="flex items-center gap-1.5">
                  <Check size={13} className="text-brand" />
                  {li}
                </li>
              ),
            )}
          </ul>
        </div>
      </section>

      {/* ============ rodapé mínimo ============ */}
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-7 text-[12px] text-ink-mute">
          <span className="flex items-center gap-1.5">
            <Flame size={13} className="text-brand" />
            <span className="font-display text-[13px] font-semibold text-ink-soft">Menooo</span>
          </span>
          <nav className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <a href="/termos" className="hover:text-ink">
              Termos
            </a>
            <a href="/privacidade" className="hover:text-ink">
              Privacidade
            </a>
            <a
              href="https://www.livroreclamacoes.pt/Inicio/"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink"
            >
              Livro de Reclamações
            </a>
          </nav>
          <span>© {new Date().getFullYear()} — encomendas online para restaurantes</span>
        </div>
      </footer>
    </main>
  );
}
