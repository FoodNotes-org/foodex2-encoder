# foodex2-encoder

Library and stdio MCP server that turns a food description into an EFSA
FoodEx2 code (MTX catalogue): base term, facet descriptors, and labelled free
text for what the code cannot express. The description may be in any language;
the country it comes from says how to read it, since food names can mean
different foods in different countries.

This repository is the core. A hosted version is available at https://foodex2-encoder.foodnotes.org/ .

## Limitations

Check every code before you use it. In particular:

- **Codes are for food consumption and food composition data.** Base terms
  are reportable in the exposure hierarchy, and facets are used as for that
  domain. Codes for other EFSA domains, such as zoonoses or pesticide
  monitoring, can need different base terms and facets.
- **Tested with a limited set of descriptions** in English, German, French,
  Italian, Spanish and Dutch. Other languages should work too, but results vary
  more for uncommon food names.
- **A category's members can end up broader than stated.** When a category
  names several foods it may consist of, the code records the nearest group
  that covers them all, and the words go to free text. *Canned crabs and
  lobsters* is coded as *Canned seafood* from *Crustaceans*, with the crabs
  and lobsters kept in free text. When no group covers them, as for
  *canned shellfish* (crustaceans and molluscs), only the free text keeps them.
  The code is not wrong, but it is broader than the description.

## What you need

- Node.js 20+
- Python 3 (one-time catalogue build from the vendored EFSA `.ecf`)
- An OpenAI-compatible model endpoint and API key (OpenRouter is the default)

## Install

```bash
git clone https://github.com/FoodNotes-org/foodex2-encoder.git
cd foodex2-encoder
git submodule update --init
npm install
npm run build:catalogue
npm run build:embeddings
```

`data/` is generated locally (~25 MB) and is gitignored. Rebuild after updating
the `vendor/efsa-catalogues` submodule.

The coding rules in `src/rules/` (EFSA business rules, facet cardinality, our
own checks) are shared with the FoodEx2 Atlas validator. Their data comes from
`rules/cardinality.yaml`, `rules/conflicts.yaml` and
`vendor/efsa-business-rules/`; after editing those, regenerate the committed
`src/rules/rules-data.json` with `npm run build:rules`. Sources, licence and
limits are in `rules/efsa-business-rules.md`.

## Model endpoint

Put the settings in a `.env` file in the repository root, which `npm run cli`
and `npm run server` read, or export them. OpenRouter needs only a key:

```bash
FOODEX2_LLM_API_KEY=sk-or-…          # or OPENROUTER_API_KEY
# optional:
# FOODEX2_LLM_BASE_URL=https://openrouter.ai/api/v1
# FOODEX2_MODEL=openai/gpt-6.1-sol
```

Any other OpenAI-compatible endpoint works the same way (`FOODEX2_LLM_BASE_URL`,
`FOODEX2_LLM_API_KEY`, `FOODEX2_MODEL`). The **server** calls that endpoint for
classify / select / residual steps; your chat client’s subscription is separate.

## Try it (CLI)

```bash
npm run cli -- encode "orange juice" --country GB
npm run cli -- encode "fried rice with chicken" --country US
npm run cli -- encode "Kabeljauw gekookt" --country NL
npm run cli -- traverse "eggplant"    # walk only (debug)
```

`--country` is required and takes an ISO 3166-1 code such as `NL`. `EU` is
refused: the European Union is not one country's food nomenclature.
Lexical hits return in about a second. Descriptions that need a catalogue walk
typically take 60–120 seconds.

## Try it (MCP stdio)

```bash
npm run server
```

Point a client at that process. Cursor example (`mcp.json`):

```json
{
  "mcpServers": {
    "foodex2-encoder": {
      "command": "npx",
      "args": ["tsx", "/ABS/PATH/TO/foodex2-encoder/src/server.ts"],
      "env": {
        "FOODEX2_LLM_API_KEY": "sk-or-…"
      }
    }
  }
}
```

