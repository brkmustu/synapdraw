import { webcrypto } from "node:crypto";

import { vi } from "vitest";

import { appJotaiStore } from "../app-jotai";
import {
  SESSION_KEY_MATRIX_PENDING_TX,
  STORAGE_KEY_MATRIX_ACCOUNTS,
  STORAGE_KEY_MATRIX_DCR_CLIENTS,
  STORAGE_KEY_MATRIX_SESSION,
  completeAccountOnboarding,
  getRegisteredMatrixAccounts,
  initializeMatrixAuth,
  logoutMatrixSession,
  matrixAuthStateAtom,
  refreshMatrixSession,
  resetMatrixAuthStoreForTests,
  startMatrixOAuthFlow,
} from "../auth/matrixAuthStore";
import {
  deriveCodeChallengeS256,
  generateCodeVerifier,
  generateMatrixDeviceId,
  generateStateToken,
  parseMatrixUserId,
} from "../auth/matrixCrypto";
import {
  MatrixOAuthError,
  buildAuthorizationUrl,
  buildMatrixOAuthScope,
  discoverMatrixServer,
  exchangeAuthorizationCode,
  fetchMatrixAvatarDataUrl,
  fetchMatrixIdentity,
  normalizeHomeserverInput,
  refreshAccessToken,
  registerDynamicClient,
  revokeMatrixToken,
} from "../auth/matrixOAuthClient";
import { importUsernameFromLocalStorage } from "../data/localStorage";
import {
  getProjectTeam,
  invalidateStorageCache,
} from "../workspace/workspaceStore";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function createMockOwnerWindow(initialUrl = "https://synapdraw.example.com/") {
  const parsed = new URL(initialUrl);
  const sessionStorage = createMemoryStorage();
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  let currentHref = parsed.toString();

  const locationObj = {
    get href() {
      return currentHref;
    },
    get origin() {
      return new URL(currentHref).origin;
    },
    get pathname() {
      return new URL(currentHref).pathname;
    },
    get search() {
      return new URL(currentHref).search;
    },
    get hash() {
      return new URL(currentHref).hash;
    },
    assign: vi.fn((next: string) => {
      currentHref = new URL(next, currentHref).toString();
    }),
  };

  const historyObj = {
    replaceState: vi.fn(
      (_data: unknown, _title: string, url?: string | URL | null) => {
        if (url) {
          currentHref = new URL(String(url), currentHref).toString();
        }
      },
    ),
  };

  const mockWindow = {
    crypto: webcrypto,
    localStorage: window.localStorage,
    sessionStorage,
    location: locationObj,
    history: historyObj,
    fetch: vi.fn(),
    addEventListener: vi.fn(
      (type: string, cb: EventListenerOrEventListenerObject) => {
        if (!listeners.has(type)) {
          listeners.set(type, new Set());
        }
        listeners.get(type)!.add(cb);
      },
    ),
    removeEventListener: vi.fn(
      (type: string, cb: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(cb);
      },
    ),
  };

  return mockWindow as unknown as Window & {
    location: { assign: ReturnType<typeof vi.fn>; href: string };
    history: { replaceState: ReturnType<typeof vi.fn> };
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("matrixCrypto", () => {
  it("generates RFC 7636 compliant code_verifier and derives exact S256 challenge vector", async () => {
    const ownerWin = { crypto: webcrypto } as unknown as Window;
    const verifier = generateCodeVerifier(ownerWin);
    expect(verifier.length).toBe(64);
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);

    // Official RFC 7636 Appendix B test vector
    const rfcChallenge = await deriveCodeChallengeS256(
      "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      ownerWin,
    );
    expect(rfcChallenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("generates random CSRF state tokens, device IDs, and parses MXIDs", () => {
    const ownerWin = { crypto: webcrypto } as unknown as Window;
    const s1 = generateStateToken(ownerWin);
    const s2 = generateStateToken(ownerWin);
    expect(s1).not.toBe(s2);
    expect(s1.length).toBeGreaterThan(30);

    const deviceId = generateMatrixDeviceId(ownerWin);
    expect(deviceId).toMatch(/^SYNAPDRAW_[A-Z0-9]{12}$/);

    expect(parseMatrixUserId("@alice:matrix.org")).toEqual({
      localpart: "alice",
      domain: "matrix.org",
    });
    expect(parseMatrixUserId("bob")).toEqual({
      localpart: "bob",
      domain: "matrix.org",
    });
  });
});

describe("matrixOAuthClient", () => {
  it("normalizes homeserver domains, MXIDs, and rejects unsafe schemes", () => {
    expect(normalizeHomeserverInput("")).toEqual({
      serverName: "matrix.org",
      candidateBaseUrl: "https://matrix.org",
      isExplicitUrl: false,
    });

    expect(normalizeHomeserverInput("@burak:matrix.org")).toEqual({
      serverName: "matrix.org",
      candidateBaseUrl: "https://matrix.org",
      isExplicitUrl: false,
      loginHint: "@burak:matrix.org",
    });

    expect(
      normalizeHomeserverInput("https://matrix-client.matrix.org/"),
    ).toEqual({
      serverName: "matrix-client.matrix.org",
      candidateBaseUrl: "https://matrix-client.matrix.org",
      isExplicitUrl: true,
    });

    expect(normalizeHomeserverInput("http://localhost:8008")).toEqual({
      serverName: "localhost:8008",
      candidateBaseUrl: "http://localhost:8008",
      isExplicitUrl: true,
    });

    expect(() => normalizeHomeserverInput("http://evil.example.com")).toThrow(
      MatrixOAuthError,
    );
    expect(() =>
      normalizeHomeserverInput(["javascript", "alert(1)"].join(":")),
    ).toThrow(MatrixOAuthError);
  });

  it("discovers Matrix v1.15 auth_metadata via .well-known", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://matrix.org/.well-known/matrix/client") {
        return jsonResponse({
          "m.homeserver": { base_url: "https://matrix-client.matrix.org" },
        });
      }
      if (
        url ===
        "https://matrix-client.matrix.org/_matrix/client/v1/auth_metadata"
      ) {
        return jsonResponse({
          issuer: "https://account.matrix.org/",
          authorization_endpoint: "https://account.matrix.org/oauth2/auth",
          token_endpoint: "https://account.matrix.org/oauth2/token",
          registration_endpoint:
            "https://account.matrix.org/oauth2/registration",
          revocation_endpoint: "https://account.matrix.org/oauth2/revoke",
          account_management_uri: "https://account.matrix.org/account",
          code_challenge_methods_supported: ["S256"],
          response_types_supported: ["code"],
          prompt_values_supported: ["login", "create"],
        });
      }
      return jsonResponse({ error: "not found" }, 404);
    });

    const result = await discoverMatrixServer(
      "@alice:matrix.org",
      fetchMock as unknown as typeof fetch,
    );
    expect(result.homeserverUrl).toBe("https://matrix-client.matrix.org");
    expect(result.protocolVersion).toBe("v1");
    expect(result.loginHint).toBe("@alice:matrix.org");
    expect(result.metadata.issuer).toBe("https://account.matrix.org");
    expect(result.metadata.prompt_values_supported).toContain("create");
  });

  it("falls back to MSC2965 unstable auth_metadata and OIDC discovery", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://custom.hs/.well-known/matrix/client") {
        return jsonResponse({}, 404);
      }
      if (url === "https://custom.hs/_matrix/client/v1/auth_metadata") {
        return jsonResponse({ errcode: "M_UNRECOGNIZED" }, 404);
      }
      if (
        url ===
        "https://custom.hs/_matrix/client/unstable/org.matrix.msc2965/auth_metadata"
      ) {
        return jsonResponse({
          issuer: "https://auth.custom.hs",
        });
      }
      if (url === "https://auth.custom.hs/.well-known/openid-configuration") {
        return jsonResponse({
          issuer: "https://auth.custom.hs",
          authorization_endpoint: "https://auth.custom.hs/authorize",
          token_endpoint: "https://auth.custom.hs/token",
          code_challenge_methods_supported: ["S256"],
          response_types_supported: ["code"],
        });
      }
      return jsonResponse({}, 404);
    });

    const result = await discoverMatrixServer(
      "custom.hs",
      fetchMock as unknown as typeof fetch,
    );
    expect(result.protocolVersion).toBe("msc2965");
    expect(result.metadata.authorization_endpoint).toBe(
      "https://auth.custom.hs/authorize",
    );
  });

  it("builds Matrix v1 and MSC2967 scopes and dynamic registration payloads", async () => {
    expect(buildMatrixOAuthScope("v1", "SYNAPDRAW_ABC")).toBe(
      "urn:matrix:client:api:* urn:matrix:client:device:SYNAPDRAW_ABC",
    );
    expect(buildMatrixOAuthScope("msc2965", "SYNAPDRAW_ABC")).toBe(
      "openid urn:matrix:org.matrix.msc2967.client:api:* urn:matrix:org.matrix.msc2967.client:device:SYNAPDRAW_ABC",
    );

    const calls: any[] = [];
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        calls.push(JSON.parse(String(init?.body)));
        return jsonResponse({ client_id: "01JMATRIXCLIENTID" }, 201);
      },
    );

    const webRes = await registerDynamicClient({
      registrationEndpoint: "https://account.matrix.org/oauth2/registration",
      redirectUri: "https://synapdraw.app/auth/matrix/callback",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(webRes.clientId).toBe("01JMATRIXCLIENTID");
    expect(calls[0].application_type).toBe("web");
    expect(calls[0].client_uri).toBe("https://synapdraw.app");

    await registerDynamicClient({
      registrationEndpoint: "https://account.matrix.org/oauth2/registration",
      redirectUri: "http://localhost:3005/auth/matrix/callback",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(calls[1].application_type).toBe("native");
    expect(calls[1].token_endpoint_auth_method).toBe("none");
  });

  it("builds authorization URLs with prompt=create only when supported", () => {
    const authUrlRegisterSupported = new URL(
      buildAuthorizationUrl({
        metadata: {
          issuer: "https://account.matrix.org",
          authorization_endpoint: "https://account.matrix.org/oauth2/auth",
          token_endpoint: "https://account.matrix.org/oauth2/token",
          prompt_values_supported: ["login", "create"],
        },
        clientId: "cid_123",
        redirectUri: "https://synapdraw.app/auth/matrix/callback",
        scope: "urn:matrix:client:api:* urn:matrix:client:device:DEV1",
        state: "st_abc",
        codeChallenge: "chal_xyz",
        mode: "register",
        loginHint: "@alice:matrix.org",
      }),
    );
    expect(authUrlRegisterSupported.searchParams.get("prompt")).toBe("create");
    expect(
      authUrlRegisterSupported.searchParams.get("code_challenge_method"),
    ).toBe("S256");
    expect(authUrlRegisterSupported.searchParams.get("login_hint")).toBe(
      "@alice:matrix.org",
    );

    const authUrlLogin = new URL(
      buildAuthorizationUrl({
        metadata: {
          issuer: "https://account.matrix.org",
          authorization_endpoint: "https://account.matrix.org/oauth2/auth",
          token_endpoint: "https://account.matrix.org/oauth2/token",
          prompt_values_supported: ["login", "create"],
        },
        clientId: "cid_123",
        redirectUri: "https://synapdraw.app/auth/matrix/callback",
        scope: "urn:matrix:client:api:* urn:matrix:client:device:DEV1",
        state: "st_abc",
        codeChallenge: "chal_xyz",
        mode: "login",
      }),
    );
    expect(authUrlLogin.searchParams.has("prompt")).toBe(false);
  });

  it("exchanges, refreshes, and revokes tokens properly", async () => {
    const fetchMock = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const target = String(url);
        const bodyStr = String(init?.body || "");
        if (
          target.endsWith("/token") &&
          bodyStr.includes("grant_type=authorization_code")
        ) {
          return jsonResponse({
            access_token: "mat_access_1",
            refresh_token: "mat_refresh_1",
            expires_in: 300,
            token_type: "Bearer",
          });
        }
        if (
          target.endsWith("/token") &&
          bodyStr.includes("grant_type=refresh_token")
        ) {
          return jsonResponse({
            access_token: "mat_access_2",
            expires_in: 300,
            token_type: "Bearer",
          });
        }
        if (target.endsWith("/revoke")) {
          return new Response(null, { status: 200 });
        }
        return jsonResponse({}, 400);
      },
    );

    const tokens = await exchangeAuthorizationCode({
      tokenEndpoint: "https://account.matrix.org/oauth2/token",
      code: "auth_code_1",
      redirectUri: "https://synapdraw.app/auth/matrix/callback",
      clientId: "cid_1",
      codeVerifier: "verifier_1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(tokens.accessToken).toBe("mat_access_1");
    expect(tokens.refreshToken).toBe("mat_refresh_1");
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());

    const refreshed = await refreshAccessToken({
      tokenEndpoint: "https://account.matrix.org/oauth2/token",
      refreshToken: "mat_refresh_1",
      clientId: "cid_1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(refreshed.accessToken).toBe("mat_access_2");
    expect(refreshed.refreshToken).toBe("mat_refresh_1");

    await expect(
      revokeMatrixToken({
        revocationEndpoint: "https://account.matrix.org/oauth2/revoke",
        token: "mat_refresh_1",
        tokenTypeHint: "refresh_token",
        clientId: "cid_1",
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).resolves.toBeUndefined();
  });

  it("loads authenticated media avatars as raster data URIs and rejects SVG XSS payloads", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const fetchMock = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const target = String(url);
        const authHeader = (init?.headers as Record<string, string>)
          ?.Authorization;
        expect(authHeader).toBe("Bearer token_xyz");

        if (
          target.includes(
            "/_matrix/client/v1/media/thumbnail/matrix.org/goodpng",
          )
        ) {
          return new Response(pngBytes, {
            status: 200,
            headers: { "Content-Type": "image/png" },
          });
        }
        if (
          target.includes(
            "/_matrix/client/v1/media/thumbnail/matrix.org/evilsvg",
          )
        ) {
          return new Response("<svg onload=alert(1)/>", {
            status: 200,
            headers: { "Content-Type": "image/svg+xml" },
          });
        }
        if (target.includes("/_matrix/client/v3/account/whoami")) {
          return jsonResponse({
            user_id: "@burak:matrix.org",
            device_id: "DEV_REAL",
          });
        }
        if (
          target.includes("/_matrix/client/v3/profile/%40burak%3Amatrix.org")
        ) {
          return jsonResponse({
            displayname: "Burak",
            avatar_url: "mxc://matrix.org/goodpng",
          });
        }
        return jsonResponse({}, 404);
      },
    );

    const profile = await fetchMatrixIdentity(
      "https://matrix-client.matrix.org",
      "token_xyz",
      "DEV_FALLBACK",
      fetchMock as unknown as typeof fetch,
    );
    expect(profile.userId).toBe("@burak:matrix.org");
    expect(profile.deviceId).toBe("DEV_REAL");
    expect(profile.displayName).toBe("Burak");
    expect(profile.avatarDataUrl).toMatch(/^data:image\/png;base64,/);

    const blockedSvg = await fetchMatrixAvatarDataUrl(
      "https://matrix-client.matrix.org",
      "mxc://matrix.org/evilsvg",
      "token_xyz",
      fetchMock as unknown as typeof fetch,
    );
    expect(blockedSvg).toBeUndefined();
  });
});

