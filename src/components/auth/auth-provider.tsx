"use client";

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from "react";
import {
  getCurrentUser, login as loginRequest, logout as logoutRequest,
} from "../../lib/api/auth";
import { notifyAuthChanged } from "../../lib/auth/events";
import { ApiError } from "../../lib/api/errors";
import type { InitialAuthState, LoginCredentials, User } from "../../lib/auth/types.js";

export type { InitialAuthState } from "../../lib/auth/types.js";

export type AuthState = InitialAuthState
  | { status: "loading"; user: null; error: null }
  // In error state, user is last known identity, not a verified active session.
  | { status: "error"; user: User | null; error: ApiError };

export type AuthContextValue = AuthState & {
  /** Failures reject with ApiError; form submission state belongs to the caller. */
  login(credentials: LoginCredentials): Promise<void>;
  logout(): Promise<void>;
  /** Resolves with the verified user, or null if signed out or superseded. */
  refreshSession(): Promise<User | null>;
  /** Forgets the identity until a new answer, and discards any check in flight. */
  suspend(): void;
  /** The server validation this provider was mounted with, if any. */
  snapshot: InitialAuthState | undefined;
};

const AuthContext = createContext<AuthContextValue | null>(null);
const signedOut: InitialAuthState = { status: "unauthenticated", user: null, error: null };
const loading: AuthState = { status: "loading", user: null, error: null };

function normalizeError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError("network", "Unable to verify authentication");
}

function isUnauthorized(error: ApiError): boolean {
  return error.kind === "http" && error.status === 401;
}

/** UI state only: FastAPI remains responsible for authentication/authorization.
 * initialState is a mount-time, server-validated snapshot, not a controlled prop.
 */
export function AuthProvider({ children, initialState }: {
  children: ReactNode;
  initialState?: InitialAuthState;
}) {
  const [state, setState] = useState<AuthState>(initialState ?? loading);
  const [snapshot] = useState(initialState);
  const current = useRef(state);
  const initial = useRef(initialState);
  const mounted = useRef(false);
  const revision = useRef(0);
  const read = useRef<AbortController | null>(null);
  const mutating = useRef(false);

  const publish = useCallback((next: AuthState) => {
    current.current = next;
    setState(next);
  }, []);

  const invalidateRead = useCallback(() => {
    revision.current += 1;
    read.current?.abort();
    read.current = null;
    return revision.current;
  }, []);

  const assertAvailable = useCallback(() => {
    if (!mounted.current) throw new ApiError("cancelled", "Authentication provider is unmounted");
    if (mutating.current) throw new ApiError("invalid-request", "An authentication operation is already in progress");
  }, []);

  const refreshSession = useCallback(async () => {
    assertAvailable();
    const ticket = invalidateRead();
    const controller = new AbortController();
    read.current = controller;
    const previousUser = current.current.user;
    publish(loading);
    try {
      const user = await getCurrentUser({ signal: controller.signal });
      if (mounted.current && revision.current === ticket) {
        publish({ status: "authenticated", user, error: null });
        return user;
      }
      return null;
    } catch (cause) {
      const error = normalizeError(cause);
      if (mounted.current && revision.current === ticket) {
        if (isUnauthorized(error)) { publish(signedOut); return null; }
        publish({ status: "error", user: previousUser, error });
      }
      throw error;
    } finally {
      if (read.current === controller) read.current = null;
    }
  }, [assertAvailable, invalidateRead, publish]);

  const suspend = useCallback(() => {
    // A sign-in or sign-out in flight still publishes its own result.
    if (!mutating.current) invalidateRead();
    // A new object, so consumers render again even if a check was already running.
    publish({ ...loading });
  }, [invalidateRead, publish]);

  const login = useCallback(async (credentials: LoginCredentials) => {
    assertAvailable();
    mutating.current = true;
    const ticket = invalidateRead();
    const previous = current.current;
    try {
      // Do not cancel writes: abort cannot undo a server-side session mutation.
      const user = await loginRequest(credentials);
      notifyAuthChanged();
      if (mounted.current && revision.current === ticket) {
        publish({ status: "authenticated", user, error: null });
      }
    } catch (cause) {
      // A failed login is a form error, not evidence that an existing session ended.
      // If it superseded initialization, restore an explicit unknown/error state.
      const error = normalizeError(cause);
      if (mounted.current && revision.current === ticket && previous.status === "loading") {
        publish({ status: "error", user: null, error });
      }
      throw error;
    } finally {
      mutating.current = false;
    }
  }, [assertAvailable, invalidateRead, publish]);

  const logout = useCallback(async () => {
    assertAvailable();
    mutating.current = true;
    const ticket = invalidateRead();
    const previousUser = current.current.user;
    try {
      await logoutRequest();
      notifyAuthChanged();
      if (mounted.current && revision.current === ticket) publish(signedOut);
    } catch (cause) {
      const error = normalizeError(cause);
      if (isUnauthorized(error)) {
        notifyAuthChanged();
        if (mounted.current && revision.current === ticket) publish(signedOut);
        return;
      }
      if (mounted.current && revision.current === ticket) {
        publish({ status: "error", user: previousUser, error });
      }
      throw error;
    } finally {
      mutating.current = false;
    }
  }, [assertAvailable, invalidateRead, publish]);

  useEffect(() => {
    mounted.current = true;
    if (initial.current === undefined) {
      // Errors are exposed through Context; initialization has no calling form.
      void refreshSession().catch(() => {});
    }
    return () => {
      mounted.current = false;
      invalidateRead();
    };
  }, [invalidateRead, refreshSession]);

  const value = useMemo<AuthContextValue>(() => ({ ...state, login, logout, refreshSession, suspend, snapshot }),
    [state, login, logout, refreshSession, suspend, snapshot]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const auth = useContext(AuthContext);
  if (auth === null) throw new Error("useAuth must be used within an AuthProvider");
  return auth;
}
