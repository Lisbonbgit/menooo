'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { clsx } from 'clsx';
import { Bike, Check, Copy, Eye, EyeOff, KeyRound, Phone, Plus, Trash2, Unlink } from 'lucide-react';
import {
  useCouriers,
  useCreateCourier,
  useCourierPairCode,
  useDeleteCourier,
  useUnpairCourier,
  useUpdateCourier,
  type Courier,
} from '@/lib/couriers-hooks';

// O código morre ao fim de 10 min no servidor (PAIR_CODE_TTL_MS), mas o endpoint só
// devolve o `display` — sem expiresAt. Replicamos a validade aqui para a contagem
// visual bater certo com o servidor (mesmo valor usado em KitchenPairing).
const PAIR_CODE_TTL_MS = 10 * 60 * 1000;

function errorMessage(e: any, fallback: string): string {
  return e?.response?.data?.message ?? fallback;
}

/**
 * Gestão de estafetas do backoffice (Fase 1, Task 7): criar/ativar/remover estafetas e
 * gerar o código de emparelhamento que a app do estafeta (Task 9) vai consumir.
 */
export function CouriersManager() {
  const couriers = useCouriers();
  const create = useCreateCourier();

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');

  async function addCourier(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      toast.error('Indica o nome do estafeta.');
      return;
    }
    try {
      await create.mutateAsync({ name: name.trim(), phone: phone.trim() || undefined });
      setName('');
      setPhone('');
      toast.success('Estafeta adicionado');
    } catch (err: any) {
      toast.error(errorMessage(err, 'Erro ao adicionar o estafeta'));
    }
  }

  const list = couriers.data ?? [];

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-line bg-white p-4 shadow-card">
        <form onSubmit={addCourier} className="flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1 space-y-1.5">
            <label className="block text-[12px] font-medium text-ink-soft">Nome</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: João Silva"
              className="w-full rounded-xl border border-line bg-white px-3 py-2 text-[13.5px] outline-none focus:border-brand"
            />
          </div>
          <div className="min-w-48 flex-1 space-y-1.5">
            <label className="block text-[12px] font-medium text-ink-soft">Telefone (opcional)</label>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Ex.: 912 345 678"
              className="w-full rounded-xl border border-line bg-white px-3 py-2 text-[13.5px] outline-none focus:border-brand"
            />
          </div>
          <button
            type="submit"
            disabled={create.isPending}
            className="flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-[13.5px] font-semibold text-white shadow-card transition-colors hover:bg-brand-dark disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Plus size={16} /> Adicionar estafeta
          </button>
        </form>
      </div>

      {couriers.isLoading ? (
        <p className="text-ink-mute">A carregar…</p>
      ) : list.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-line py-16 text-center">
          <Bike size={30} className="text-ink-mute" strokeWidth={1.5} />
          <div>
            <p className="font-medium">Ainda não tens estafetas.</p>
            <p className="mt-1 text-[13px] text-ink-mute">
              Adiciona o primeiro acima — depois gera-lhe um código para emparelhar a app.
            </p>
          </div>
        </div>
      ) : (
        <ul className="stagger divide-y divide-line overflow-hidden rounded-xl border border-line bg-white shadow-card">
          {list.map((c) => (
            <CourierRow key={c.id} courier={c} />
          ))}
        </ul>
      )}

      <div className="rounded-xl border border-line bg-white p-4 shadow-card">
        <h2 className="flex items-center gap-1.5 text-[14px] font-semibold">
          <Bike size={16} className="text-brand" /> App do estafeta
        </h2>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
          A app Android chega em breve; para testar, abre o modo estafeta no telemóvel e usa o
          código de um estafeta gerado acima.
        </p>
        <Link
          href="/estafeta/entrar"
          className="mt-2 inline-block text-[13px] font-medium text-brand hover:underline"
        >
          Abrir modo estafeta →
        </Link>
      </div>
    </div>
  );
}