describe("matrixAuthStore end-to-end flows", () => {
  beforeEach(() => {
    window.localStorage.clear();
    invalidateStorageCache();
    resetMatrixAuthStoreForTests();
  });

  it("runs register flow, completes callback onboarding, syncs Collab + TeamMember, and avoids duplicate roster entries", async () => {
    const ownerWin = createMockOwnerWindow("https://synapdraw.example.com/");
    let capturedAuthUrl = "";

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://matrix.org/.well-known/matrix/client") {
        return jsonResponse({
          "m.homeserver": { base_url: "https://matrix-client.matrix.org" },
        });
      }
      if (
        url ===
        "https://matrix-client.matrix.org/_matrix/client/v1/auth_metadata"
      ) {
        return jsonResponse({
          issuer: "https://account.matrix.org",
          authorization_endpoint: "https://account.matrix.org/oauth2/auth",
          token_endpoint: "https://account.matrix.org/oauth2/token",
          registration_endpoint:
            "https://account.matrix.org/oauth2/registration",
          revocation_endpoint: "https://account.matrix.org/oauth2/revoke",
          account_management_uri: "https://account.matrix.org/account",
          code_challenge_methods_supported: ["S256"],
          response_types_supported: ["code"],
          prompt_values_supported: ["login", "create"],
        });
      }
      if (url === "https://account.matrix.org/oauth2/registration") {
        return jsonResponse({ client_id: "DCR_SYNAPDRAW_01" }, 201);
      }
      if (url === "https://account.matrix.org/oauth2/token") {
        return jsonResponse({
          access_token: "access_abc",
          refresh_token: "refresh_abc",
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      if (
        url ===
        "https://matrix-client.matrix.org/_matrix/client/v3/account/whoami"
      ) {
        return jsonResponse({
          user_id: "@mustu:matrix.org",
          device_id: "SYNAPDRAW_DEV1",
        });
      }
      if (
        url ===
        "https://matrix-client.matrix.org/_matrix/client/v3/profile/%40mustu%3Amatrix.org"
      ) {
        return jsonResponse({
          displayname: "M. Burak",
        });
      }
      if (url === "https://account.matrix.org/oauth2/revoke") {
        return new Response(null, { status: 200 });
      }
      return jsonResponse({}, 404);
    });

    await startMatrixOAuthFlow({
      homeserver: "matrix.org",
      mode: "register",
      ownerWindow: ownerWin,
      fetchImpl: fetchMock as unknown as typeof fetch,
      navigate: (url) => {
        capturedAuthUrl = url;
      },
    });

    const authParsed = new URL(capturedAuthUrl);
    expect(authParsed.searchParams.get("prompt")).toBe("create");
    expect(authParsed.searchParams.get("client_id")).toBe("DCR_SYNAPDRAW_01");
    const stateParam = authParsed.searchParams.get("state")!;
    expect(
      ownerWin.localStorage.getItem(STORAGE_KEY_MATRIX_DCR_CLIENTS),
    ).toContain("DCR_SYNAPDRAW_01");
    expect(
      ownerWin.sessionStorage.getItem(SESSION_KEY_MATRIX_PENDING_TX),
    ).toBeTruthy();

    // Simulate browser redirect back to /auth/matrix/callback
    const callbackWin = createMockOwnerWindow(
      `https://synapdraw.example.com/auth/matrix/callback?code=code_999&state=${encodeURIComponent(
        stateParam,
      )}`,
    );
    callbackWin.sessionStorage.setItem(
      SESSION_KEY_MATRIX_PENDING_TX,
      ownerWin.sessionStorage.getItem(SESSION_KEY_MATRIX_PENDING_TX)!,
    );

    await initializeMatrixAuth(
      callbackWin,
      fetchMock as unknown as typeof fetch,
    );

    const stateAfterCallback = appJotaiStore.get(matrixAuthStateAtom);
    expect(stateAfterCallback.status).toBe("authenticated");
    expect(stateAfterCallback.session?.matrixUserId).toBe("@mustu:matrix.org");
    expect(stateAfterCallback.session?.isNewRegistration).toBe(true);
    expect(stateAfterCallback.showOnboardingModal).toBe(true);
    expect(stateAfterCallback.isProfileModalOpen).toBe(true);
    expect(importUsernameFromLocalStorage()).toBe("M. Burak");
    expect(callbackWin.location.pathname).toBe("/");

    // Complete onboarding profile registration
    completeAccountOnboarding(
      {
        displayName: "Burak Mustu",
        role: "architect",
        roleLabel: "Lead Architect",
        avatarColor: "#0ca678",
      },
      callbackWin,
    );

    const stateAfterOnboarding = appJotaiStore.get(matrixAuthStateAtom);
    expect(stateAfterOnboarding.account?.onboarded).toBe(true);
    expect(stateAfterOnboarding.account?.role).toBe("architect");
    expect(stateAfterOnboarding.showOnboardingModal).toBe(false);
    expect(importUsernameFromLocalStorage()).toBe("Burak Mustu");

    const teamAfterOnboarding = getProjectTeam().filter(
      (m) => m.matrixUserId === "@mustu:matrix.org",
    );
    expect(teamAfterOnboarding).toHaveLength(1);
    expect(teamAfterOnboarding[0].name).toBe("Burak Mustu");
    expect(teamAfterOnboarding[0].role).toBe("architect");

    // Sign out revokes tokens and keeps registered account metadata
    await logoutMatrixSession(
      callbackWin,
      fetchMock as unknown as typeof fetch,
    );
    expect(appJotaiStore.get(matrixAuthStateAtom).status).toBe("anonymous");
    expect(
      callbackWin.localStorage.getItem(STORAGE_KEY_MATRIX_SESSION),
    ).toBeNull();
    expect(
      getRegisteredMatrixAccounts(callbackWin)["@mustu:matrix.org"]?.onboarded,
    ).toBe(true);

    // Second login skips onboarding modal and preserves customized role without duplicating TeamMember
    await startMatrixOAuthFlow({
      homeserver: "matrix.org",
      mode: "login",
      ownerWindow: callbackWin,
      fetchImpl: fetchMock as unknown as typeof fetch,
      navigate: (url) => {
        capturedAuthUrl = url;
      },
    });
    const secondState = new URL(capturedAuthUrl).searchParams.get("state")!;
    const secondCallbackWin = createMockOwnerWindow(
      `https://synapdraw.example.com/auth/matrix/callback?code=code_1000&state=${encodeURIComponent(
        secondState,
      )}`,
    );
    secondCallbackWin.sessionStorage.setItem(
      SESSION_KEY_MATRIX_PENDING_TX,
      callbackWin.sessionStorage.getItem(SESSION_KEY_MATRIX_PENDING_TX)!,
    );

    await initializeMatrixAuth(
      secondCallbackWin,
      fetchMock as unknown as typeof fetch,
    );

    const secondAuthState = appJotaiStore.get(matrixAuthStateAtom);
    expect(secondAuthState.session?.isNewRegistration).toBe(false);
    expect(secondAuthState.showOnboardingModal).toBe(false);
    expect(secondAuthState.account?.role).toBe("architect");
    expect(secondAuthState.account?.displayName).toBe("Burak Mustu");

    const teamAfterSecondLogin = getProjectTeam().filter(
      (m) => m.matrixUserId === "@mustu:matrix.org",
    );
    expect(teamAfterSecondLogin).toHaveLength(1);
  });

  it("rejects mismatched CSRF state, expired transactions, and handles access_denied cleanly", async () => {
    const callbackWin = createMockOwnerWindow(
      "https://synapdraw.example.com/auth/matrix/callback?code=abc&state=wrong_state",
    );
    callbackWin.sessionStorage.setItem(
      SESSION_KEY_MATRIX_PENDING_TX,
      JSON.stringify({
        state: "expected_state",
        codeVerifier: "verifier",
        redirectUri: "https://synapdraw.example.com/auth/matrix/callback",
        clientId: "cid",
        serverName: "matrix.org",
        homeserverUrl: "https://matrix-client.matrix.org",
        issuer: "https://account.matrix.org",
        tokenEndpoint: "https://account.matrix.org/oauth2/token",
        deviceId: "SYNAPDRAW_TEST",
        scope:
          "urn:matrix:client:api:* urn:matrix:client:device:SYNAPDRAW_TEST",
        mode: "login",
        createdAt: Date.now(),
        returnToUrl: "/",
      }),
    );

    await initializeMatrixAuth(callbackWin);
    let authState = appJotaiStore.get(matrixAuthStateAtom);
    expect(authState.status).toBe("error");
    expect(authState.error).toContain("CSRF");
    expect(
      callbackWin.sessionStorage.getItem(SESSION_KEY_MATRIX_PENDING_TX),
    ).toBeNull();

    // Expired transaction (>10 minutes)
    const expiredWin = createMockOwnerWindow(
      "https://synapdraw.example.com/auth/matrix/callback?code=abc&state=exp_state",
    );
    expiredWin.sessionStorage.setItem(
      SESSION_KEY_MATRIX_PENDING_TX,
      JSON.stringify({
        state: "exp_state",
        codeVerifier: "verifier",
        redirectUri: "https://synapdraw.example.com/auth/matrix/callback",
        clientId: "cid",
        serverName: "matrix.org",
        homeserverUrl: "https://matrix-client.matrix.org",
        issuer: "https://account.matrix.org",
        tokenEndpoint: "https://account.matrix.org/oauth2/token",
        deviceId: "SYNAPDRAW_TEST",
        scope:
          "urn:matrix:client:api:* urn:matrix:client:device:SYNAPDRAW_TEST",
        mode: "login",
        createdAt: Date.now() - 11 * 60 * 1000,
        returnToUrl: "/",
      }),
    );

    await initializeMatrixAuth(expiredWin);
    authState = appJotaiStore.get(matrixAuthStateAtom);
    expect(authState.status).toBe("error");
    expect(authState.error).toContain("expired");

    // OAuth error=access_denied
    const deniedWin = createMockOwnerWindow(
      "https://synapdraw.example.com/auth/matrix/callback?error=access_denied&error_description=User+cancelled&state=s1",
    );
    await initializeMatrixAuth(deniedWin);
    authState = appJotaiStore.get(matrixAuthStateAtom);
    expect(authState.status).toBe("error");
    expect(authState.error).toContain("User cancelled");
  });

  it("supports session refresh and cleans expired sessions on startup", async () => {
    const ownerWin = createMockOwnerWindow("https://synapdraw.example.com/");
    const account = {
      matrixUserId: "@dev:matrix.org",
      serverName: "matrix.org",
      homeserverUrl: "https://matrix-client.matrix.org",
      displayName: "Dev User",
      role: "developer" as const,
      roleLabel: "Full-Stack Developer",
      avatarColor: "#6965db",
      registeredAt: Date.now() - 10000,
      lastLoginAt: Date.now() - 10000,
      onboarded: true,
    };
    ownerWin.localStorage.setItem(
      STORAGE_KEY_MATRIX_ACCOUNTS,
      JSON.stringify({ "@dev:matrix.org": account }),
    );
    ownerWin.localStorage.setItem(
      STORAGE_KEY_MATRIX_SESSION,
      JSON.stringify({
        matrixUserId: "@dev:matrix.org",
        serverName: "matrix.org",
        homeserverUrl: "https://matrix-client.matrix.org",
        issuer: "https://account.matrix.org",
        clientId: "cid_1",
        deviceId: "SYNAPDRAW_123",
        accessToken: "old_access",
        refreshToken: "old_refresh",
        expiresAt: Date.now() + 30_000, // Expiring within 2 min threshold
        scope: "urn:matrix:client:api:*",
        tokenEndpoint: "https://account.matrix.org/oauth2/token",
        loggedInAt: Date.now() - 10000,
        isNewRegistration: false,
      }),
    );

    const fetchMock = vi.fn(async () =>
      jsonResponse({
        access_token: "fresh_access",
        refresh_token: "fresh_refresh",
        expires_in: 3600,
        token_type: "Bearer",
      }),
    );

    await initializeMatrixAuth(ownerWin, fetchMock as unknown as typeof fetch);
    const restored = appJotaiStore.get(matrixAuthStateAtom);
    expect(restored.status).toBe("authenticated");
    expect(restored.session?.accessToken).toBe("fresh_access");
    expect(restored.session?.refreshToken).toBe("fresh_refresh");

    const manualRefresh = await refreshMatrixSession(
      ownerWin,
      fetchMock as unknown as typeof fetch,
    );
    expect(manualRefresh?.accessToken).toBe("fresh_access");
  });
});
