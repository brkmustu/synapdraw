import { appJotaiStore, atom } from "../app-jotai";
import { collabAPIAtom } from "../collab/Collab";
import { saveUsernameToLocalStorage } from "../data/localStorage";
import { syncMatrixTeamMember } from "../workspace/workspaceStore";

import {
  deriveCodeChallengeS256,
  generateCodeVerifier,
  generateMatrixDeviceId,
  generateStateToken,
  parseMatrixUserId,
} from "./matrixCrypto";
import {
  MatrixOAuthError,
  buildAuthorizationUrl,
  buildMatrixOAuthScope,
  discoverMatrixServer,
  exchangeAuthorizationCode,
  fetchMatrixIdentity,
  refreshAccessToken,
  registerDynamicClient,
  revokeMatrixToken,
} from "./matrixOAuthClient";

import type { ParticipantRole } from "../workspace/types";
import type {
  MatrixAuthMode,
  MatrixAuthSession,
  MatrixAuthState,
  MatrixDynamicClientRecord,
  MatrixOAuthConfig,
  MatrixPendingAuthTransaction,
  SynapDrawMatrixAccount,
} from "./types";

export const STORAGE_KEY_MATRIX_SESSION = "synapdraw_matrix_session_v1";
export const STORAGE_KEY_MATRIX_ACCOUNTS = "synapdraw_matrix_accounts_v1";
export const STORAGE_KEY_MATRIX_DCR_CLIENTS = "synapdraw_matrix_dcr_clients_v1";
export const SESSION_KEY_MATRIX_PENDING_TX = "synapdraw_matrix_pending_tx_v1";

const PENDING_TX_TTL_MS = 10 * 60 * 1000;
const REFRESH_THRESHOLD_MS = 2 * 60 * 1000;

const AVATAR_PALETTE = [
  "#6965db",
  "#0ca678",
  "#1c7ed6",
  "#e64980",
  "#f59f00",
  "#7950f2",
];

const INITIAL_STATE: MatrixAuthState = {
  status: "anonymous",
  session: null,
  account: null,
  error: null,
  isAuthModalOpen: false,
  authModalMode: "login",
  isProfileModalOpen: false,
  showOnboardingModal: false,
};

export const matrixAuthStateAtom = atom<MatrixAuthState>(INITIAL_STATE);

const attachedStorageWindows = new WeakSet<Window>();

function updateAuthState(
  updater:
    | Partial<MatrixAuthState>
    | ((prev: MatrixAuthState) => MatrixAuthState),
): MatrixAuthState {
  const prev = appJotaiStore.get(matrixAuthStateAtom);
  const next =
    typeof updater === "function" ? updater(prev) : { ...prev, ...updater };
  appJotaiStore.set(matrixAuthStateAtom, next);
  return next;
}

function readStorageJson<T>(
  storage: Storage | undefined,
  key: string,
): T | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeStorageJson<T>(
  storage: Storage | undefined,
  key: string,
  value: T,
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn(`[MatrixAuth] Failed to write storage key "${key}":`, err);
  }
}

function removeStorageKey(storage: Storage | undefined, key: string): void {
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(key);
  } catch {}
}

function pickAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function normalizeRedirectPath(rawPath?: string): string {
  const trimmed = (rawPath || "").trim();
  if (!trimmed) {
    return "/auth/matrix/callback";
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function isMatrixAuthRequired(): boolean {
  return import.meta.env.VITE_APP_REQUIRE_MATRIX_AUTH === "true";
}

export function getMatrixOAuthConfig(ownerWindow?: Window): MatrixOAuthConfig {
  const defaultHomeserver =
    (import.meta.env.VITE_APP_MATRIX_HOMESERVER || "").trim() || "matrix.org";
  const redirectPath = normalizeRedirectPath(
    import.meta.env.VITE_APP_MATRIX_REDIRECT_PATH,
  );
  const rawOrigin = ownerWindow?.location?.origin;
  const origin =
    rawOrigin && rawOrigin !== "null" ? rawOrigin : "http://localhost:3005";
  const staticClientId =
    (import.meta.env.VITE_APP_MATRIX_CLIENT_ID || "").trim() || undefined;
  const clientUri =
    (import.meta.env.VITE_APP_MATRIX_CLIENT_URI || "").trim() || undefined;

  return {
    defaultHomeserver,
    redirectPath,
    redirectUri: `${origin}${redirectPath}`,
    staticClientId,
    clientUri,
    requireAuth: isMatrixAuthRequired(),
  };
}

export function getRegisteredMatrixAccounts(
  ownerWindow?: Window,
): Record<string, SynapDrawMatrixAccount> {
  const accounts = readStorageJson<Record<string, SynapDrawMatrixAccount>>(
    ownerWindow?.localStorage,
    STORAGE_KEY_MATRIX_ACCOUNTS,
  );
  return accounts && typeof accounts === "object" ? accounts : {};
}

function saveRegisteredMatrixAccount(
  ownerWindow: Window | undefined,
  account: SynapDrawMatrixAccount,
): void {
  const all = getRegisteredMatrixAccounts(ownerWindow);
  all[account.matrixUserId] = account;
  writeStorageJson(ownerWindow?.localStorage, STORAGE_KEY_MATRIX_ACCOUNTS, all);
}

function getCachedDcrClient(
  ownerWindow: Window | undefined,
  issuer: string,
  redirectUri: string,
): MatrixDynamicClientRecord | null {
  const all = readStorageJson<Record<string, MatrixDynamicClientRecord>>(
    ownerWindow?.localStorage,
    STORAGE_KEY_MATRIX_DCR_CLIENTS,
  );
  if (!all || typeof all !== "object") {
    return null;
  }
  return all[`${issuer}::${redirectUri}`] ?? null;
}

function saveCachedDcrClient(
  ownerWindow: Window | undefined,
  record: MatrixDynamicClientRecord,
): void {
  const existing =
    readStorageJson<Record<string, MatrixDynamicClientRecord>>(
      ownerWindow?.localStorage,
      STORAGE_KEY_MATRIX_DCR_CLIENTS,
    ) || {};
  existing[`${record.issuer}::${record.redirectUri}`] = record;
  writeStorageJson(
    ownerWindow?.localStorage,
    STORAGE_KEY_MATRIX_DCR_CLIENTS,
    existing,
  );
}

function toSafeReturnUrl(
  rawUrl: string | undefined,
  ownerWindow: Window,
): string {
  if (!rawUrl) {
    return "/";
  }
  try {
    const parsed = new URL(rawUrl, ownerWindow.location.origin);
    if (parsed.origin !== ownerWindow.location.origin) {
      return "/";
    }
    const pathAndQuery = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    const config = getMatrixOAuthConfig(ownerWindow);
    if (parsed.pathname === config.redirectPath) {
      return "/";
    }
    return pathAndQuery || "/";
  } catch {
    return "/";
  }
}

export function syncMatrixUserWithWorkspace(
  session: MatrixAuthSession,
  account: SynapDrawMatrixAccount,
): void {
  const displayName =
    account.displayName || parseMatrixUserId(session.matrixUserId).localpart;

  saveUsernameToLocalStorage(displayName);

  const collabAPI = appJotaiStore.get(collabAPIAtom);
  if (collabAPI) {
    collabAPI.setUsername(displayName);
  }

  try {
    syncMatrixTeamMember({
      matrixUserId: session.matrixUserId,
      name: displayName,
      role: account.role,
      roleLabel: account.roleLabel,
      avatarColor: account.avatarColor,
      avatarUrl: account.avatarDataUrl,
    });
  } catch {
    // Workspace roster sync is best-effort if store is uninitialized
  }
}

export function openMatrixAuthModal(mode: MatrixAuthMode = "login"): void {
  updateAuthState({
    isAuthModalOpen: true,
    authModalMode: mode,
    error: null,
  });
}

export function closeMatrixAuthModal(): void {
  updateAuthState({
    isAuthModalOpen: false,
    error: null,
  });
}

export function openMatrixProfileModal(): void {
  updateAuthState({
    isProfileModalOpen: true,
  });
}

export function closeMatrixProfileModal(): void {
  updateAuthState({
    isProfileModalOpen: false,
    showOnboardingModal: false,
  });
}

export function clearMatrixAuthError(): void {
  updateAuthState({ error: null });
}

function attachCrossTabStorageSync(ownerWindow: Window): void {
  if (attachedStorageWindows.has(ownerWindow)) {
    return;
  }
  attachedStorageWindows.add(ownerWindow);

  ownerWindow.addEventListener("storage", (event: StorageEvent) => {
    if (
      event.key !== STORAGE_KEY_MATRIX_SESSION &&
      event.key !== STORAGE_KEY_MATRIX_ACCOUNTS &&
      event.key !== null
    ) {
      return;
    }

    const session = readStorageJson<MatrixAuthSession>(
      ownerWindow.localStorage,
      STORAGE_KEY_MATRIX_SESSION,
    );
    if (!session) {
      updateAuthState((prev) => ({
        ...prev,
        status: "anonymous",
        session: null,
        account: null,
        isProfileModalOpen: false,
        showOnboardingModal: false,
      }));
      return;
    }

    const accounts = getRegisteredMatrixAccounts(ownerWindow);
    const account = accounts[session.matrixUserId] || null;
    if (account) {
      syncMatrixUserWithWorkspace(session, account);
    }
    updateAuthState((prev) => ({
      ...prev,
      status: "authenticated",
      session,
      account,
      error: null,
    }));
  });
}

function resolveFriendlyError(err: unknown): string {
  if (err instanceof MatrixOAuthError) {
    return err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return "Matrix authentication failed.";
}

export async function initializeMatrixAuth(
  ownerWindow: Window,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  attachCrossTabStorageSync(ownerWindow);

  const config = getMatrixOAuthConfig(ownerWindow);
  const searchParams = new URLSearchParams(ownerWindow.location.search);
  const hasCode = searchParams.has("code");
  const hasOAuthError = searchParams.has("error");
  const stateParam = searchParams.get("state");
  const pendingTx = readStorageJson<MatrixPendingAuthTransaction>(
    ownerWindow.sessionStorage,
    SESSION_KEY_MATRIX_PENDING_TX,
  );

  const isCallbackRequest =
    ownerWindow.location.pathname === config.redirectPath ||
    ((hasCode || hasOAuthError) && Boolean(stateParam) && Boolean(pendingTx));

  if (isCallbackRequest && (hasCode || hasOAuthError)) {
    const cleanReturnUrl = toSafeReturnUrl(pendingTx?.returnToUrl, ownerWindow);

    // Always consume pending transaction immediately (one-time use)
    removeStorageKey(ownerWindow.sessionStorage, SESSION_KEY_MATRIX_PENDING_TX);
    try {
      ownerWindow.history.replaceState({}, "", cleanReturnUrl);
    } catch {}

    if (hasOAuthError) {
      const errCode = searchParams.get("error") || "access_denied";
      const errDesc = searchParams.get("error_description");
      const message = errDesc
        ? `Matrix authorization rejected (${errCode}): ${errDesc}`
        : `Matrix authorization rejected: ${errCode}`;
      updateAuthState({
        status: "error",
        error: message,
        isAuthModalOpen: true,
      });
      return;
    }

    if (!pendingTx) {
      updateAuthState({
        status: "error",
        error:
          "Matrix OAuth callback state expired or missing. Please start sign-in again.",
        isAuthModalOpen: true,
      });
      return;
    }

    if (!stateParam || stateParam !== pendingTx.state) {
      updateAuthState({
        status: "error",
        error: "Matrix OAuth CSRF state validation failed. Sign-in aborted.",
        isAuthModalOpen: true,
      });
      return;
    }

    if (Date.now() - pendingTx.createdAt > PENDING_TX_TTL_MS) {
      updateAuthState({
        status: "error",
        error: "Matrix OAuth sign-in transaction expired. Please try again.",
        isAuthModalOpen: true,
      });
      return;
    }

    const code = searchParams.get("code");
    if (!code) {
      updateAuthState({
        status: "error",
        error: "Authorization callback did not include an authorization code.",
        isAuthModalOpen: true,
      });
      return;
    }

    updateAuthState({
      status: "authenticating",
      error: null,
    });

    try {
      const tokenSet = await exchangeAuthorizationCode({
        tokenEndpoint: pendingTx.tokenEndpoint,
        code,
        redirectUri: pendingTx.redirectUri,
        clientId: pendingTx.clientId,
        codeVerifier: pendingTx.codeVerifier,
        fetchImpl,
      });

      const identity = await fetchMatrixIdentity(
        pendingTx.homeserverUrl,
        tokenSet.accessToken,
        pendingTx.deviceId,
        fetchImpl,
      );

      const now = Date.now();
      const existingAccounts = getRegisteredMatrixAccounts(ownerWindow);
      const existingAccount = existingAccounts[identity.userId];
      const { localpart } = parseMatrixUserId(identity.userId);
      const isNewRegistration = !existingAccount;

      const account: SynapDrawMatrixAccount = existingAccount
        ? {
            ...existingAccount,
            serverName: pendingTx.serverName,
            homeserverUrl: pendingTx.homeserverUrl,
            displayName:
              existingAccount.displayName || identity.displayName || localpart,
            avatarMxcUrl: identity.avatarMxcUrl ?? existingAccount.avatarMxcUrl,
            avatarDataUrl:
              identity.avatarDataUrl ?? existingAccount.avatarDataUrl,
            lastLoginAt: now,
          }
        : {
            matrixUserId: identity.userId,
            serverName: pendingTx.serverName,
            homeserverUrl: pendingTx.homeserverUrl,
            displayName: identity.displayName || localpart,
            avatarMxcUrl: identity.avatarMxcUrl,
            avatarDataUrl: identity.avatarDataUrl,
            role: "developer",
            roleLabel: "Full-Stack Developer",
            avatarColor: pickAvatarColor(identity.userId),
            registeredAt: now,
            lastLoginAt: now,
            onboarded: false,
          };

      saveRegisteredMatrixAccount(ownerWindow, account);

      const session: MatrixAuthSession = {
        matrixUserId: identity.userId,
        serverName: pendingTx.serverName,
        homeserverUrl: pendingTx.homeserverUrl,
        issuer: pendingTx.issuer,
        clientId: pendingTx.clientId,
        deviceId: identity.deviceId,
        accessToken: tokenSet.accessToken,
        refreshToken: tokenSet.refreshToken,
        expiresAt: tokenSet.expiresAt,
        scope: tokenSet.scope || pendingTx.scope,
        tokenEndpoint: pendingTx.tokenEndpoint,
        revocationEndpoint: pendingTx.revocationEndpoint,
        accountManagementUri: pendingTx.accountManagementUri,
        loggedInAt: now,
        isNewRegistration,
      };

      writeStorageJson(
        ownerWindow.localStorage,
        STORAGE_KEY_MATRIX_SESSION,
        session,
      );
      syncMatrixUserWithWorkspace(session, account);

      const needsOnboarding = isNewRegistration || !account.onboarded;
      updateAuthState({
        status: "authenticated",
        session,
        account,
        error: null,
        isAuthModalOpen: false,
        showOnboardingModal: needsOnboarding,
        isProfileModalOpen: needsOnboarding,
      });
    } catch (err) {
      updateAuthState({
        status: "error",
        error: resolveFriendlyError(err),
        isAuthModalOpen: true,
      });
    }
    return;
  }

  // Restore existing session on normal app load
  const storedSession = readStorageJson<MatrixAuthSession>(
    ownerWindow.localStorage,
    STORAGE_KEY_MATRIX_SESSION,
  );
  if (!storedSession) {
    return;
  }

  const accounts = getRegisteredMatrixAccounts(ownerWindow);
  const { localpart } = parseMatrixUserId(storedSession.matrixUserId);
  const account: SynapDrawMatrixAccount = accounts[
    storedSession.matrixUserId
  ] || {
    matrixUserId: storedSession.matrixUserId,
    serverName: storedSession.serverName,
    homeserverUrl: storedSession.homeserverUrl,
    displayName: localpart,
    role: "developer",
    roleLabel: "Full-Stack Developer",
    avatarColor: pickAvatarColor(storedSession.matrixUserId),
    registeredAt: storedSession.loggedInAt,
    lastLoginAt: storedSession.loggedInAt,
    onboarded: true,
  };

  if (
    storedSession.expiresAt &&
    storedSession.expiresAt - Date.now() < REFRESH_THRESHOLD_MS
  ) {
    if (storedSession.refreshToken) {
      updateAuthState({
        status: "authenticated",
        session: storedSession,
        account,
        error: null,
      });
      const refreshed = await refreshMatrixSession(ownerWindow, fetchImpl);
      if (refreshed) {
        syncMatrixUserWithWorkspace(refreshed, account);
      }
      return;
    }

    if (storedSession.expiresAt <= Date.now()) {
      removeStorageKey(ownerWindow.localStorage, STORAGE_KEY_MATRIX_SESSION);
      updateAuthState({
        status: "anonymous",
        session: null,
        account: null,
        error: null,
      });
      return;
    }
  }

  syncMatrixUserWithWorkspace(storedSession, account);
  updateAuthState({
    status: "authenticated",
    session: storedSession,
    account,
    error: null,
  });
}

export async function startMatrixOAuthFlow(params: {
  homeserver?: string;
  mode: MatrixAuthMode;
  clientIdOverride?: string;
  ownerWindow: Window;
  fetchImpl?: typeof fetch;
  navigate?: (url: string) => void;
}): Promise<void> {
  const { ownerWindow, mode } = params;
  const fetchImpl = params.fetchImpl ?? ownerWindow.fetch.bind(ownerWindow);
  const config = getMatrixOAuthConfig(ownerWindow);
  const targetHomeserver =
    (params.homeserver || "").trim() || config.defaultHomeserver;

  updateAuthState({
    status: "authenticating",
    error: null,
    authModalMode: mode,
  });

  try {
    const discovered = await discoverMatrixServer(targetHomeserver, fetchImpl);
    const explicitClientId =
      params.clientIdOverride?.trim() || config.staticClientId;

    let clientId = explicitClientId;
    if (!clientId) {
      const cached = getCachedDcrClient(
        ownerWindow,
        discovered.metadata.issuer,
        config.redirectUri,
      );
      if (cached?.clientId) {
        clientId = cached.clientId;
      } else if (discovered.metadata.registration_endpoint) {
        const reg = await registerDynamicClient({
          registrationEndpoint: discovered.metadata.registration_endpoint,
          redirectUri: config.redirectUri,
          clientName: "SynapDraw",
          clientUri: config.clientUri,
          fetchImpl,
        });
        clientId = reg.clientId;
        saveCachedDcrClient(ownerWindow, {
          clientId,
          issuer: discovered.metadata.issuer,
          redirectUri: config.redirectUri,
          registeredAt: Date.now(),
        });
      } else {
        throw new MatrixOAuthError(
          "NO_CLIENT_ID",
          `Homeserver (${discovered.serverName}) does not expose Dynamic Client Registration. Configure VITE_APP_MATRIX_CLIENT_ID or enter a static Client ID in Advanced OAuth settings.`,
        );
      }
    }

    const codeVerifier = generateCodeVerifier(ownerWindow);
    const codeChallenge = await deriveCodeChallengeS256(
      codeVerifier,
      ownerWindow,
    );
    const state = generateStateToken(ownerWindow);
    const deviceId = generateMatrixDeviceId(ownerWindow);
    const scope = buildMatrixOAuthScope(
      discovered.protocolVersion,
      deviceId,
      discovered.metadata.scopes_supported,
    );

    const pendingTx: MatrixPendingAuthTransaction = {
      state,
      codeVerifier,
      redirectUri: config.redirectUri,
      clientId,
      serverName: discovered.serverName,
      homeserverUrl: discovered.homeserverUrl,
      issuer: discovered.metadata.issuer,
      tokenEndpoint: discovered.metadata.token_endpoint,
      revocationEndpoint: discovered.metadata.revocation_endpoint,
      accountManagementUri: discovered.metadata.account_management_uri,
      deviceId,
      scope,
      mode,
      createdAt: Date.now(),
      returnToUrl: toSafeReturnUrl(ownerWindow.location.href, ownerWindow),
    };

    writeStorageJson(
      ownerWindow.sessionStorage,
      SESSION_KEY_MATRIX_PENDING_TX,
      pendingTx,
    );

    const authUrl = buildAuthorizationUrl({
      metadata: discovered.metadata,
      clientId,
      redirectUri: config.redirectUri,
      scope,
      state,
      codeChallenge,
      mode,
      loginHint: discovered.loginHint,
    });

    if (params.navigate) {
      params.navigate(authUrl);
    } else {
      ownerWindow.location.assign(authUrl);
    }
  } catch (err) {
    updateAuthState({
      status: "error",
      error: resolveFriendlyError(err),
    });
    throw err;
  }
}

export function completeAccountOnboarding(
  patch: {
    displayName: string;
    role: ParticipantRole;
    roleLabel: string;
    avatarColor: string;
  },
  ownerWindow?: Window,
): SynapDrawMatrixAccount | null {
  const current = appJotaiStore.get(matrixAuthStateAtom);
  if (!current.session || !current.account) {
    return null;
  }

  const updatedAccount: SynapDrawMatrixAccount = {
    ...current.account,
    displayName: patch.displayName.trim() || current.account.displayName,
    role: patch.role,
    roleLabel: patch.roleLabel.trim() || current.account.roleLabel,
    avatarColor: patch.avatarColor || current.account.avatarColor,
    onboarded: true,
    lastLoginAt: Date.now(),
  };

  if (ownerWindow) {
    saveRegisteredMatrixAccount(ownerWindow, updatedAccount);
  }
  syncMatrixUserWithWorkspace(current.session, updatedAccount);

  updateAuthState({
    account: updatedAccount,
    isProfileModalOpen: false,
    showOnboardingModal: false,
  });

  return updatedAccount;
}

export async function refreshMatrixSession(
  ownerWindow?: Window,
  fetchImpl?: typeof fetch,
): Promise<MatrixAuthSession | null> {
  const current = appJotaiStore.get(matrixAuthStateAtom);
  const session = current.session;
  if (!session || !session.refreshToken) {
    return null;
  }

  const activeFetch =
    fetchImpl ?? (ownerWindow ? ownerWindow.fetch.bind(ownerWindow) : fetch);

  try {
    const tokenSet = await refreshAccessToken({
      tokenEndpoint: session.tokenEndpoint,
      refreshToken: session.refreshToken,
      clientId: session.clientId,
      fetchImpl: activeFetch,
    });

    const nextSession: MatrixAuthSession = {
      ...session,
      accessToken: tokenSet.accessToken,
      refreshToken: tokenSet.refreshToken ?? session.refreshToken,
      expiresAt: tokenSet.expiresAt ?? session.expiresAt,
      scope: tokenSet.scope ?? session.scope,
    };

    if (ownerWindow) {
      writeStorageJson(
        ownerWindow.localStorage,
        STORAGE_KEY_MATRIX_SESSION,
        nextSession,
      );
    }

    updateAuthState({
      status: "authenticated",
      session: nextSession,
      error: null,
    });

    return nextSession;
  } catch (err) {
    if (ownerWindow) {
      removeStorageKey(ownerWindow.localStorage, STORAGE_KEY_MATRIX_SESSION);
    }
    updateAuthState({
      status: "anonymous",
      session: null,
      account: null,
      error: resolveFriendlyError(err),
    });
    return null;
  }
}

export async function logoutMatrixSession(
  ownerWindow?: Window,
  fetchImpl?: typeof fetch,
): Promise<void> {
  const current = appJotaiStore.get(matrixAuthStateAtom);
  const session = current.session;

  if (session?.revocationEndpoint) {
    const activeFetch =
      fetchImpl ?? (ownerWindow ? ownerWindow.fetch.bind(ownerWindow) : fetch);
    await Promise.all([
      revokeMatrixToken({
        revocationEndpoint: session.revocationEndpoint,
        token: session.refreshToken,
        tokenTypeHint: "refresh_token",
        clientId: session.clientId,
        fetchImpl: activeFetch,
      }),
      revokeMatrixToken({
        revocationEndpoint: session.revocationEndpoint,
        token: session.accessToken,
        tokenTypeHint: "access_token",
        clientId: session.clientId,
        fetchImpl: activeFetch,
      }),
    ]);
  }

  if (ownerWindow) {
    removeStorageKey(ownerWindow.localStorage, STORAGE_KEY_MATRIX_SESSION);
    removeStorageKey(ownerWindow.sessionStorage, SESSION_KEY_MATRIX_PENDING_TX);
  }

  updateAuthState({
    status: "anonymous",
    session: null,
    account: null,
    error: null,
    isProfileModalOpen: false,
    showOnboardingModal: false,
  });
}

export function resetMatrixAuthStoreForTests(): void {
  appJotaiStore.set(matrixAuthStateAtom, INITIAL_STATE);
}
