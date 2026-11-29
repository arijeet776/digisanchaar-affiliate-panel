import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, registerSessionExpiredHandler } from "../api/client";
import { clearTokens, getRefreshToken, setAccessToken, setRefreshToken } from "../api/tokenStore";

export type Role = "super_admin" | "manager" | "publisher";

interface CurrentUser {
  user_id: string;
  role: Role;
  account_status: string;
}

interface AuthContextValue {
  user: CurrentUser | null;
  loading: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadCurrentUser(): Promise<CurrentUser | null> {
    try {
      const { data } = await api.get<CurrentUser>("/auth/me");
      setUser(data);
      return data;
    } catch {
      setUser(null);
      return null;
    }
  }

  async function logout(): Promise<void> {
    const refreshToken = getRefreshToken();
    if (refreshToken) {
      try {
        await api.post("/auth/logout", { refresh_token: refreshToken });
      } catch {
        /* best-effort — clear local state regardless */
      }
    }
    clearTokens();
    setUser(null);
  }

  useEffect(() => {
    registerSessionExpiredHandler(() => {
      setUser(null);
    });

    // Hydrate: if a refresh token survived a reload, exchange it for a
    // fresh access token, then load the current (DB-authoritative) user.
    (async () => {
      const refreshToken = getRefreshToken();
      if (!refreshToken) {
        setLoading(false);
        return;
      }
      try {
        const { data } = await api.post<{ access_token: string; refresh_token: string }>("/auth/refresh", {
          refresh_token: refreshToken,
        });
        setAccessToken(data.access_token);
        setRefreshToken(data.refresh_token);
        await loadCurrentUser();
      } catch {
        clearTokens();
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function login(email: string, password: string): Promise<void> {
    setError(null);
    try {
      const { data } = await api.post<{ access_token: string; refresh_token: string }>("/auth/login", {
        email,
        password,
      });
      setAccessToken(data.access_token);
      setRefreshToken(data.refresh_token);
      const me = await loadCurrentUser();
      if (!me) {
        // Login itself succeeded, but we could not confirm who logged in
        // (e.g. a network blip right after). Don't silently navigate the
        // caller to a blank/looping state — surface it as a real error.
        throw new Error("You are signed in, but we could not load your account details. Please try again.");
      }
    } catch (e) {
      const message = e instanceof ApiError ? e.message : e instanceof Error ? e.message : "We could not sign you in right now. Please try again.";
      setError(message);
      throw e;
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, error, login, logout }}>{children}</AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
