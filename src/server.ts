/**
 * FoodEx2 encoder MCP server over stdio.
 *
 * Run: npm run server   (or: npx tsx src/server.ts)
 * Model configuration: see src/llm.ts (FOODEX2_LLM_* / FOODEX2_MODEL, or .env).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Catalogue } from "./catalogue.js";
import { loadEnv } from "./env.js";
import { labelCacheFrom } from "./label/cache-file.js";
import { configureLabelLookupFrom } from "./label/config.js";
import { SERVER_INSTRUCTIONS, TOOLS } from "./tools.js";

loadEnv();
console.error(configureLabelLookupFrom(process.env, Catalogue.load(), labelCacheFrom(process.env)));

const server = new McpServer(
  { name: "foodex2-encoder", version: "0.1.0" },
  { instructions: SERVER_INSTRUCTIONS }
);

for (const tool of TOOLS) {
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { title: tool.title, readOnlyHint: tool.readOnly, openWorldHint: tool.openWorld },
    },
    tool.handler as Parameters<typeof server.registerTool>[2]
  );
}

await server.connect(new StdioServerTransport());
