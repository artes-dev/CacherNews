import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';
import { login as hnLogin } from '@/api';

export const SECURE_STORE_COOKIE_KEY = 'cachernews.hn_cookie';
export const SECURE_STORE_USERNAME_KEY = 'cachernews.hn_username';

export interface SessionStoreState {
  username: string | null;
  isAuthenticated: boolean;
  hydrated: boolean;
  sessionExpired: boolean;
  isLoggingIn: boolean;
  loginError: string | null;
  hydrateSession: () => Promise<void>;
  login: (username: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
  getCookie: () => Promise<string | null>;
  markSessionExpired: () => void;
  clearLoginError: () => void;
}

export const useSessionStore = create<SessionStoreState>((set) => ({
  username: null,
  isAuthenticated: false,
  hydrated: false,
  sessionExpired: false,
  isLoggingIn: false,
  loginError: null,

  async hydrateSession(): Promise<void> {
    try {
      const [cookie, username] = await Promise.all([
        SecureStore.getItemAsync(SECURE_STORE_COOKIE_KEY),
        SecureStore.getItemAsync(SECURE_STORE_USERNAME_KEY),
      ]);
      const hasSession = Boolean(cookie && cookie.trim() && username && username.trim());
      set({
        username: hasSession ? username!.trim() : null,
        isAuthenticated: hasSession,
        hydrated: true,
        sessionExpired: false,
      });
    } catch {
      set({
        username: null,
        isAuthenticated: false,
        hydrated: true,
      });
    }
  },

  async login(username: string, password: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = username.trim();
    if (!trimmed || !password) {
      const error = 'Username and password are required';
      set({ loginError: error });
      return { ok: false, error };
    }

    set({ isLoggingIn: true, loginError: null });
    try {
      const result = await hnLogin(trimmed, password);
      if (!result.ok || !result.cookie) {
        const error = result.error ?? 'Sign in failed';
        set({ isLoggingIn: false, loginError: error });
        return { ok: false, error };
      }

      const resolvedUser = result.username ?? trimmed;
      await Promise.all([
        SecureStore.setItemAsync(SECURE_STORE_COOKIE_KEY, result.cookie),
        SecureStore.setItemAsync(SECURE_STORE_USERNAME_KEY, resolvedUser),
      ]);

      set({
        username: resolvedUser,
        isAuthenticated: true,
        hydrated: true,
        sessionExpired: false,
        isLoggingIn: false,
        loginError: null,
      });

      return { ok: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Sign in failed';
      set({ isLoggingIn: false, loginError: error });
      return { ok: false, error };
    }
  },

  async logout(): Promise<void> {
    await Promise.all([
      SecureStore.deleteItemAsync(SECURE_STORE_COOKIE_KEY).catch(() => {}),
      SecureStore.deleteItemAsync(SECURE_STORE_USERNAME_KEY).catch(() => {}),
    ]);
    set({
      username: null,
      isAuthenticated: false,
      sessionExpired: false,
      loginError: null,
    });
  },

  async getCookie(): Promise<string | null> {
    try {
      const cookie = await SecureStore.getItemAsync(SECURE_STORE_COOKIE_KEY);
      return cookie && cookie.trim() ? cookie : null;
    } catch {
      return null;
    }
  },

  markSessionExpired(): void {
    set({ sessionExpired: true });
  },

  clearLoginError(): void {
    set({ loginError: null });
  },
}));
