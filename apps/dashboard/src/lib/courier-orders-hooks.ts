'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface CourierOrderItemModifier {
  name: string;
}

export interface CourierOrderItem {
  name: string;
  quantity: number;
  modifiers: CourierOrderItemModifier[];
}

/** Pedido atribuído ao estafeta autenticado (Fase 1, Task 5) — só READY/OUT_FOR_DELIVERY. */
export interface CourierOrder {
  id: string;
  number: number;
  status: 'READY' | 'OUT_FOR_DELIVERY';
  type: 'DELIVERY' | 'PICKUP' | 'DINE_IN';
  createdAt: string;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string | null;
  deliveryCity: string | null;
  deliveryZipCode: string | null;
  notes: string | null;
  total: string;
  paymentMethod: string;
  changeFor: string | null;
  items: CourierOrderItem[];
}

/**
 * Pedidos atribuídos ao estafeta, com sondagem a cada 15s (sem WebSocket nesta
 * Fase 1). Pára a sondagem em erro — uma sessão inválida/expirada não deve
 * continuar a martelar o endpoint; o interceptor 401 do `api.ts` trata o logout.
 */
export function useCourierOrders() {
  return useQuery({
    queryKey: ['courier-orders'],
    queryFn: async () => (await api.get<CourierOrder[]>('/courier/orders')).data,
    refetchInterval: (query) => (query.state.error ? false : 15_000),
    retry: false,
  });
}

export function useCourierAdvance() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'OUT_FOR_DELIVERY' | 'COMPLETED' }) =>
      (await api.patch(`/courier/orders/${id}/status`, { status })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['courier-orders'] }),
  });
}
