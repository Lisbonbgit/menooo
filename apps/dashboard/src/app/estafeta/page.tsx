'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Phone, Navigation2, Banknote, StickyNote } from 'lucide-react';
import { useAuthStore } from '@/lib/auth-store';
import { useAuthHydrated } from '@/lib/use-hydrated';
import { useCourierOrders, useCourierAdvance, type CourierOrder } from '@/lib/courier-orders-hooks';
import { AppShell } from '@/components/AppShell';

const PAYMENT_LABELS: Record<string, string> = {
  CASH: 'Dinheiro',
  CARD_ON_DELIVERY: 'Cartão na entrega',
  MBWAY: 'MB WAY',
  CARD_ONLINE: 'Cartão online',
};

/** Destino da rota no Google Maps a partir da morada de entrega. */
function mapsHref(order: CourierOrder): string {
  const destination = [order.deliveryAddress, order.deliveryZipCode, order.deliveryCity]
    .filter(Boolean)
    .join(', ');
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`;
}

/** Próximo estado do pedido, conforme o estado atual — READY (a caminho da porta do
 * estafeta) avança para OUT_FOR_DELIVERY; OUT_FOR_DELIVERY conclui a entrega. */
function nextAction(order: CourierOrder): { label: string; status: 'OUT_FOR_DELIVERY' | 'COMPLETED' } {
  return order.status === 'READY'
    ? { label: 'A caminho', status: 'OUT_FOR_DELIVERY' }
    : { label: 'Entregue', status: 'COMPLETED' };
}

export default function CourierOrdersPage() {
  const router = useRouter();
  const token = useAuthStore((s) => s.token);
  const hydrated = useAuthHydrated();

  useEffect(() => {
    if (!hydrated) return;
    if (!token) router.replace('/estafeta/entrar');
  }, [hydrated, token, router]);

  const { data: orders, isLoading } = useCourierOrders();
  const advance = useCourierAdvance();

  async function onAdvance(order: CourierOrder) {
    const { status } = nextAction(order);
    try {
      await advance.mutateAsync({ id: order.id, status });
    } catch (err: any) {
      toast.error(err?.response?.data?.message ?? 'Não foi possível atualizar o pedido.');
    }
  }

  // sem sessão: nada a mostrar, o efeito acima já está a redirecionar
  if (!hydrated || !token) return null;

  return (
    <AppShell title="Os teus pedidos" kicker="Estafeta">
      {isLoading && <p className="text-[13px] text-ink-mute">A carregar…</p>}

      {!isLoading && (orders?.length ?? 0) === 0 && (
        <p className="rounded-2xl border border-line bg-white px-4 py-8 text-center text-[13px] text-ink-mute">
          Sem pedidos atribuídos de momento.
        </p>
      )}

      <div className="flex flex-col gap-4">
        {orders?.map((order) => {
          const action = nextAction(order);
          const showChange = order.paymentMethod === 'CASH' && !!order.changeFor;
          return (
            <div key={order.id} className="rounded-2xl border border-line bg-white p-4 shadow-card">
              <div className="mb-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-display text-lg font-semibold leading-tight">
                    #{order.number} · {order.customerName}
                  </p>
                  <p className="mt-0.5 text-[12px] uppercase tracking-[0.1em] text-ink-mute">
                    {order.status === 'READY' ? 'Pronto para sair' : 'Em entrega'}
                  </p>
                </div>
                <a
                  href={`tel:${order.customerPhone}`}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg bg-brand/10 px-3 py-2 text-[13px] font-semibold text-brand"
                >
                  <Phone size={14} /> Ligar
                </a>
              </div>

              <ul className="mb-3 space-y-1 text-[13.5px] text-ink-soft">
                {order.items.map((item, i) => (
                  <li key={i}>
                    {item.quantity}× {item.name}
                    {item.modifiers.length > 0 && (
                      <span className="text-ink-mute">
                        {' '}
                        ({item.modifiers.map((m) => m.name).join(', ')})
                      </span>
                    )}
                  </li>
                ))}
              </ul>

              {order.notes && (
                <p className="mb-3 flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900">
                  <StickyNote size={13} className="mt-0.5 shrink-0" /> {order.notes}
                </p>
              )}

              <div className="mb-3 flex items-center justify-between gap-3 rounded-lg bg-cream/50 px-3 py-2.5">
                <p className="min-w-0 text-[13px] leading-snug text-ink-soft">
                  {[order.deliveryAddress, order.deliveryZipCode, order.deliveryCity]
                    .filter(Boolean)
                    .join(', ') || 'Sem morada'}
                </p>
                <a
                  href={mapsHref(order)}
                  target="_blank"
                  rel="noreferrer"
                  className="flex shrink-0 items-center gap-1.5 text-[13px] font-semibold text-brand"
                >
                  <Navigation2 size={14} /> Navegar
                </a>
              </div>

              <div className="mb-3 flex items-center justify-between text-[13px] text-ink-soft">
                <span>{PAYMENT_LABELS[order.paymentMethod] ?? order.paymentMethod}</span>
                {showChange && (
                  <span className="flex items-center gap-1.5 font-medium">
                    <Banknote size={14} /> Troco para {Number(order.changeFor).toFixed(2)} €
                  </span>
                )}
              </div>

              <button
                onClick={() => onAdvance(order)}
                disabled={advance.isPending}
                className="w-full rounded-xl bg-brand py-3 text-[14.5px] font-semibold text-white shadow-card transition-colors hover:bg-brand-dark disabled:opacity-60"
              >
                {action.label}
              </button>
            </div>
          );
        })}
      </div>
    </AppShell>
  );
}
