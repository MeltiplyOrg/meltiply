import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Navigate } from "@tanstack/react-router";
import { QueryClientContext } from "@tanstack/react-query";

import { authClient, type AuthUser } from "@/lib/auth-client";
import {
  authSessionQueryKey,
  authSessionQueryOptions,
  clearAuthSessionPrincipal,
  getAuthSessionSnapshot,
  reconcileAuthSessionPrincipal,
  resetQueryCacheForSession,
  type AuthSessionSnapshot,
} from "@/lib/auth-session";
import { authSessionRefreshedEvent } from "@/lib/runtime-events";
import { exitImpersonation } from "@/lib/impersonation";
import { readFunctionalStorage, writeFunctionalStorage } from "@meltiply/ui/cookie-consent";
import { WorkspaceLoadingSkeleton } from "@/components/layout/workspace-loading-skeleton";

export interface MeltiplyAuthContextValue {
  brandProfileId: string | null;
  cacheScope: string;
  impersonating: boolean;
  isLoaded: boolean;
  isSignedIn: boolean;
  refreshSession: () => Promise<void>;
  setBrandProfileId: (brandProfileId: string | null) => void;
  setWorkspaceId: (workspaceId: string | null) => void;
  signOut: () => Promise<void>;
  user: AuthUser | null;
  workspaceId: string | null;
}

const MeltiplyAuthContext = createContext<MeltiplyAuthContextValue | null>(null);

function selectedWorkspaceStorageKey(userId: string): string {
  return `meltiply.selected-workspace.${userId}`;
}

function readSelectedWorkspaceId(userId: string): string | null {
  return readFunctionalStorage(selectedWorkspaceStorageKey(userId));
}

function persistSelectedWorkspaceId(userId: string, workspaceId: string | null): void {
  writeFunctionalStorage(selectedWorkspaceStorageKey(userId), workspaceId);
}

export function AppAuthProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [workspaceId, setWorkspaceIdState] = useState<string | null>(null);
  const [impersonating, setImpersonating] = useState(false);
  const [brandProfileId, setBrandProfileId] = useState<string | null>(null);
  const [isLoaded, setIsLoaded] = useState<boolean>(false);
  const userIdRef = useRef<string | null>(null);
  const workspaceIdRef = useRef<string | null>(null);
  const latestSessionRead = useRef(0);
  const queryClient = useContext(QueryClientContext);
  const resetPrivateCache = useCallback(
    (session: AuthSessionSnapshot) => {
      if (!queryClient) return;
      resetQueryCacheForSession(queryClient, session);
    },
    [queryClient],
  );

  const clearSession = useCallback(() => {
    const trackedPrincipalCleared = queryClient ? clearAuthSessionPrincipal(queryClient) : false;
    if (!trackedPrincipalCleared && userIdRef.current !== null) resetPrivateCache(null);
    userIdRef.current = null;
    workspaceIdRef.current = null;
    setUser(null);
    setImpersonating(false);
    setWorkspaceIdState(null);
    setBrandProfileId(null);
  }, [queryClient, resetPrivateCache]);

  const resolveSession = useCallback(
    async (forceRefresh = false) => {
      const read = ++latestSessionRead.current;
      try {
        const result = queryClient
          ? forceRefresh
            ? await queryClient.fetchQuery({ ...authSessionQueryOptions(), staleTime: 0 })
            : await queryClient.ensureQueryData(authSessionQueryOptions())
          : await authClient.getSession();
        if (read !== latestSessionRead.current) return;
        const principalChanged = queryClient
          ? reconcileAuthSessionPrincipal(queryClient, result)
          : false;
        const nextUser = result?.user ?? null;
        const nextUserId = nextUser?.id ?? null;
        if (nextUserId !== userIdRef.current) {
          if (!principalChanged && userIdRef.current !== null) resetPrivateCache(result);
          userIdRef.current = nextUserId;
          const restoredWorkspaceId =
            nextUserId === null ? null : readSelectedWorkspaceId(nextUserId);
          workspaceIdRef.current = restoredWorkspaceId;
          setWorkspaceIdState(restoredWorkspaceId);
          setBrandProfileId(null);
        }
        setUser(nextUser);
        setImpersonating(Boolean(result?.session.impersonatedBy));
      } catch {
        if (read === latestSessionRead.current) clearSession();
      } finally {
        if (read === latestSessionRead.current) setIsLoaded(true);
      }
    },
    [clearSession, queryClient, resetPrivateCache],
  );

  const refreshSession = useCallback(() => resolveSession(true), [resolveSession]);

  const handleSignOut = useCallback(async () => {
    if (impersonating) {
      await exitImpersonation();
      return;
    }
    try {
      await authClient.signOut();
    } finally {
      latestSessionRead.current += 1;
      clearSession();
      queryClient?.setQueryData(authSessionQueryKey, null);
      setIsLoaded(true);
    }
  }, [clearSession, impersonating, queryClient]);

  const setWorkspaceId = useCallback(
    (nextWorkspaceId: string | null) => {
      if (workspaceIdRef.current !== nextWorkspaceId && userIdRef.current !== null) {
        resetPrivateCache(queryClient ? getAuthSessionSnapshot(queryClient) : null);
      }
      workspaceIdRef.current = nextWorkspaceId;
      setWorkspaceIdState(nextWorkspaceId);
      setBrandProfileId(null);
      if (userIdRef.current !== null) {
        persistSelectedWorkspaceId(userIdRef.current, nextWorkspaceId);
      }
    },
    [queryClient, resetPrivateCache],
  );

  useEffect(() => {
    let active = true;

    queueMicrotask(() => {
      if (active) void resolveSession();
    });

    const onSessionRefreshed = () => {
      if (active) void refreshSession();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && active) {
        void refreshSession();
      }
    };

    const refreshInterval = window.setInterval(
      () => {
        if (active) void refreshSession();
      },
      4 * 60 * 1000,
    );

    window.addEventListener(authSessionRefreshedEvent, onSessionRefreshed);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      active = false;
      window.clearInterval(refreshInterval);
      window.removeEventListener(authSessionRefreshedEvent, onSessionRefreshed);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshSession, resolveSession]);

  const cacheScope = useMemo(
    () => JSON.stringify([user?.id ?? null, workspaceId ?? null]),
    [user?.id, workspaceId],
  );

  const value = useMemo<MeltiplyAuthContextValue>(
    () => ({
      brandProfileId,
      cacheScope,
      impersonating,
      isLoaded,
      isSignedIn: user !== null,
      refreshSession,
      setBrandProfileId,
      setWorkspaceId,
      signOut: handleSignOut,
      user,
      workspaceId,
    }),
    [
      brandProfileId,
      cacheScope,
      handleSignOut,
      impersonating,
      isLoaded,
      refreshSession,
      setWorkspaceId,
      user,
      workspaceId,
    ],
  );

  return <MeltiplyAuthContext.Provider value={value}>{children}</MeltiplyAuthContext.Provider>;
}

export function useMeltiplyAuth(): MeltiplyAuthContextValue {
  const context = useContext(MeltiplyAuthContext);
  if (!context) {
    throw new Error("Meltiply authentication provider is unavailable.");
  }
  return context;
}

export function RequireAuth({ children }: { children: React.ReactNode }): React.ReactElement {
  const { isLoaded, isSignedIn } = useMeltiplyAuth();
  if (!isLoaded) {
    return <WorkspaceLoadingSkeleton />;
  }
  return isSignedIn ? <>{children}</> : <Navigate to="/sign-in" replace />;
}
