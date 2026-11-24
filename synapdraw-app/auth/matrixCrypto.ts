const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const UNRESERVED_PKCE_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

const DEVICE_ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function resolveCrypto(ownerWindow?: Window): Crypto {
  const cryptoApi = ownerWindow?.crypto ?? globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== "function") {
    throw new Error(
      "Web Crypto getRandomValues is not available in this environment.",
    );
  }
  return cryptoApi;
}

/**
 * Encodes a byte array into standard Base64 without spread-argument stack limits.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;

    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += hasB1 ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : "=";
    out += hasB2 ? BASE64_ALPHABET[triplet & 0x3f] : "=";
  }
  return out;
}

/**
 * Encodes bytes into RFC 4648 Section 5 Base64URL without padding.
 */
export function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Generates an RFC 7636 PKCE code_verifier (43-128 unreserved characters).
 */
export function generateCodeVerifier(
  ownerWindow?: Window,
  length = 64,
): string {
  const clampedLength = Math.max(43, Math.min(128, length));
  const cryptoApi = resolveCrypto(ownerWindow);
  const randomBytes = new Uint8Array(clampedLength);
  cryptoApi.getRandomValues(randomBytes);

  let verifier = "";
  for (let i = 0; i < clampedLength; i++) {
    verifier +=
      UNRESERVED_PKCE_CHARS[randomBytes[i] % UNRESERVED_PKCE_CHARS.length];
  }
  return verifier;
}

/**
 * Derives an S256 PKCE code_challenge from a code_verifier using Web Crypto SHA-256.
 */
export async function deriveCodeChallengeS256(
  codeVerifier: string,
  ownerWindow?: Window,
): Promise<string> {
  const cryptoApi = resolveCrypto(ownerWindow);
  if (!cryptoApi.subtle || typeof cryptoApi.subtle.digest !== "function") {
    throw new Error(
      "Web Crypto subtle.digest is required for PKCE S256 (HTTPS or localhost context).",
    );
  }
  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await cryptoApi.subtle.digest("SHA-256", encoded);
  return base64UrlEncode(new Uint8Array(digest));
}

/**
 * Generates an unguessable CSRF state parameter for OAuth 2.0 authorization requests.
 */
export function generateStateToken(ownerWindow?: Window): string {
  const cryptoApi = resolveCrypto(ownerWindow);
  const bytes = new Uint8Array(32);
  cryptoApi.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/**
 * Generates a Matrix device identifier bound to the OAuth session scope.
 */
export function generateMatrixDeviceId(ownerWindow?: Window): string {
  const cryptoApi = resolveCrypto(ownerWindow);
  const bytes = new Uint8Array(12);
  cryptoApi.getRandomValues(bytes);

  let suffix = "";
  for (let i = 0; i < bytes.length; i++) {
    suffix += DEVICE_ID_CHARS[bytes[i] % DEVICE_ID_CHARS.length];
  }
  return `SYNAPDRAW_${suffix}`;
}

/**
 * Extracts localpart and homeserver domain from a Matrix user ID (@alice:matrix.org).
 */
export function parseMatrixUserId(userId: string): {
  localpart: string;
  domain: string;
} {
  const trimmed = userId.trim();
  const withoutAt = trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
  const colonIdx = withoutAt.indexOf(":");
  if (colonIdx <= 0) {
    return {
      localpart: withoutAt || "matrix-user",
      domain: "matrix.org",
    };
  }
  return {
    localpart: withoutAt.slice(0, colonIdx) || "matrix-user",
    domain: withoutAt.slice(colonIdx + 1) || "matrix.org",
  };
}
