/**
 * Label pages: country policy, text excerpt, source choice and free-text note (no network, no model).
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countryFit, countryFromPage, htmlText, ingredientsExcerpt, marketOf, pageCountry } from "../src/label/page.js";
import { chooseLabel, type LabelPage, labelNote } from "../src/label/select.js";

describe("page country", () => {
  it("reads the country domain, with .uk as GB", () => {
    assert.equal(pageCountry("https://www.ah.nl/producten/1"), "NL");
    assert.equal(pageCountry("https://www.tesco.co.uk/p/1"), "GB");
    assert.equal(pageCountry("https://www.delhaize.be/nl/shop/1"), "BE");
  });

  it("reads a locale in the path of a generic domain, and nothing else", () => {
    assert.equal(pageCountry("https://www.nesquik.com/nl/product"), "NL");
    assert.equal(pageCountry("https://www.brand.com/fr-be/produit"), "BE");
    assert.equal(pageCountry("https://www.calfruitos.com/es/cola-cao"), "ES");
    assert.equal(pageCountry("https://smartlabel.kelloggs.com/Product/Index/00038000016219"), null);
    assert.equal(pageCountry("https://en.wikipedia.org/wiki/Marmite"), null);
    assert.equal(pageCountry("https://www.brand.com/en/product"), null);
  });

  it("uses the same country, the same market (EU/EEA; the UK on its own), and nothing else", () => {
    assert.equal(countryFit("https://www.ah.nl/p", "NL"), "same country");
    assert.equal(countryFit("https://www.delhaize.be/p", "NL"), "same market");
    assert.equal(countryFit("https://www.coop.no/p", "NL"), "same market");
    assert.equal(countryFit("https://www.tesco.co.uk/p", "NL"), null);
    assert.equal(countryFit("https://www.ah.nl/p", "GB"), null);
    assert.equal(countryFit("https://www.migros.ch/p", "DE"), null);
    assert.equal(countryFit("https://smartlabel.kelloggs.com/p", "NL"), null);
    assert.equal(marketOf("GB"), "GB");
  });
});

describe("page country from the page", () => {
  const url = "https://www.shop.com/p/1";
  const ld = (data: object) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  const page = (html: string, head = "") => `<html${html}><head>${head}</head><body>Ingredients: maize</body></html>`;

  it("reads the region of the page's language, og:locale and its own hreflang entry", () => {
    assert.equal(countryFromPage(page(' lang="en-GB"'), url), "GB");
    assert.equal(countryFromPage(page("", '<meta property="og:locale" content="nl_NL">'), url), "NL");
    const alternates = `<link rel="alternate" hreflang="fr-be" href="https://www.shop.com/fr/p/1"><link rel="alternate" href="/p/1/" hreflang="nl-be">`;
    assert.equal(countryFromPage(page("", alternates), url), "BE");
  });

  it("reads schema.org seller country, region served and currency", () => {
    assert.equal(countryFromPage(page("", ld({ "@type": "Product", offers: { seller: { address: { addressCountry: "DE" } } } })), url), "DE");
    assert.equal(countryFromPage(page("", ld({ "@type": "Offer", eligibleRegion: { "@type": "Country", name: "IT" } })), url), "IT");
    assert.equal(countryFromPage(page("", '<meta itemprop="priceCurrency" content="GBP">'), url), "GB");
  });

  it("lets a currency of one country name it, but not a shared one", () => {
    assert.equal(countryFromPage(page("", ld({ offers: { priceCurrency: "GBP" } })), url), "GB");
    assert.equal(countryFromPage(page("", ld({ offers: { priceCurrency: "EUR" } })), url), null);
    assert.equal(countryFromPage(page("", ld({ offers: { priceCurrency: "CHF" } })), url), null);
  });

  it("gives nothing when signals disagree, a currency contradicts, or a language has no region", () => {
    assert.equal(countryFromPage(page(' lang="en-GB"', '<meta property="og:locale" content="en_US">'), url), null);
    assert.equal(countryFromPage(page(' lang="en-GB"', ld({ offers: { priceCurrency: "EUR" } })), url), null);
    assert.equal(countryFromPage(page(' lang="nl-NL"', ld({ offers: { priceCurrency: "EUR" } })), url), "NL");
    assert.equal(countryFromPage(page(' lang="en"'), url), null);
    assert.equal(countryFromPage(page("", '<script type="application/ld+json">{broken</script>'), url), null);
  });

  it("ignores language tags in the body", () => {
    assert.equal(countryFromPage(`<html><head></head><body><link rel="alternate" hreflang="de-de" href="${url}"></body></html>`, url), null);
  });
});

describe("page text", () => {
  it("drops markup and scripts and decodes entities", () => {
    assert.equal(htmlText("<p>Ingr&eacute;dients<script>x()</script>: lait&nbsp;&amp; sucre &#233;</p>"), "Ingr&eacute;dients : lait & sucre é");
  });

  it("cuts the text around the ingredients heading, accents folded", () => {
    const text = `${"menu ".repeat(200)}Ingrediënten: melk, calcium. ${"rest ".repeat(1000)}`;
    const excerpt = ingredientsExcerpt(text, "ingredienten")!;
    assert.ok(excerpt.includes("Ingrediënten: melk"));
    assert.ok(excerpt.length <= 3300);
    assert.equal(ingredientsExcerpt("Nothing here", "Ingrediënten"), null);
    assert.ok(ingredientsExcerpt("Zutaten: Milch", "")!.startsWith("Zutaten"));
  });
});

const page = (over: Partial<LabelPage>): LabelPage => ({
  url: "https://www.ah.nl/p",
  country: "NL",
  fit: "same country",
  match: "product",
  source: "shop",
  agents: [],
  text: "Ingrediënten: melk",
  ...over,
});

describe("choosing the source", () => {
  it("prefers the user's country over the same market", () => {
    const be = page({ url: "https://www.delhaize.be/p", country: "BE", fit: "same market", source: "brand" });
    const nl = page({ url: "https://www.ah.nl/p", match: "variant" });
    assert.deepEqual(chooseLabel([be, nl])!.used, [nl]);
  });

  it("prefers the brand or a shop over another site, before country and before product over variant", () => {
    const blog = page({ url: "https://blog.nl/p", source: "other" });
    const shopVariant = page({ url: "https://www.ah.nl/v", match: "variant", agents: ["A"] });
    assert.deepEqual(chooseLabel([blog, shopVariant])!.used, [shopVariant]);
    const belgianShop = page({ url: "https://www.delhaize.be/p", country: "BE", fit: "same market" });
    assert.deepEqual(chooseLabel([blog, belgianShop])!.used, [belgianShop]);
  });

  it("prefers the product over a variant, and the brand over a shop", () => {
    const brandVariant = page({ url: "https://brand.nl/v", match: "variant", source: "brand" });
    const shop = page({ url: "https://www.ah.nl/p", agents: ["A", "B"] });
    const brand = page({ url: "https://brand.nl/p", source: "brand", agents: ["A"] });
    assert.deepEqual(chooseLabel([brandVariant, shop]), { used: [shop], agents: ["A", "B"] });
    assert.deepEqual(chooseLabel([shop, brand])!.used, [brand]);
  });

  it("keeps the first page read among equals", () => {
    const first = page({ url: "https://www.ah.nl/1" });
    const second = page({ url: "https://www.jumbo.nl/2" });
    assert.deepEqual(chooseLabel([first, second])!.used, [first]);
  });

  it("compares trusted variants of the same country fit and keeps what they share", () => {
    const vanilla = page({ url: "https://brand.nl/vanille", match: "variant", source: "brand", agents: ["CA", "D", "FE"] });
    const strawberry = page({ url: "https://www.ah.nl/aardbei", match: "variant", agents: ["CA", "D"] });
    const blog = page({ url: "https://blog.nl/x", match: "variant", source: "other", agents: [] });
    const belgian = page({ url: "https://shop.be/x", country: "BE", fit: "same market", match: "variant", agents: [] });
    const choice = chooseLabel([vanilla, blog, strawberry, belgian])!;
    assert.deepEqual(choice.used, [vanilla, strawberry]);
    assert.deepEqual(choice.agents, ["CA", "D"]);
  });

  it("returns null when there is no label", () => {
    assert.equal(chooseLabel([]), null);
  });
});

describe("free-text note", () => {
  const date = "2026-12-22";

  it("names the page, the kind of site and the date", () => {
    const choice = chooseLabel([page({ url: "https://www.ah.nl/p" })]);
    assert.equal(labelNote(choice, "NL", date, 60000), "label read 2026-12-22 from a shop: https://www.ah.nl/p");
  });

  it("says when the page is for another country of the same market", () => {
    const choice = chooseLabel([page({ url: "https://www.delhaize.be/p", country: "BE", fit: "same market" })]);
    assert.equal(
      labelNote(choice, "NL", date, 60000),
      "label read 2026-12-22 from a shop: https://www.delhaize.be/p; a page for Belgium, not Netherlands",
    );
  });

  it("says when only what all variants share is used", () => {
    const choice = chooseLabel([
      page({ url: "https://brand.nl/v1", match: "variant", source: "brand" }),
      page({ url: "https://www.ah.nl/v2", match: "variant" }),
    ]);
    assert.equal(
      labelNote(choice, "NL", date, 60000),
      "2 variant labels read 2026-12-22 from the brand's own site and a shop: https://brand.nl/v1, https://www.ah.nl/v2; only what all variants share",
    );
  });

  it("counts pages, not countries, when variants come from another country", () => {
    const choice = chooseLabel([
      page({ url: "https://brand.com/be/nl/300g", country: "BE", fit: "same market", match: "variant", source: "brand" }),
      page({ url: "https://brand.com/be/nl/500g", country: "BE", fit: "same market", match: "variant", source: "brand" }),
    ]);
    assert.match(labelNote(choice, "NL", date, 60000), /; pages for Belgium, not Netherlands$/);
  });

  it("names a third-party site as such", () => {
    const choice = chooseLabel([page({ url: "https://blog.nl/p", source: "other", match: "variant" })]);
    assert.equal(labelNote(choice, "NL", date, 60000), "variant label read 2026-12-22 from a third-party site: https://blog.nl/p");
  });

  it("says when no label was found in time", () => {
    assert.equal(labelNote(null, "NL", date, 60000), "no label found for Netherlands within 60 s");
  });
});
