/**
 * Label-lookup configuration, placement rule and tool surface (no network, no model).
 * Run: npm test
 */

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { labelPlacement } from "../src/encode/residuals.js";
import { botUserAgent, configureLabelLookup, LABEL_ENV, labelConfigFrom, lookupLogLine } from "../src/label/config.js";
import type { LabelLookup } from "../src/label/lookup.js";
import { productToken } from "../src/label/net.js";
import { encodeTool } from "../src/tools.js";

const full = {
  [LABEL_ENV.provider]: "mojeek",
  [LABEL_ENV.apiKey]: "key",
  [LABEL_ENV.botName]: "ExampleLabelBot",
  [LABEL_ENV.botInfoUrl]: "https://example.org/bot/",
  [LABEL_ENV.botContact]: "bot@example.org",
};

describe("label lookup configuration", () => {
  it("is off, without complaint, when nothing is set", () => {
    const read = labelConfigFrom({});
    assert.equal(read.ok, false);
    assert.equal(!read.ok && read.off, true);
  });

  it("reports what is missing when only part is set", () => {
    const read = labelConfigFrom({ [LABEL_ENV.apiKey]: "key" });
    assert.equal(read.ok, false);
    assert.ok(!read.ok && !read.off && read.problems.some((p) => p.includes(LABEL_ENV.botName)));
  });

  it("rejects an unknown provider, a bot name with spaces, a bad contact or time limit", () => {
    const read = labelConfigFrom({
      ...full,
      [LABEL_ENV.provider]: "google",
      [LABEL_ENV.botName]: "My Bot",
      [LABEL_ENV.botContact]: "call me",
      [LABEL_ENV.timeLimitMs]: "500",
    });
    assert.equal(read.ok, false);
    assert.equal(!read.ok && !read.off && read.problems.length, 4);
  });

  it("reads a full setup, with a 60 s default time limit", () => {
    const read = labelConfigFrom(full);
    assert.ok(read.ok);
    assert.equal(read.config.timeLimitMs, 60000);
    assert.equal(read.config.provider, "mojeek");
  });

  it("builds the User-Agent from the bot settings, with the bot name as product token", () => {
    const read = labelConfigFrom(full);
    assert.ok(read.ok);
    const ua = botUserAgent(read.config);
    assert.equal(ua, "ExampleLabelBot/1.0 (+https://example.org/bot/; bot@example.org)");
    assert.equal(productToken(ua), "examplelabelbot");
  });

  it("signs only with both a private Ed25519 key and an https key directory", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const key = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
    const directory = "https://example.org/.well-known/http-message-signatures-directory";
    const both = labelConfigFrom({ ...full, [LABEL_ENV.signingKey]: key, [LABEL_ENV.keyDirectory]: directory });
    assert.ok(both.ok);
    assert.equal(both.config.signing?.directoryUrl, directory);
    assert.equal(labelConfigFrom(full).ok && (labelConfigFrom(full) as { config: { signing: unknown } }).config.signing, null);

    const one = labelConfigFrom({ ...full, [LABEL_ENV.signingKey]: key });
    assert.ok(!one.ok && !one.off && one.problems[0]!.includes("go together"));
    const bad = labelConfigFrom({ ...full, [LABEL_ENV.signingKey]: '{"kty":"OKP"}', [LABEL_ENV.keyDirectory]: "http://example.org/keys" });
    assert.ok(!bad.ok && !bad.off && bad.problems.length === 2);
  });
});

const found: LabelLookup = {
  outcome: "found",
  query: "Marmite",
  language: "nl",
  agents: ["A0EXN"],
  used: [],
  note: "label read 2026-12-22 from a shop: https://www.ah.nl/p",
  searches: [],
  pages: [],
  ms: 1000,
};

describe("lookup log line", () => {
  it("gives outcome, time, result counts and page hosts, but no query or page address", () => {
    const line = lookupLogLine({
      ...found,
      searches: [{ query: "Marmite", results: 7 }, { query: "Marmite ingrediënten", results: null, reason: "HTTP 429" }],
      pages: [{ url: "https://www.ah.nl/producten/marmite-250g", via: "search", fit: "same country", status: "label" }],
    });
    assert.equal(line, "label lookup found in 1.0 s; search results 7, failed (HTTP 429); pages www.ah.nl same country: label");
    assert.doesNotMatch(line, /Marmite|marmite/);
  });
});

describe("label placement", () => {
  it("adds the label's agents and its note when the description names none", () => {
    assert.deepEqual(labelPlacement(found, false), { agents: ["A0EXN"], note: found.note, reason: "found" });
  });

  it("leaves the label out when the description names agents", () => {
    assert.deepEqual(labelPlacement(found, true), { agents: [], note: null, reason: "description_names_agents" });
  });

  it("notes a lookup that found nothing", () => {
    const notFound: LabelLookup = { ...found, outcome: "not found", agents: [], note: "no label found for Netherlands within 60 s" };
    assert.deepEqual(labelPlacement(notFound, false), { agents: [], note: notFound.note, reason: "not found" });
  });

  it("adds nothing when no brand was named or the lookup failed", () => {
    assert.deepEqual(labelPlacement({ outcome: "no brand", ms: 1 }, false), { agents: [], note: null, reason: "no brand" });
    assert.deepEqual(labelPlacement({ outcome: "failed", reason: "x", ms: 1 }, false), { agents: [], note: null, reason: "failed" });
  });
});

describe("encode tool", () => {
  afterEach(() => configureLabelLookup(null));

  it("mentions the lookup and the open web only when it is configured", () => {
    assert.equal(encodeTool.openWorld, false);
    assert.doesNotMatch(encodeTool.description, /ingredient list online/);
    configureLabelLookup(async () => ({ outcome: "no brand", ms: 0 }));
    assert.equal(encodeTool.openWorld, true);
    assert.match(encodeTool.description, /ingredient list online/);
  });

  it("offers a per-call switch", () => {
    assert.ok("look_up_label" in encodeTool.inputSchema);
  });
});