function CourierRow({ courier }: { courier: Courier }) {
  const update = useUpdateCourier();
  const del = useDeleteCourier();
  const pairCode = useCourierPairCode();
  const unpair = useUnpairCourier();

  const [code, setCode] = useState<{ value: string; expiresAt: number } | null>(null);
  const [expirado, setExpirado] = useState(false);

  // O código morre ao fim de 10 min: sem isto ficava no ecrã a dizer "válido" para
  // sempre e o dono ia escrevê-lo mais tarde na app levando "código inválido" sem
  // perceber porquê (mesmo mecanismo que KitchenPairing).
  useEffect(() => {
    if (!code) return;
    const restante = code.expiresAt - Date.now();
    if (restante <= 0) {
      setExpirado(true);
      return;
    }
    setExpirado(false);
    const t = setTimeout(() => setExpirado(true), restante);
    return () => clearTimeout(t);
  }, [code]);

  async function toggleActive() {
    try {
      await update.mutateAsync({ id: courier.id, active: !courier.active });
    } catch (err: any) {
      toast.error(errorMessage(err, 'Erro ao atualizar o estafeta'));
    }
  }

  async function generateCode() {
    try {
      const { display } = await pairCode.mutateAsync(courier.id);
      setCode({ value: display, expiresAt: Date.now() + PAIR_CODE_TTL_MS });
      toast.success('Código gerado. Válido 10 minutos.');
    } catch (err: any) {
      toast.error(errorMessage(err, 'Não foi possível gerar o código.'));
    }
  }

  async function copiar(valor: string) {
    try {
      // Sem o await, um clipboard indisponível (contexto não-seguro) ou uma rejeição
      // de permissão passavam em silêncio e o toast mentia na mesma.
      await navigator.clipboard.writeText(valor);
      toast.success('Copiado.');
    } catch {
      toast.error('Não foi possível copiar — escreve o código à mão.');
    }
  }

  async function doUnpair() {
    if (
      !confirm(
        `Desemparelhar "${courier.name}"? Deixa de conseguir aceder à app até voltares a gerar um código novo.`,
      )
    ) {
      return;
    }
    try {
      await unpair.mutateAsync(courier.id);
      setCode(null);
      toast.success('Estafeta desemparelhado.');
    } catch (err: any) {
      toast.error(errorMessage(err, 'Não foi possível desemparelhar.'));
    }
  }

  async function remove() {
    if (!confirm(`Remover "${courier.name}"? Perde o acesso à app e não pode ser desfeito.`)) return;
    try {
      await del.mutateAsync(courier.id);
      toast.success('Estafeta removido');
    } catch (err: any) {
      toast.error(errorMessage(err, 'Erro ao remover o estafeta'));
    }
  }

  return (
    <li className={clsx('flex flex-col gap-3 px-4 py-3.5', !courier.active && 'opacity-50')}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-40 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[14px] font-medium">{courier.name}</span>
            <span
              className={clsx(
                'flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold',
                courier.paired ? 'bg-green-100 text-green-800' : 'bg-stone-200 text-stone-500',
              )}
            >
              {courier.paired && <Check size={10} />}
              {courier.paired ? 'Emparelhado' : 'Por emparelhar'}
            </span>
            {!courier.active && (
              <span className="rounded-full bg-stone-200 px-2 py-0.5 text-[10.5px] font-semibold text-stone-500">
                inativo
              </span>
            )}
          </div>
          {courier.phone && (
            <p className="mt-0.5 flex items-center gap-1 text-[12px] text-ink-mute">
              <Phone size={11} /> {courier.phone}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={generateCode}
            disabled={pairCode.isPending}
            title="Gerar código de emparelhamento"
            className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[12px] font-medium text-ink-soft transition-colors hover:border-brand/40 hover:text-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
          >
            <KeyRound size={14} /> Gerar código
          </button>
          {courier.paired && (
            <button
              onClick={doUnpair}
              disabled={unpair.isPending}
              title="Desemparelhar"
              className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[12px] font-medium text-ink-soft transition-colors hover:border-brand/40 hover:text-brand-dark disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Unlink size={14} /> Desemparelhar
            </button>
          )}
          <button
            onClick={toggleActive}
            disabled={update.isPending}
            title={courier.active ? 'Desativar' : 'Ativar'}
            className="rounded-lg p-1.5 text-ink-mute transition-colors hover:bg-cream hover:text-ink"
          >
            {courier.active ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
          <button
            onClick={remove}
            disabled={del.isPending}
            title="Remover"
            className="rounded-lg p-1.5 text-ink-mute transition-colors hover:bg-red-50 hover:text-red-600"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>

      {code && (
        <div className="rounded-xl border border-line bg-paper p-3.5">
          <p className="text-[11px] uppercase tracking-[0.16em] text-ink-mute">
            {expirado ? 'Este código expirou' : 'Código de emparelhamento'}
          </p>
          <div className="mt-2 flex items-center gap-3">
            <code
              className={clsx(
                'select-all font-mono text-[17px] font-semibold tracking-wider',
                expirado && 'text-ink-mute line-through',
              )}
            >
              {code.value}
            </code>
            {!expirado && (
              <button
                type="button"
                onClick={() => void copiar(code.value)}
                className="text-ink-mute transition-colors hover:text-brand"
                title="Copiar"
              >
                <Copy size={14} />
              </button>
            )}
          </div>
          <p className="mt-1.5 text-[12px] text-ink-mute">
            {expirado
              ? 'Gera outro para emparelhar a app.'
              : 'Válido 10 minutos e só serve uma vez.'}
          </p>
        </div>
      )}

      {!code && courier.pendingCode && (
        <p className="text-[12px] text-ink-soft">
          Há um código gerado que ainda não foi usado. Se não o tens à mão, gera outro — o
          anterior deixa de servir.
        </p>
      )}
    </li>
  );
}
