import { bytesToBase64 } from "./matrixCrypto";

import type {
  MatrixAuthMetadata,
  MatrixAuthMode,
  MatrixDiscoveredServer,
  MatrixProtocolVersion,
  MatrixTokenSet,
  MatrixUserProfile,
} from "./types";

const MAX_AVATAR_BYTES = 512 * 1024;
const ALLOWED_AVATAR_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

const MXC_URI_PATTERN =
  /^mxc:\/\/([a-zA-Z0-9.-]+(?::\d{1,5})?)\/([a-zA-Z0-9._-]+)$/;

export class MatrixOAuthError extends Error {
  public readonly code: string;
  public readonly details?: string;

  constructor(code: string, message: string, details?: string) {
    super(message);
    this.name = "MatrixOAuthError";
    this.code = code;
    this.details = details;
  }
}

export function isLoopbackUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host === "::1"
    );
  } catch {
    return false;
  }
}

export function isSafeHttpUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === "https:") {
      return Boolean(parsed.hostname);
    }
    if (parsed.protocol === "http:") {
      return isLoopbackUrl(urlStr);
    }
    return false;
  } catch {
    return false;
  }
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function isLoopbackHostName(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower === "localhost" ||
    lower.startsWith("localhost:") ||
    lower === "127.0.0.1" ||
    lower.startsWith("127.0.0.1:") ||
    lower === "[::1]" ||
    lower.startsWith("[::1]:")
  );
}

export function normalizeHomeserverInput(input: string): {
  serverName: string;
  candidateBaseUrl: string;
  isExplicitUrl: boolean;
  loginHint?: string;
} {
  const trimmed = (input || "").trim() || "matrix.org";

  if (/\s/.test(trimmed)) {
    throw new MatrixOAuthError(
      "INVALID_HOMESERVER",
      "Homeserver address cannot contain whitespace.",
    );
  }

  // Handle full MXID such as @alice:matrix.org
  if (trimmed.startsWith("@")) {
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 1 || colonIdx === trimmed.length - 1) {
      throw new MatrixOAuthError(
        "INVALID_HOMESERVER",
        "Invalid Matrix ID format. Expected @username:homeserver.org",
      );
    }
    const serverName = trimmed.slice(colonIdx + 1).replace(/\/+$/, "");
    if (
      serverName.includes("/") ||
      serverName.includes("?") ||
      serverName.includes("#")
    ) {
      throw new MatrixOAuthError(
        "INVALID_HOMESERVER",
        "Invalid homeserver domain in Matrix ID.",
      );
    }
    const scheme = isLoopbackHostName(serverName) ? "http" : "https";
    return {
      serverName,
      candidateBaseUrl: `${scheme}://${serverName}`,
      isExplicitUrl: isLoopbackHostName(serverName),
      loginHint: trimmed,
    };
  }

  if (trimmed.includes("://")) {
    if (!isSafeHttpUrl(trimmed)) {
      throw new MatrixOAuthError(
        "INVALID_HOMESERVER",
        "Homeserver URL must use HTTPS (HTTP is only allowed for localhost).",
      );
    }
    const parsed = new URL(trimmed);
    const normalizedUrl = stripTrailingSlash(
      `${parsed.origin}${parsed.pathname}`,
    );
    return {
      serverName: parsed.host,
      candidateBaseUrl: normalizedUrl,
      isExplicitUrl: true,
    };
  }

  if (trimmed.includes("/") || trimmed.includes("?") || trimmed.includes("#")) {
    throw new MatrixOAuthError(
      "INVALID_HOMESERVER",
      "Invalid homeserver domain. Enter a domain like matrix.org or full https:// URL.",
    );
  }

  const scheme = isLoopbackHostName(trimmed) ? "http" : "https";
  const candidateBaseUrl = `${scheme}://${trimmed}`;
  if (!isSafeHttpUrl(candidateBaseUrl)) {
    throw new MatrixOAuthError(
      "INVALID_HOMESERVER",
      "Invalid homeserver domain.",
    );
  }

  return {
    serverName: trimmed,
    candidateBaseUrl,
    isExplicitUrl: isLoopbackHostName(trimmed),
  };
}

