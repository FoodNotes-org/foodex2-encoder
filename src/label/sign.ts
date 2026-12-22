/**
 * Web Bot Auth: signs each bot request (HTTP Message Signatures, RFC 9421)
 * so sites can verify it comes from the operator who publishes the key.
 *
 * Follows Cloudflare's verified-bot requirements: Ed25519; components
 * "@authority" and "signature-agent"; tag "web-bot-auth"; keyid the key's
 * JWK thumbprint (RFC 7638); `Signature-Agent` a quoted https URL of the key
 * directory (draft-meunier-http-message-signatures-directory-03, not the
 * later dictionary form).
 */

export interface Ed25519Jwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  d?: string;
}

/** Headers to add to one request. */
export type Signer = (url: string) => Promise<Record<string, string>>;

const TAG = "web-bot-auth";
const LIFETIME_S = 60;

function base64url(bytes: Uint8Array): string {
  return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64(bytes: Uint8Array): string {
  let s = "";
  for (const byte of bytes) s += String.fromCharCode(byte);
  return btoa(s);
}

/** RFC 7638 thumbprint; RFC 8037 fixes the members for OKP keys. */
export async function jwkThumbprint(jwk: Pick<Ed25519Jwk, "crv" | "kty" | "x">): Promise<string> {
  const canonical = `{"crv":"${jwk.crv}","kty":"${jwk.kty}","x":"${jwk.x}"}`;
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical))));
}

/** Parse a private Ed25519 JWK; throws with a reason when it is not one. */
export function parsePrivateJwk(text: string): Ed25519Jwk {
  let jwk: unknown;
  try {
    jwk = JSON.parse(text);
  } catch {
    throw new Error("not JSON");
  }
  const k = jwk as Partial<Ed25519Jwk>;
  if (k.kty !== "OKP" || k.crv !== "Ed25519" || typeof k.x !== "string" || typeof k.d !== "string") {
    throw new Error("not a private Ed25519 JWK (kty OKP, crv Ed25519, x and d)");
  }
  return { kty: "OKP", crv: "Ed25519", x: k.x, d: k.d };
}

/** RFC 9421 signature base for the two signed components. */
export function signatureBase(authority: string, signatureAgent: string, params: string): string {
  return `"@authority": ${authority}\n"signature-agent": ${signatureAgent}\n"@signature-params": ${params}`;
}

export function createSigner(privateJwk: Ed25519Jwk, directoryUrl: string, now: () => number = Date.now): Signer {
  const ready = (async () => ({
    keyid: await jwkThumbprint(privateJwk),
    key: await crypto.subtle.importKey("jwk", privateJwk, { name: "Ed25519" }, false, ["sign"]),
  }))();
  // A bad key surfaces on the first request, not as an unhandled rejection.
  ready.catch(() => {});
  const agent = `"${directoryUrl}"`;
  return async (url) => {
    const { keyid, key } = await ready;
    const created = Math.floor(now() / 1000);
    const nonce = base64(crypto.getRandomValues(new Uint8Array(32)));
    const params =
      `("@authority" "signature-agent");created=${created};expires=${created + LIFETIME_S}` +
      `;keyid="${keyid}";alg="ed25519";nonce="${nonce}";tag="${TAG}"`;
    const base = signatureBase(new URL(url).host, agent, params);
    const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(base)));
    return {
      "Signature-Agent": agent,
      "Signature-Input": `sig1=${params}`,
      Signature: `sig1=:${base64(signature)}:`,
    };
  };
}
