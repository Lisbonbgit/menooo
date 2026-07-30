'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
  tenantId: string | null;
}

interface AuthState {
  token: string | null;
  refreshToken: string | null;
  user: AuthUser | null;
  kitchenDevice: boolean;
  courierDevice: boolean;
  setAuth: (token: string, refreshToken: string, user: AuthUser) => void;
  setSession: (token: string, refreshToken: string) => void;
  setKitchenDevice: (v: boolean) => void;
  setCourierDevice: (v: boolean) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      refreshToken: null,
      user: null,
      kitchenDevice: false,
      courierDevice: false,
      setAuth: (token, refreshToken, user) => set({ token, refreshToken, user }),
      // renova o par de tokens (ao mudar de unidade ativa ou ao renovar a sessão)
      setSession: (token, refreshToken) => set({ token, refreshToken }),
      setKitchenDevice: (kitchenDevice) => set({ kitchenDevice }),
      setCourierDevice: (courierDevice) => set({ courierDevice }),
      // logout NÃO limpa kitchenDevice/courierDevice: um tablet de cozinha ou
      // telemóvel de estafeta desemparelhado volta ao ecrã de emparelhamento,
      // não ao /login de email+password
      logout: () => set({ token: null, refreshToken: null, user: null }),
    }),
    { name: 'menoo-auth' },
  ),
);
