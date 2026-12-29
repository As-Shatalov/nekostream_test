import { createContext, useContext } from 'react';
import type { User } from '../types.ts';

export type AuthCtx = { user: User | null; loading: boolean; refresh: () => Promise<void>; logout: () => Promise<void> };

export const AuthContext = createContext<AuthCtx>({ user: null, loading: true, refresh: async () => {}, logout: async () => {} });
export const useAuth = () => useContext(AuthContext);
