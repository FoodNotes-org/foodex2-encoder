/**
 * MCP tool surface, shared by the stdio server and (later) the Worker.
 *
 * `encode` is the product: one call, one FoodEx2 code. Catalogue lookups,
 * decoding and validation live in the free FoodEx2 Atlas MCP. Handlers return
 * `EncodeUserResult` via `toUserEncodeResult`; the full `EncodeResult`
 * (audit, candidates, walks) stays on the encoder for eval and explanation.
 *
 * The description and open-world hint depend on whether label lookup is
 * configured, so read them at registration, after start-up configuration.
 */

import { z } from "zod";
import { COUNTRY_FORMAT } from "./country.js";
import { encodeBaseTerm, MAX_ENCODE_INPUT_CHARS } from "./encode/base-term.js";
import { toUserEncodeResult } from "./encode/user-result.js";
import { configuredLabelLookup } from "./label/config.js";

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface ToolDefinition<Schema extends z.ZodRawShape> {
  name: string;
  title: string;
  readonly description: string;
  inputSchema: Schema;
  readOnly: boolean;
  /** True when the tool reaches the open web (label lookup on). */
  readonly openWorld: boolean;
  handler: (args: z.infer<z.ZodObject<Schema>>) => Promise<ToolResult>;
}

function json(value: unknown, isError = false): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], isError };
}

function tool<Schema extends z.ZodRawShape>(def: ToolDefinition<Schema>): ToolDefinition<Schema> {
  return def;
}

const ENCODE_DESCRIPTION =
  "Turn one English food description (a food, drink, dish or meal) into a FoodEx2 code from the EFSA MTX catalogue: base term, facet descriptors for stated attributes the term does not imply, and labelled free text for what the code cannot express. Returns a short explanation of how the code was reached. Takes a few seconds for a direct name match, typically 15–25 seconds when the catalogue must be walked.";

const LABEL_LOOKUP_DESCRIPTION =
  " When the description names a brand but not what the product is fortified with, the encoder looks up the product's ingredient list online and codes the fortification it lists; this can add up to a minute, and the free text names the page used.";

export const encodeTool = tool({
  name: "encode",
  title: "Encode a food description as a FoodEx2 code",
  get description() {
    return ENCODE_DESCRIPTION + (configuredLabelLookup() !== null ? LABEL_LOOKUP_DESCRIPTION : "");
  },
  inputSchema: {
    description: z
      .string()
      .describe(
        `The food description, e.g. 'fried rice with chicken' (at most ${MAX_ENCODE_INPUT_CHARS} characters)`
      ),
    country: z
      .string()
      .describe(
        `The country the food description comes from, as ${COUNTRY_FORMAT}. Food names can mean different foods in different countries.`
      ),
    look_up_label: z
      .boolean()
      .optional()
      .describe(
        "Whether to look up a branded product's ingredient list online (default true). Set false to keep the product name from being searched, or for a faster answer."
      ),
  },
  readOnly: true,
  get openWorld() {
    return configuredLabelLookup() !== null;
  },
  handler: async ({ description, country, look_up_label }) => {
    const result = toUserEncodeResult(
      await encodeBaseTerm(description, { country, ...(look_up_label === false ? { lookUpLabel: false } : {}) })
    );
    return json(result, result.status !== "ok");
  },
});

export const TOOLS = [encodeTool] as const;

export const SERVER_INSTRUCTIONS =
  "This server encodes food descriptions as FoodEx2 codes. To look up catalogue terms, decode or validate codes, or read EFSA's FoodEx2 guidance, the user can connect the free FoodEx2 Atlas MCP: https://foodex2-atlas.foodnotes.org/mcp-service/";
