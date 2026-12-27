import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A short stable name for a project path. Not crypto: loading node:crypto costs more than a hook can spare. */
function hash(text: string): string {
  let h1 = 5381;
  let h2 = 52711;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = (h1 * 33) ^ c;
    h2 = (h2 * 31) ^ c;
  }
  return ((h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)).padStart(16, "0");
}

/**
 * pawl's own version (src/inventory or dist/inventory sit two levels below package.json). Cached
 * facts depend on how pawl reads code, so an updated plugin must not reuse an older one's.
 */
let version: string | undefined;
function pawlVersion(): string {
  if (version !== undefined) return version;
  try {
    return (version = (JSON.parse(readFileSync(join(__dirname, "..", "..", "package.json"), "utf8")) as { version?: string }).version ?? "0");
  } catch {
    return (version = "0");
  }
}

let caching = true;

/** Turned off while scanning a temporary copy of the project. */
export function setCaching(on: boolean): void {
  caching = on;
}

interface Entry<T> { mtimeMs: number; size: number; facts: T }

/**
 * Per-file parse results that survive between hook runs, so an edit only re-parses the
 * files that changed. Lives in the OS temp dir (never in the user's repo); any failure
 * just means a slower run. The file name carries pawl's version, so a release that reads code
 * differently starts afresh. Within a version, `name` must change whenever the shape of the cached
 * facts does (e.g. "fastapi-2"), otherwise old files would be read as the new shape.
 */
export class FactsCache<T> {
  private readonly path: string;
  private readonly data: Record<string, Entry<T>>;

  constructor(name: string, root: string) {
    this.path = join(tmpdir(), `pawl-${name}-${hash(root + "\0" + pawlVersion())}.json`);
    let data: Record<string, Entry<T>> = {};
    if (caching) {
      try {
        data = JSON.parse(readFileSync(this.path, "utf8")) as Record<string, Entry<T>>;
      } catch {
        /* no cache yet */
      }
    }
    this.data = data;
  }

  get(file: string, stat: { mtimeMs: number; size: number }, compute: () => T): T {
    const hit = this.data[file];
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.facts;
    const facts = compute();
    this.data[file] = { mtimeMs: stat.mtimeMs, size: stat.size, facts };
    return facts;
  }

  async getAsync(file: string, stat: { mtimeMs: number; size: number }, compute: () => Promise<T>): Promise<T> {
    const hit = this.data[file];
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.facts;
    const facts = await compute();
    this.data[file] = { mtimeMs: stat.mtimeMs, size: stat.size, facts };
    return facts;
  }

  save(): void {
    if (!caching) return;
    try {
      writeFileSync(this.path, JSON.stringify(this.data));
    } catch {
      /* cache is an optimisation only */
    }
  }
}
