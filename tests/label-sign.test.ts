/**
 * Web Bot Auth request signing (no network).
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PoliteFetcher } from "../src/label/net.js";
import { createSigner, type Ed25519Jwk, jwkThumbprint, parsePrivateJwk, signatureBase } from "../src/label/sign.js";

const DIRECTORY = "https://bot.example/.well-known/http-message-signatures-directory";
const NOW = Date.parse("2026-12-22T10:00:00Z");

async function keyPair() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return { pair, jwk: parsePrivateJwk(JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey))) };
}

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

describe("Web Bot Auth signing", () => {
  it("computes the RFC 8037 appendix A.3 thumbprint", async () => {
    const thumbprint = await jwkThumbprint({ kty: "OKP", crv: "Ed25519", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" });
    assert.equal(thumbprint, "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k");
  });

  it("signs the authority and signature agent, in the form Cloudflare verifies", async () => {
    const { pair, jwk } = await keyPair();
    const headers = await createSigner(jwk, DIRECTORY, () => NOW)("https://www.shop.example:443/p/1?x=2");
    assert.equal(headers["Signature-Agent"], `"${DIRECTORY}"`);
    const input = headers["Signature-Input"]!;
    const params = input.replace(/^sig1=/, "");
    assert.match(params, /^\("@authority" "signature-agent"\);created=\d+;expires=\d+;keyid="[\w-]+";alg="ed25519";nonce="[^"]+";tag="web-bot-auth"$/);
    const created = Number(params.match(/created=(\d+)/)![1]);
    assert.equal(created, NOW / 1000);
    assert.equal(Number(params.match(/expires=(\d+)/)![1]), created + 60);
    assert.equal(params.match(/keyid="([^"]+)"/)![1], await jwkThumbprint(jwk));

    const signature = fromBase64(headers.Signature!.match(/^sig1=:(.+):$/)![1]!);
    const base = signatureBase("www.shop.example", `"${DIRECTORY}"`, params);
    assert.equal(await crypto.subtle.verify({ name: "Ed25519" }, pair.publicKey, signature, new TextEncoder().encode(base)), true);
  });

  it("refuses a key that is not a private Ed25519 JWK", () => {
    assert.throws(() => parsePrivateJwk("nope"), /not JSON/);
    assert.throws(() => parsePrivateJwk('{"kty":"OKP","crv":"Ed25519","x":"abc"}'), /private Ed25519/);
  });

  it("adds the headers to every request the fetcher sends, robots.txt included", async () => {
    const { jwk } = await keyPair();
    const seen: Headers[] = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return new Response("User-agent: *\nDisallow:\n", { status: 200, headers: { "content-type": "text/plain" } });
    }) as typeof fetch;
    const fetcher = new PoliteFetcher({ userAgent: "ExampleLabelBot/1.0", sign: createSigner(jwk, DIRECTORY), fetch: fetchImpl, minGapMs: 0 });
    const page = await fetcher.get("https://shop.example/p", fetcher.deadline(10000));
    assert.equal(page.ok, true);
    assert.equal(seen.length, 2);
    for (const h of seen) {
      assert.equal(h.get("signature-agent"), `"${DIRECTORY}"`);
      assert.match(h.get("signature")!, /^sig1=:/);
    }
  });

  it("reports a key that fails to load as a signing failure, without sending", async () => {
    const broken: Ed25519Jwk = { kty: "OKP", crv: "Ed25519", x: "AA", d: "AA" };
    let sent = 0;
    const fetchImpl = (async () => {
      sent++;
      return new Response("");
    }) as typeof fetch;
    const fetcher = new PoliteFetcher({ userAgent: "ExampleLabelBot/1.0", sign: createSigner(broken, DIRECTORY), fetch: fetchImpl, minGapMs: 0 });
    const page = await fetcher.get("https://shop.example/p", fetcher.deadline(10000));
    assert.equal(page.ok, false);
    assert.match(!page.ok ? page.reason : "", /signing: /);
    assert.equal(sent, 0);
  });
});
