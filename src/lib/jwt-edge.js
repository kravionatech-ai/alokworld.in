const textEncoder = new TextEncoder();

function decodeBase64UrlToUint8Array(base64Url) {
  const padded = base64Url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((base64Url.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson(base64Url) {
  try {
    const bytes = decodeBase64UrlToUint8Array(base64Url);
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * Edge-compatible HS256 JWT verification using Web Crypto API.
 * Verifies algorithm, HMAC-SHA256 signature, and expiration timestamp.
 */
export async function verifyJwtEdge(token, secret) {
  if (!token || typeof token !== "string") return null;
  if (!secret || typeof secret !== "string" || secret.trim().length === 0) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  const header = decodeBase64UrlJson(headerB64);
  if (!header || header.alg !== "HS256") return null;

  const payload = decodeBase64UrlJson(payloadB64);
  if (!payload || typeof payload !== "object") return null;

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= nowSeconds) {
    return null;
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSeconds) {
    return null;
  }

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      textEncoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );

    const signatureBytes = decodeBase64UrlToUint8Array(sigB64);
    const signedData = textEncoder.encode(`${headerB64}.${payloadB64}`);
    const isValid = await crypto.subtle.verify("HMAC", key, signatureBytes, signedData);
    return isValid ? payload : null;
  } catch {
    return null;
  }
}
