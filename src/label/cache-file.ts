/**
 * Label cache in a folder: one JSON file per description and country, named
 * by a hash of the key. For the CLI and the stdio server.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CacheEntry, LabelCache } from "./cache.js";

export const LABEL_CACHE_DIR_ENV = "FOODEX2_LABEL_CACHE_DIR";

/** The folder from `FOODEX2_LABEL_CACHE_DIR`, else `.cache/label-lookup` in the package root. */
export function labelCacheFrom(env: Record<string, string | undefined>): FileLabelCache {
  const dir = env[LABEL_CACHE_DIR_ENV]?.trim() || join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".cache", "label-lookup");
  return new FileLabelCache(dir);
}

export class FileLabelCache implements LabelCache {
  constructor(private readonly dir: string) {}

  private path(key: string): string {
    return join(this.dir, `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`);
  }

  async get(key: string): Promise<CacheEntry | null> {
    let text: string;
    try {
      text = await readFile(this.path(key), "utf8");
    } catch {
      return null;
    }
    const { _provenance: _p, ...entry } = JSON.parse(text) as CacheEntry & { _provenance?: unknown };
    return entry;
  }

  async put(key: string, entry: CacheEntry): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const path = this.path(key);
    const temporary = `${path}.${process.pid}.tmp`;
    const body = {
      _provenance: { generated_by: "src/label/cache-file.ts", generated_at: new Date(entry.storedAt).toISOString() },
      ...entry,
    };
    await writeFile(temporary, JSON.stringify(body, null, 2));
    await rename(temporary, path);
  }
}