Tool: `encode`, with the description and its `country`. It returns the code, base term, facets, free text,
method, and a short `explanation`. Catalogue lookups, decoding, validation
and EFSA guidance are in the free
[FoodEx2 Atlas MCP](https://foodex2-atlas.foodnotes.org/mcp-service/).

## Label lookup (optional)

A packaged food's fortification is on its label, not in its name. When a
description names a brand and no added nutrient (*Ontbijtproduct Special K
Original Kellogg's*), the encoder can look the product up online, read the
ingredient list, and add the added vitamins and minerals as facets (F09). A
free-text note names the page and the date it was read. The hosted version
does this for you; there is nothing to set up.

Here it is off until you configure it. It is best effort:

- **Time limit.** The lookup runs alongside the encode and stops after 60 s
  (adjustable). Whatever it found by then is used; if it found nothing, the
  note says so.
- **Country.** A label is used only from the user's country, or from
  another country in the same market with the note naming it. The EU and EEA
  are one market; every other country is its own. A page's country comes from
  its address, or from the page itself (language, schema.org offer data).
- **The label decides.** Agents come only from the ingredient list read; when
  several variants match, only what they all share. When the description
  itself names an added nutrient, the label's are not used.
- **What it can't read.** Pack photos, PDFs, pages built by scripts in the
  browser, and sites that refuse the bot. Many large shops sit behind bot
  protection that only lets verified bots in.

### What you need

1. **A search API key.** Mojeek is supported:
   [Mojeek Search API](https://www.mojeek.com/services/search/web-search-api/).
2. **A name for your bot**: one word, such as `ExampleLabelBot`. Sites see it
   in the User-Agent and can block it in robots.txt by that name. Use your
   own; never another operator's.
3. **A public page about the bot**: who runs it, what it reads (product
   pages, for the ingredient list), how often, and how to block it in
   robots.txt.
4. **A contact** site owners can reach: an e-mail address or a URL you
   answer.

### Settings

In `.env` or the environment of the CLI or MCP server:

```bash
FOODEX2_LABEL_SEARCH_PROVIDER=mojeek
FOODEX2_LABEL_SEARCH_API_KEY=…
FOODEX2_LABEL_BOT_NAME=ExampleLabelBot
FOODEX2_LABEL_BOT_INFO_URL=https://example.org/bot/
FOODEX2_LABEL_BOT_CONTACT=bot@example.org
# optional:
# FOODEX2_LABEL_TIME_LIMIT_MS=60000
# FOODEX2_LABEL_CACHE_DIR=/path/to/cache   # default .cache/label-lookup
# FOODEX2_LABEL_SIGNING_KEY='{"kty":"OKP","crv":"Ed25519","x":"…","d":"…"}'
# FOODEX2_LABEL_KEY_DIRECTORY_URL=https://example.org/.well-known/http-message-signatures-directory
```

The User-Agent becomes `ExampleLabelBot/1.0 (+https://example.org/bot/; bot@example.org)`.
With none of the bot and search settings set, the lookup is off. With some of
them set, it is off too, and the server's start-up line says what is missing.
Turn it off for one encode with `--no-label` (CLI) or `look_up_label: false`
(MCP tool).

### What the bot does, and what you answer for

The requests go out under your bot's name, so you answer for them. The bot:

- reads robots.txt for its own name (else `*`) on every redirect, and
  takes a refusal or an unreachable robots.txt as a no;
- waits at least 5 s between requests to one site, or the site's
  Crawl-delay when longer, and honours Retry-After;
- skips pages that send `Content-Signal: ai-input=no`, and reads only text.

Verified-bot programmes such as Cloudflare's ask bots to sign their requests
(Web Bot Auth), so a site can tell your bot from one that borrows its name.
To sign, set both signing settings: your private Ed25519 key as a JSON Web
Key, and the address where you publish its public half as a key directory.
Publishing that directory, and registering it with the programme, is up to
you. Once set, every request is signed, robots.txt and redirects included.

### Privacy and storage

- The search provider receives the search queries. These are the brand and
  product the model takes from the description, and the description itself
  with the word for "ingredients".
- Sites receive ordinary page requests from your bot.
- Lookups are cached per description and country: 90 days when a label was
  found, 7 days when not; failures are not kept. The cache holds the
  nutrients found and the address, country and kind of each page used. It
  holds no page text, no search results and nothing about who asked.

## Tests and eval

```bash
npm test                 # unit tests (no model)
npm run lexical-eval     # lexical base-term cases (no model)
npm run encode-eval      # end-to-end capability cases (needs a model key)
npm run base-eval        # base-term decisions for foodstuffs (needs a model key)
npm run reference-eval   # full codes against the FoodEx2 reference set (needs a model key)
npm run label-eval       # label lookup on branded foods (needs a model key; see below)
```

- `eval/encode-base-term.yaml` is a small regression set: one realistic case
  per capability (catalogue synonym, named dish, category, restraint, and so
  on). Cases can require or forbid facets and free-text fragments; `expected`
  may list several acceptable base codes (any-of).
- `eval/base-attributes.yaml` tests the base-term decision for a foodstuff:
  which stated treatments make a new food, and which stay facets. The rules it
  refers to are in `rules/base-term.yaml`.
- `npm run reference-eval` encodes every coded food in the
  [FoodEx2 reference set](https://github.com/FoodNotes-org/foodex2-reference-set)
  (the `vendor/foodex2-reference-set` submodule, pinned to a release tag) and
  scores the base term and the full code, every facet included. It also scores
  against the source's own published code where there is one. Many of the
  set's codes are drafts, some of them first drafted with this encoder, so read
  its numbers as a regression check, not as a benchmark.
- `npm run label-eval` scores the fortification agents found for the branded
  foods in `eval/label-lookup.yaml`. Lookups are read from a local cache in
  `eval/label-cache/`, so later runs repeat without crawling. The cache is not
  in the repository: the first run fills it, which needs the label lookup
  configured. `--refresh` looks everything up again. `--encode` runs the whole
  encode and reports how long it waited for the lookup.

Each eval records the model and MTX version in its results file under
`eval/results/` on a complete run. Always cite the model named in that file’s
`_provenance`.

## Layout

```
src/encode/     lexical → traverse → select → residuals
src/search/     lexical + embedding retrieval
src/label/      label lookup: polite fetching, search, label reading, cache
src/server.ts   stdio MCP
src/tools.ts    tool handlers (shared surface for a future Worker wrapper)
data/           generated catalogue + embeddings (local)
src/eval/       eval runners and the reference-set loader
eval/           eval cases + results artifacts
vendor/         EFSA catalogues and the FoodEx2 reference set (submodules)
```

## Licence

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 e-accent BV.

That grant covers this software. EFSA catalogue files under `vendor/efsa-catalogues/`
(and generated `data/` derived from them) remain subject to EFSA’s terms.

### Attribution (eval inputs)

The FoodEx2 reference set under `vendor/foodex2-reference-set/` has its own
licence: its food descriptions stay under each source's terms, and the codes
added there are CC BY 4.0. See its `LICENSE.md`.


Some food names used as evaluation cases under `eval/` were drawn from national
food composition databases. We use food names only (not nutrient values). Those
databases remain under their publishers’ terms:

- **CIQUAL** (ANSES, France) — [ciqual.anses.fr](https://ciqual.anses.fr/).
  Cite as: Anses. Table de composition nutritionnelle des aliments Ciqual.
  Data are available under the [Etalab Open Licence 2.0](https://www.etalab.gouv.fr/licence-ouverte-open-licence/).
- **CoFID** (UK) — McCance and Widdowson’s Composition of Foods Integrated
  Dataset, [GOV.UK](https://www.gov.uk/government/publications/composition-of-foods-integrated-dataset-cofid).
  Contains public sector information licensed under the
  [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).

