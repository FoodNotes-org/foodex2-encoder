/**
 * Label lookup end to end against a fake web, a fake search provider and a fake model.
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import type { ChatJsonOptions } from "../src/llm.js";
import { lookupLabel } from "../src/label/lookup.js";
import { Slots } from "../src/label/slots.js";
import { type Clock, PoliteFetcher } from "../src/label/net.js";
import {
  AGENTS_SYSTEM,
  fortificationAgents,
  MATCH_SYSTEM,
  SEARCH_QUERY_SYSTEM,
  SITEMAP_SYSTEM,
  SOURCE_SYSTEM,
} from "../src/label/questions.js";
import type { SearchProvider } from "../src/label/search.js";

const cat = Catalogue.load();
const code = (prefix: string) => fortificationAgents(cat).find((a) => a.name.startsWith(prefix))!.code;
const CALCIUM = code("Calcium");
const VIT_D = code("Vitamin D");
const IRON = code("Iron");

function fakeClock(): Clock & { t: number } {
  const clock = {
    t: Date.parse("2026-12-22T09:00:00Z"),
    now: () => clock.t,
    sleep: async (ms: number) => {
      clock.t += Math.max(0, ms);
    },
  };
  return clock;
}

const label = (ingredients: string) => `<html><body><h1>Product</h1><p>Ingrediënten: ${ingredients}</p></body></html>`;

interface World {
  pages: Record<string, string | number>;
  results: string[];
  brand?: string | null;
  match?: Record<string, "product" | "variant">;
  source?: Record<string, "brand" | "shop" | "other">;
  failMatch?: string[];
  failQuery?: boolean;
}

function setup(world: World) {
  const clock = fakeClock();
  const fetched: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    fetched.push(url);
    const page = world.pages[url];
    if (page === undefined) return new Response("", { status: 404 });
    if (typeof page === "number") return new Response("", { status: page });
    const xml = url.endsWith(".xml");
    return new Response(page, { status: 200, headers: { "content-type": xml ? "application/xml" : "text/html" } });
  }) as typeof fetch;
  const fetcher = new PoliteFetcher({ userAgent: "TestLabelBot/1.0", fetch: fetchImpl, clock, minGapMs: 1000 });
  const searched: string[] = [];
  const search: SearchProvider = {
    name: "fake",
    async search(request) {
      searched.push(request.query);
      return { ok: true, urls: world.results };
    },
  };
  const chat = async (options: ChatJsonOptions) => {
    const user = JSON.parse(options.user);
    switch (options.system) {
      case SEARCH_QUERY_SYSTEM:
        if (world.failQuery) throw new Error("provider down");
        return { content: { language: "nl", query: world.brand === undefined ? "Nestlé Pyjamapapje" : world.brand, ingredients_word: "Ingrediënten" } };
      case MATCH_SYSTEM:
        if (world.failMatch?.includes(user.url)) throw new Error("bad answer");
        return { content: { match: world.match?.[user.url] ?? "no" } };
      case SOURCE_SYSTEM:
        return { content: { source: world.source?.[user.url] ?? "other" } };
      case AGENTS_SYSTEM: {
        const text = user.text.toLowerCase();
        const agents = [
          text.includes("calcium") ? CALCIUM : null,
          text.includes("vitamine d") ? VIT_D : null,
          text.includes("ijzer") ? IRON : null,
        ].filter(Boolean);
        return { content: { agents } };
      }
      case SITEMAP_SYSTEM:
        return { content: { urls: user.urls.filter((u: string) => u.includes("pyjamapapje")) } };
      default:
        throw new Error("unexpected question");
    }
  };
  const deps = { fetcher, search, cat, chat, modelSlots: new Slots(4) };
  return { deps, fetched, searched };
}

const input = { description: "Pap Nestle Pyjamapapje kant-en-klaar", country: "NL" };

describe("lookupLabel", () => {
  it("does not search when the description names no brand", async () => {
    const { deps, searched } = setup({ pages: {}, results: [], brand: null });
    const got = await lookupLabel({ description: "Melk halfvol", country: "NL" }, deps);
    assert.equal(got.outcome, "no brand");
    assert.deepEqual(searched, []);
  });

  it("reports a failed query question instead of throwing", async () => {
    const { deps } = setup({ pages: {}, results: [], failQuery: true });
    const got = await lookupLabel(input, deps);
    assert.equal(got.outcome, "failed");
  });

  it("searches three ways and uses the product label from a shop in the user's country", async () => {
    const shop = "https://www.ah.nl/pyjamapapje";
    const brandVariant = "https://www.nestlebabyvoeding.nl/pyjamapapje-vanille";
    const american = "https://smartlabel.example.com/p";
    const { deps, searched } = setup({
      pages: {
        [shop]: label("melk, calcium, vitamine D"),
        [brandVariant]: label("melk, calcium, ijzer"),
        [american]: label("melk, ijzer").replace("<html>", '<html lang="en-US">'),
      },
      results: [brandVariant, american, shop],
      match: { [shop]: "product", [brandVariant]: "variant", [american]: "product" },
      source: { [shop]: "shop", [brandVariant]: "brand", [american]: "brand" },
    });
    const got = await lookupLabel(input, deps);
    assert.equal(got.outcome, "found");
    assert.deepEqual(searched, ["Nestlé Pyjamapapje", "Nestlé Pyjamapapje Ingrediënten", "Pap Nestle Pyjamapapje kant-en-klaar Ingrediënten"]);
    if (got.outcome !== "found") return;
    assert.deepEqual(got.agents, [CALCIUM, VIT_D]);
    assert.equal(got.note, `label read 2026-12-22 from a shop: ${shop}`);
    const trace = got.pages.find((p) => p.url === american)!;
    assert.equal(trace.status, "country not usable");
    assert.equal(trace.country, "US");
  });

  it("uses a page whose address names no country when the page says it is for the user's country", async () => {
    const shop = "https://www.supermarket.com/pyjamapapje";
    const silent = "https://www.blog.com/pyjamapapje";
    const offer = '<script type="application/ld+json">{"@type":"Product","offers":{"priceCurrency":"EUR"}}</script>';
    const { deps } = setup({
      pages: {
        [shop]: label("melk, calcium").replace("<html>", `<html lang="nl-NL"><head>${offer}</head>`),
        [silent]: label("melk, ijzer"),
      },
      results: [silent, shop],
      match: { [shop]: "product", [silent]: "product" },
      source: { [shop]: "shop", [silent]: "shop" },
    });
    const got = await lookupLabel(input, deps);
    assert.equal(got.outcome, "found");
    if (got.outcome !== "found") return;
    assert.deepEqual(got.agents, [CALCIUM]);
    assert.equal(got.note, `label read 2026-12-22 from a shop: ${shop}`);
    assert.equal(got.pages.find((p) => p.url === silent)!.status, "country not usable");
  });

  it("keeps only what trusted variants share, and names them", async () => {
    const vanilla = "https://www.nestlebabyvoeding.nl/pyjamapapje-vanille";
    const strawberry = "https://www.ah.nl/pyjamapapje-aardbei";
    const { deps } = setup({
      pages: { [vanilla]: label("melk, calcium, vitamine D, ijzer"), [strawberry]: label("melk, calcium, vitamine D") },
      results: [vanilla, strawberry],
      match: { [vanilla]: "variant", [strawberry]: "variant" },
      source: { [vanilla]: "brand", [strawberry]: "shop" },
    });
    const got = await lookupLabel(input, deps);
    assert.equal(got.outcome, "found");
    if (got.outcome !== "found") return;
    assert.deepEqual(got.agents, [CALCIUM, VIT_D]);
    assert.equal(
      got.note,
      `2 variant labels read 2026-12-22 from the brand's own site and a shop: ${vanilla}, ${strawberry}; only what all variants share`,
    );
  });

  it("uses a label from the same market with a note, never one from another market", async () => {
    const belgian = "https://www.delhaize.be/pyjamapapje";
    const british = "https://www.tesco.co.uk/pyjamapapje";
    const { deps, fetched } = setup({
      pages: { [belgian]: label("melk, calcium"), [british]: label("melk, calcium, vitamine D") },
      results: [british, belgian],
      match: { [belgian]: "product", [british]: "product" },
      source: { [belgian]: "shop", [british]: "shop" },
    });
    const got = await lookupLabel(input, deps);
    assert.equal(got.outcome, "found");
    if (got.outcome !== "found") return;
    assert.deepEqual(got.agents, [CALCIUM]);
    assert.match(got.note, /; a page for Belgium, not Netherlands$/);
    assert.equal(fetched.includes(british), false);
  });

  it("finds a product page through the brand site's sitemap", async () => {
    const home = "https://www.nestlebabyvoeding.nl/";
    const product = "https://www.nestlebabyvoeding.nl/nestle-pyjamapapje-vanille";
    const { deps } = setup({
      pages: {
        "https://www.nestlebabyvoeding.nl/robots.txt": "User-agent: *\nDisallow:\nSitemap: https://www.nestlebabyvoeding.nl/sitemap.xml\n",
        "https://www.nestlebabyvoeding.nl/sitemap.xml": `<urlset><url><loc>https://www.nestlebabyvoeding.nl/over-ons</loc></url><url><loc>${product}</loc></url></urlset>`,
        [home]: "<html><body>Welkom</body></html>",
        [product]: label("melk, calcium"),
      },
      results: [home],
      match: { [product]: "product" },
      source: { [product]: "brand" },
    });
    const got = await lookupLabel(input, deps);
    assert.equal(got.outcome, "found");
    if (got.outcome !== "found") return;
    assert.deepEqual(got.agents, [CALCIUM]);
    assert.equal(got.pages.find((p) => p.url === product)!.via, "sitemap");
  });

  it("skips a page whose question fails and still uses another", async () => {
    const broken = "https://www.jumbo.nl/pyjamapapje";
    const shop = "https://www.ah.nl/pyjamapapje";
    const { deps } = setup({
      pages: { [broken]: label("melk, ijzer"), [shop]: label("melk, calcium") },
      results: [broken, shop],
      match: { [broken]: "product", [shop]: "product" },
      source: { [broken]: "shop", [shop]: "shop" },
      failMatch: [broken],
    });
    const got = await lookupLabel(input, deps);
    assert.equal(got.outcome, "found");
    if (got.outcome !== "found") return;
    assert.deepEqual(got.agents, [CALCIUM]);
    assert.match(got.pages.find((p) => p.url === broken)!.status, /^model failed/);
  });

  it("says when no label was found", async () => {
    const shop = "https://www.ah.nl/pyjamapapje";
    const { deps } = setup({ pages: { [shop]: "<html><body>Uitverkocht</body></html>" }, results: [shop] });
    const got = await lookupLabel(input, deps, { timeLimitMs: 30000 });
    assert.equal(got.outcome, "not found");
    if (got.outcome !== "not found") return;
    assert.deepEqual(got.agents, []);
    assert.equal(got.note, "no label found for Netherlands within 30 s");
    assert.equal(got.pages[0]!.status, "no ingredient list");
  });
});