async function safeJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function discoverMatrixServer(
  input: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MatrixDiscoveredServer> {
  const normalized = normalizeHomeserverInput(input);
  let homeserverUrl = normalized.candidateBaseUrl;

  if (!normalized.isExplicitUrl) {
    try {
      const wellKnownRes = await fetchImpl(
        `https://${normalized.serverName}/.well-known/matrix/client`,
        {
          headers: { Accept: "application/json" },
        },
      );
      if (wellKnownRes.ok) {
        const wellKnownJson = await safeJson(wellKnownRes);
        const discoveredBase = wellKnownJson?.["m.homeserver"]?.base_url;
        if (
          typeof discoveredBase === "string" &&
          isSafeHttpUrl(discoveredBase)
        ) {
          homeserverUrl = stripTrailingSlash(discoveredBase);
        }
      }
    } catch {
      // Fallback to direct https://<serverName> when .well-known is unavailable
    }
  }

  let rawMetadata: Record<string, any> | null = null;
  let protocolVersion: MatrixProtocolVersion = "v1";

  const v1Url = `${homeserverUrl}/_matrix/client/v1/auth_metadata`;
  const v1Res = await fetchImpl(v1Url, {
    headers: { Accept: "application/json" },
  });

  if (v1Res.ok) {
    rawMetadata = await safeJson(v1Res);
    protocolVersion = "v1";
  } else {
    const msc2965Url = `${homeserverUrl}/_matrix/client/unstable/org.matrix.msc2965/auth_metadata`;
    const mscRes = await fetchImpl(msc2965Url, {
      headers: { Accept: "application/json" },
    });
    if (mscRes.ok) {
      rawMetadata = await safeJson(mscRes);
      protocolVersion = "msc2965";
    } else {
      const errJson = await safeJson(v1Res);
      throw new MatrixOAuthError(
        "DISCOVERY_FAILED",
        `Homeserver (${homeserverUrl}) did not return Matrix OAuth 2.0 auth_metadata (HTTP ${v1Res.status}).`,
        errJson?.error || errJson?.errcode,
      );
    }
  }

  if (!rawMetadata || typeof rawMetadata !== "object") {
    throw new MatrixOAuthError(
      "DISCOVERY_FAILED",
      "Invalid auth_metadata JSON payload returned by homeserver.",
    );
  }

  let resolvedMeta: Record<string, any> = rawMetadata;

  // Supplement missing OIDC endpoints from issuer openid-configuration if needed
  if (
    typeof resolvedMeta.issuer === "string" &&
    isSafeHttpUrl(resolvedMeta.issuer) &&
    (!resolvedMeta.authorization_endpoint || !resolvedMeta.token_endpoint)
  ) {
    try {
      const oidcRes = await fetchImpl(
        `${stripTrailingSlash(
          resolvedMeta.issuer,
        )}/.well-known/openid-configuration`,
        { headers: { Accept: "application/json" } },
      );
      if (oidcRes.ok) {
        const oidcMeta = await safeJson(oidcRes);
        if (oidcMeta && typeof oidcMeta === "object") {
          resolvedMeta = { ...oidcMeta, ...resolvedMeta };
        }
      }
    } catch {
      // Ignore optional discovery fallback failures
    }
  }

  const issuer = resolvedMeta.issuer;
  const authorizationEndpoint = resolvedMeta.authorization_endpoint;
  const tokenEndpoint = resolvedMeta.token_endpoint;

  if (
    typeof issuer !== "string" ||
    !isSafeHttpUrl(issuer) ||
    typeof authorizationEndpoint !== "string" ||
    !isSafeHttpUrl(authorizationEndpoint) ||
    typeof tokenEndpoint !== "string" ||
    !isSafeHttpUrl(tokenEndpoint)
  ) {
    throw new MatrixOAuthError(
      "INVALID_AUTH_METADATA",
      "Homeserver auth_metadata is missing valid HTTPS issuer, authorization_endpoint, or token_endpoint.",
    );
  }

  if (
    typeof resolvedMeta.registration_endpoint === "string" &&
    !isSafeHttpUrl(resolvedMeta.registration_endpoint)
  ) {
    throw new MatrixOAuthError(
      "INVALID_AUTH_METADATA",
      "Homeserver registration_endpoint uses an unsafe URL scheme.",
    );
  }

  if (
    typeof resolvedMeta.revocation_endpoint === "string" &&
    !isSafeHttpUrl(resolvedMeta.revocation_endpoint)
  ) {
    throw new MatrixOAuthError(
      "INVALID_AUTH_METADATA",
      "Homeserver revocation_endpoint uses an unsafe URL scheme.",
    );
  }

  const challengeMethods = Array.isArray(
    resolvedMeta.code_challenge_methods_supported,
  )
    ? (resolvedMeta.code_challenge_methods_supported as string[])
    : undefined;
  if (challengeMethods && !challengeMethods.includes("S256")) {
    throw new MatrixOAuthError(
      "PKCE_UNSUPPORTED",
      "Homeserver authorization server does not advertise PKCE S256 support.",
    );
  }

  const responseTypes = Array.isArray(resolvedMeta.response_types_supported)
    ? (resolvedMeta.response_types_supported as string[])
    : undefined;
  if (responseTypes && !responseTypes.includes("code")) {
    throw new MatrixOAuthError(
      "UNSUPPORTED_RESPONSE_TYPE",
      "Homeserver authorization server does not support authorization code grant.",
    );
  }

  const safeAccountManagementUri =
    typeof resolvedMeta.account_management_uri === "string" &&
    isSafeHttpUrl(resolvedMeta.account_management_uri)
      ? resolvedMeta.account_management_uri
      : undefined;

  const metadata: MatrixAuthMetadata = {
    issuer: stripTrailingSlash(issuer),
    authorization_endpoint: authorizationEndpoint,
    token_endpoint: tokenEndpoint,
    registration_endpoint: resolvedMeta.registration_endpoint,
    revocation_endpoint: resolvedMeta.revocation_endpoint,
    userinfo_endpoint:
      typeof resolvedMeta.userinfo_endpoint === "string" &&
      isSafeHttpUrl(resolvedMeta.userinfo_endpoint)
        ? resolvedMeta.userinfo_endpoint
        : undefined,
    account_management_uri: safeAccountManagementUri,
    account_management_actions_supported: Array.isArray(
      resolvedMeta.account_management_actions_supported,
    )
      ? resolvedMeta.account_management_actions_supported
      : undefined,
    code_challenge_methods_supported: challengeMethods,
    response_types_supported: responseTypes,
    grant_types_supported: Array.isArray(resolvedMeta.grant_types_supported)
      ? resolvedMeta.grant_types_supported
      : undefined,
    scopes_supported: Array.isArray(resolvedMeta.scopes_supported)
      ? resolvedMeta.scopes_supported
      : undefined,
    prompt_values_supported: Array.isArray(resolvedMeta.prompt_values_supported)
      ? resolvedMeta.prompt_values_supported
      : undefined,
  };

  return {
    serverName: normalized.serverName,
    homeserverUrl,
    protocolVersion,
    metadata,
    loginHint: normalized.loginHint,
  };
}

export function buildMatrixOAuthScope(
  protocolVersion: MatrixProtocolVersion,
  deviceId: string,
  scopesSupported?: string[],
): string {
  const supportsStableApi = scopesSupported?.includes(
    "urn:matrix:client:api:*",
  );
  const supportsMscApi = scopesSupported?.includes(
    "urn:matrix:org.matrix.msc2967.client:api:*",
  );

  if (protocolVersion === "msc2965" || (supportsMscApi && !supportsStableApi)) {
    return `openid urn:matrix:org.matrix.msc2967.client:api:* urn:matrix:org.matrix.msc2967.client:device:${deviceId}`;
  }

  return `urn:matrix:client:api:* urn:matrix:client:device:${deviceId}`;
}

export async function registerDynamicClient(params: {
  registrationEndpoint: string;
  redirectUri: string;
  clientName?: string;
  clientUri?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ clientId: string }> {
  const fetchImpl = params.fetchImpl ?? fetch;
  if (!isSafeHttpUrl(params.registrationEndpoint)) {
    throw new MatrixOAuthError(
      "INVALID_REGISTRATION_ENDPOINT",
      "Registration endpoint URL is unsafe.",
    );
  }

  const loopbackRedirect = isLoopbackUrl(params.redirectUri);
  const applicationType = loopbackRedirect ? "native" : "web";

  let resolvedClientUri = "https://synapdraw.app";
  if (
    params.clientUri &&
    isSafeHttpUrl(params.clientUri) &&
    params.clientUri.startsWith("https://")
  ) {
    resolvedClientUri = params.clientUri;
  } else if (!loopbackRedirect && isSafeHttpUrl(params.redirectUri)) {
    resolvedClientUri = new URL(params.redirectUri).origin;
  }

  const payload = {
    client_name: params.clientName || "SynapDraw",
    client_uri: resolvedClientUri,
    application_type: applicationType,
    redirect_uris: [params.redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };

  const res = await fetchImpl(params.registrationEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
  });

  const body = await safeJson(res);
  if (!res.ok) {
    const serverErr =
      body?.error_description || body?.error || `HTTP ${res.status}`;
    const localhostHint = loopbackRedirect
      ? " For localhost development, ensure your homeserver/MAS allows loopback redirect URIs or provide a static Client ID in VITE_APP_MATRIX_CLIENT_ID."
      : "";
    throw new MatrixOAuthError(
      "DCR_REJECTED",
      `Dynamic Client Registration failed: ${serverErr}.${localhostHint}`,
      body?.error,
    );
  }

  const clientId = body?.client_id;
  if (typeof clientId !== "string" || !clientId.trim()) {
    throw new MatrixOAuthError(
      "DCR_REJECTED",
      "Authorization server did not return a client_id from Dynamic Client Registration.",
    );
  }

  return { clientId };
}

export function buildAuthorizationUrl(params: {
  metadata: MatrixAuthMetadata;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  mode: MatrixAuthMode;
  loginHint?: string;
}): string {
  if (!isSafeHttpUrl(params.metadata.authorization_endpoint)) {
    throw new MatrixOAuthError(
      "INVALID_AUTH_METADATA",
      "Unsafe authorization_endpoint URL.",
    );
  }

  const authUrl = new URL(params.metadata.authorization_endpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", params.clientId);
  authUrl.searchParams.set("redirect_uri", params.redirectUri);
  authUrl.searchParams.set("scope", params.scope);
  authUrl.searchParams.set("state", params.state);
  authUrl.searchParams.set("code_challenge", params.codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");

  if (
    params.mode === "register" &&
    params.metadata.prompt_values_supported?.includes("create")
  ) {
    authUrl.searchParams.set("prompt", "create");
  }

  if (params.loginHint) {
    authUrl.searchParams.set("login_hint", params.loginHint);
  }

  return authUrl.toString();
}

export async function exchangeAuthorizationCode(params: {
  tokenEndpoint: string;
  code: string;
  redirectUri: string;
  clientId: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<MatrixTokenSet> {
  const fetchImpl = params.fetchImpl ?? fetch;
  if (!isSafeHttpUrl(params.tokenEndpoint)) {
    throw new MatrixOAuthError(
      "INVALID_AUTH_METADATA",
      "Unsafe token_endpoint URL.",
    );
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    code_verifier: params.codeVerifier,
  });

  const res = await fetchImpl(params.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });

  const data = await safeJson(res);
  if (!res.ok) {
    const reason =
      data?.error_description || data?.error || `HTTP ${res.status}`;
    throw new MatrixOAuthError(
      "TOKEN_EXCHANGE_FAILED",
      `Failed to exchange Matrix authorization code: ${reason}`,
      data?.error,
    );
  }

  if (typeof data?.access_token !== "string" || !data.access_token) {
    throw new MatrixOAuthError(
      "TOKEN_EXCHANGE_FAILED",
      "Token endpoint response missing access_token.",
    );
  }

  const expiresIn =
    typeof data.expires_in === "number" && data.expires_in > 0
      ? data.expires_in
      : undefined;

  return {
    accessToken: data.access_token,
    refreshToken:
      typeof data.refresh_token === "string" && data.refresh_token
        ? data.refresh_token
        : undefined,
    tokenType: typeof data.token_type === "string" ? data.token_type : "Bearer",
    expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : undefined,
    scope: typeof data.scope === "string" ? data.scope : undefined,
    idToken: typeof data.id_token === "string" ? data.id_token : undefined,
  };
}

export async function refreshAccessToken(params: {
  tokenEndpoint: string;
  refreshToken: string;
  clientId: string;
  fetchImpl?: typeof fetch;
}): Promise<MatrixTokenSet> {
  const fetchImpl = params.fetchImpl ?? fetch;
  if (!isSafeHttpUrl(params.tokenEndpoint)) {
    throw new MatrixOAuthError(
      "INVALID_AUTH_METADATA",
      "Unsafe token_endpoint URL.",
    );
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: params.refreshToken,
    client_id: params.clientId,
  });

  const res = await fetchImpl(params.tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });

  const data = await safeJson(res);
  if (!res.ok) {
    const reason =
      data?.error_description || data?.error || `HTTP ${res.status}`;
    throw new MatrixOAuthError(
      "TOKEN_REFRESH_FAILED",
      `Failed to refresh Matrix access token: ${reason}`,
      data?.error,
    );
  }

  if (typeof data?.access_token !== "string" || !data.access_token) {
    throw new MatrixOAuthError(
      "TOKEN_REFRESH_FAILED",
      "Token refresh response missing access_token.",
    );
  }

  const expiresIn =
    typeof data.expires_in === "number" && data.expires_in > 0
      ? data.expires_in
      : undefined;

  return {
    accessToken: data.access_token,
    refreshToken:
      typeof data.refresh_token === "string" && data.refresh_token
        ? data.refresh_token
        : params.refreshToken,
    tokenType: typeof data.token_type === "string" ? data.token_type : "Bearer",
    expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : undefined,
    scope: typeof data.scope === "string" ? data.scope : undefined,
    idToken: typeof data.id_token === "string" ? data.id_token : undefined,
  };
}

export async function revokeMatrixToken(params: {
  revocationEndpoint?: string;
  token?: string;
  tokenTypeHint?: "access_token" | "refresh_token";
  clientId: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  if (
    !params.revocationEndpoint ||
    !params.token ||
    !isSafeHttpUrl(params.revocationEndpoint)
  ) {
    return;
  }
  const fetchImpl = params.fetchImpl ?? fetch;

  const body = new URLSearchParams({
    token: params.token,
    client_id: params.clientId,
  });
  if (params.tokenTypeHint) {
    body.set("token_type_hint", params.tokenTypeHint);
  }

  try {
    await fetchImpl(params.revocationEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
  } catch {
    // Token revocation on logout is best-effort per RFC 7009
  }
}

export function parseMxcUri(
  mxcUrl: string,
): { serverName: string; mediaId: string } | null {
  if (!mxcUrl || typeof mxcUrl !== "string") {
    return null;
  }
  const match = MXC_URI_PATTERN.exec(mxcUrl.trim());
  if (!match) {
    return null;
  }
  const [, serverName, mediaId] = match;
  if (serverName.includes("..") || mediaId.includes("..")) {
    return null;
  }
  return { serverName, mediaId };
}

export async function fetchMatrixAvatarDataUrl(
  homeserverUrl: string,
  mxcUrl: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  const parsed = parseMxcUri(mxcUrl);
  if (!parsed || !isSafeHttpUrl(homeserverUrl)) {
    return undefined;
  }

  const base = stripTrailingSlash(homeserverUrl);
  const pathSuffix = `${encodeURIComponent(
    parsed.serverName,
  )}/${encodeURIComponent(parsed.mediaId)}?width=96&height=96&method=crop`;
  const authMediaUrl = `${base}/_matrix/client/v1/media/thumbnail/${pathSuffix}`;
  const legacyMediaUrl = `${base}/_matrix/media/v3/thumbnail/${pathSuffix}`;

  try {
    let res = await fetchImpl(authMediaUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (res.status === 404) {
      res = await fetchImpl(legacyMediaUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    }

    if (!res.ok) {
      return undefined;
    }

    const rawContentType = (res.headers.get("content-type") || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!ALLOWED_AVATAR_MIME_TYPES.has(rawContentType)) {
      return undefined;
    }

    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_AVATAR_BYTES) {
      return undefined;
    }

    const normalizedMime =
      rawContentType === "image/jpg" ? "image/jpeg" : rawContentType;
    const base64 = bytesToBase64(new Uint8Array(buffer));
    return `data:${normalizedMime};base64,${base64}`;
  } catch {
    return undefined;
  }
}

export async function fetchMatrixIdentity(
  homeserverUrl: string,
  accessToken: string,
  fallbackDeviceId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MatrixUserProfile> {
  if (!isSafeHttpUrl(homeserverUrl)) {
    throw new MatrixOAuthError(
      "INVALID_HOMESERVER",
      "Unsafe Matrix homeserver URL.",
    );
  }
  const base = stripTrailingSlash(homeserverUrl);
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json",
  };

  const whoamiRes = await fetchImpl(
    `${base}/_matrix/client/v3/account/whoami`,
    { headers: authHeaders },
  );
  const whoamiData = await safeJson(whoamiRes);
  if (!whoamiRes.ok || typeof whoamiData?.user_id !== "string") {
    throw new MatrixOAuthError(
      "WHOAMI_FAILED",
      `Could not verify Matrix account identity (HTTP ${whoamiRes.status}).`,
      whoamiData?.errcode,
    );
  }

  const userId = whoamiData.user_id as string;
  const deviceId =
    typeof whoamiData.device_id === "string" && whoamiData.device_id
      ? whoamiData.device_id
      : fallbackDeviceId;

  let displayName: string | undefined;
  let avatarMxcUrl: string | undefined;
  let avatarDataUrl: string | undefined;

  try {
    const profileRes = await fetchImpl(
      `${base}/_matrix/client/v3/profile/${encodeURIComponent(userId)}`,
      { headers: authHeaders },
    );
    if (profileRes.ok) {
      const profileData = await safeJson(profileRes);
      if (
        typeof profileData?.displayname === "string" &&
        profileData.displayname.trim()
      ) {
        displayName = profileData.displayname.trim();
      }
      if (
        typeof profileData?.avatar_url === "string" &&
        profileData.avatar_url.startsWith("mxc://")
      ) {
        const mxcAvatar: string = profileData.avatar_url;
        avatarMxcUrl = mxcAvatar;
        avatarDataUrl = await fetchMatrixAvatarDataUrl(
          base,
          mxcAvatar,
          accessToken,
          fetchImpl,
        );
      }
    }
  } catch {
    // Profile lookup is optional; whoami user_id is sufficient
  }

  return {
    userId,
    deviceId,
    displayName,
    avatarMxcUrl,
    avatarDataUrl,
  };
}
