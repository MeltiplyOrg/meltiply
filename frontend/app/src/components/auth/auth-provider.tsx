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
import { authSessionQueryKey, authSessionQueryOptions } from "@/lib/auth-session";
import { authSessionRefreshedEvent } from "@/lib/runtime-events";
import { WorkspaceLoadingSkeleton } from "@/components/layout/workspace-loading-skeleton";

export interface MeltiplyAuthContextValue {
  brandProfileId: string | null;
  cacheScope: string;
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

export function AppAuthProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [workspaceId, setWorkspaceIdState] = useState<string | null>(null);
  const [brandProfileId, setBrandProfileId] = useState<string | null>(null);
  const [isLoaded, setIsLoaded] = useState<boolean>(false);
  const userIdRef = useRef<string | null>(null);
  const latestSessionRead = useRef(0);
  const queryClient = useContext(QueryClientContext);
  const cacheScopeRef = useRef<{ userId: string | null; workspaceId: string | null } | null>(null);

  const clearSession = useCallback(() => {
    userIdRef.current = null;
    setUser(null);
    setWorkspaceIdState(null);
    setBrandProfileId(null);
  }, []);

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
        const nextUser = result?.user ?? null;
        if ((nextUser?.id ?? null) !== userIdRef.current) {
          userIdRef.current = nextUser?.id ?? null;
          setWorkspaceIdState(null);
          setBrandProfileId(null);
        }
        setUser(nextUser);
      } catch {
        if (read === latestSessionRead.current) clearSession();
      } finally {
        if (read === latestSessionRead.current) setIsLoaded(true);
      }
    },
    [clearSession, queryClient],
  );

  const refreshSession = useCallback(() => resolveSession(true), [resolveSession]);

  const handleSignOut = useCallback(async () => {
    try {
      await authClient.signOut();
    } finally {
      latestSessionRead.current += 1;
      clearSession();
      queryClient?.setQueryData(authSessionQueryKey, null);
      setIsLoaded(true);
    }
  }, [clearSession, queryClient]);

  const setWorkspaceId = useCallback((nextWorkspaceId: string | null) => {
    setWorkspaceIdState(nextWorkspaceId);
    setBrandProfileId(null);
  }, []);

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

  useEffect(() => {
    const current = { userId: user?.id ?? null, workspaceId };
    const previous = cacheScopeRef.current;
    cacheScopeRef.current = current;
    if (!queryClient || previous === null) return;
    const changed =
      previous.userId !== current.userId || previous.workspaceId !== current.workspaceId;
    const hadPrivateScope = previous.userId !== null || current.userId === null;
    if (!changed || !hadPrivateScope) return;
    void queryClient.cancelQueries();
    queryClient.clear();
  }, [queryClient, user?.id, workspaceId]);

  const cacheScope = useMemo(
    () => JSON.stringify([user?.id ?? null, workspaceId ?? null]),
    [user?.id, workspaceId],
  );

  const value = useMemo<MeltiplyAuthContextValue>(
    () => ({
      brandProfileId,
      cacheScope,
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
