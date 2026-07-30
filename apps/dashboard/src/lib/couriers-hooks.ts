'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** Estafeta de delivery (Fase 1, Task 3) — o dono gere-os aqui e emparelha a app com um código. */
export interface Courier {
  id: string;
  name: string;
  phone: string | null;
  active: boolean;
  sortOrder: number;
  paired: boolean;
  pairedAt: string | null;
  pendingCode: boolean;
}

export function useCouriers() {
  return useQuery({
    queryKey: ['couriers'],
    queryFn: async () => (await api.get<Courier[]>('/couriers')).data,
  });
}

export function useCreateCourier() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: { name: string; phone?: string }) =>
      (await api.post<Courier>('/couriers', data)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['couriers'] }),
  });
}

export function useUpdateCourier() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...data }: { id: string; name?: string; phone?: string; active?: boolean }) =>
      (await api.patch(`/couriers/${id}`, data)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['couriers'] }),
  });
}

export function useDeleteCourier() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await api.delete(`/couriers/${id}`)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['couriers'] }),
  });
}

export function useCourierPairCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await api.post<{ display: string }>(`/couriers/${id}/pair-code`)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['couriers'] }),
  });
}

export function useUnpairCourier() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => (await api.delete(`/couriers/${id}/pair`)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['couriers'] }),
  });
}
