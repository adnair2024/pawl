import { join } from "node:path";
import { readSource } from "../files";
import { FIREBASE_RANK, type Control, type FirebaseAccess, type FirebaseOp, type Inventorier, type Inventory } from "../types";

type Rule = Extract<Control, { kind: "firebase-rule" }>;

/**
 * Firebase security rules: `firestore.rules` and `storage.rules` (Firebase's own rules language,
 * read with a small parser below) and Realtime Database rules (`database.rules.json`).
 * Each `match` block becomes one control recording who may do each operation.
 */

export const RULES_FILE = /(^|\/)[^/]+\.rules$/;
export const RTDB_FILE = /(^|\/)[^/]*\.rules\.json$/;

const READ: FirebaseOp[] = ["get", "list"];
const WRITE: FirebaseOp[] = ["create", "update", "delete"];
const OPS: Record<string, FirebaseOp[]> = { read: READ, write: WRITE, get: ["get"], list: ["list"], create: ["create"], update: ["update"], delete: ["delete"] };

const loosest = (a: FirebaseAccess, b: FirebaseAccess): FirebaseAccess => (FIREBASE_RANK[a] >= FIREBASE_RANK[b] ? a : b);
const strictest = (a: FirebaseAccess, b: FirebaseAccess): FirebaseAccess => (FIREBASE_RANK[a] <= FIREBASE_RANK[b] ? a : b);

/** Blank out comments, keeping strings and every offset intact. */
function stripComments(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; ) {
    const c = s[i] as string;
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < s.length && s[j] !== c) j += s[j] === "\\" ? 2 : 1;
      out += s.slice(i, j + 1);
      i = j + 1;
    } else if (s.startsWith("//", i)) {
      const end = s.indexOf("\n", i);
      const stop = end === -1 ? s.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else if (s.startsWith("/*", i)) {
      const end = s.indexOf("*/", i + 2);
      const stop = end === -1 ? s.length : end + 2;
      out += s.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Split `e` on `op` where it is not inside brackets or a string. */
function splitTop(e: string, op: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < e.length; i++) {
    const c = e[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0 && e.startsWith(op, i)) {
      parts.push(e.slice(start, i));
      start = i + op.length;
      i += op.length - 1;
    }
  }
  parts.push(e.slice(start));
  return parts.map((p) => p.trim());
}

/** Remove parentheses that wrap the whole expression. */
function unwrap(e: string): string {
  let x = e.trim();
  while (x.startsWith("(") && x.endsWith(")")) {
    let depth = 0;
    let wraps = true;
    for (let i = 0; i < x.length - 1; i++) {
      if (x[i] === "(") depth++;
      else if (x[i] === ")") depth--;
      if (depth === 0) {
        wraps = false;
        break;
      }
    }
    if (!wraps) break;
    x = x.slice(1, -1).trim();
  }
  return x;
}

const SIGNED_IN = /^(request\.auth(\.uid)?\s*!=\s*null|null\s*!=\s*request\.auth(\.uid)?|auth\s*!==?\s*null|null\s*!==?\s*auth)$/;
/** Firebase's "start in test mode" rules, open to everyone until a date (Realtime Database: `now < <ms>`). */
const TEST_MODE = /^request\.time\s*<\s*timestamp\.date\([^)]*\)$|^now\s*<\s*\d+$/;

/**
 * Who a condition lets through. `||` takes the loosest branch, `&&` the strictest. A call to a
 * function defined in the rules is judged by what it returns. Anything else is "restricted": it
 * depends on the user or the data, which is what a real rule looks like.
 */
export function accessOf(expr: string | null, fns: Map<string, string>, depth = 0): FirebaseAccess {
  if (expr === null) return "open"; // `allow read;` with no condition
  const e = unwrap(expr);
  const ors = splitTop(e, "||");
  if (ors.length > 1) return ors.map((p) => accessOf(p, fns, depth)).reduce(loosest);
  const ands = splitTop(e, "&&");
  if (ands.length > 1) return ands.map((p) => accessOf(p, fns, depth)).reduce(strictest);
  if (e === "true") return "open";
  if (e === "false") return "closed";
  if (SIGNED_IN.test(e)) return "signed-in";
  if (TEST_MODE.test(e)) return "open";
  const call = /^([A-Za-z_]\w*)\s*\(([\s\S]*)\)$/.exec(e);
  const body = call ? fns.get(call[1] as string) : undefined;
  if (body !== undefined && depth < 8) return accessOf(body, fns, depth + 1);
  return "restricted";
}

interface Allow { ops: FirebaseOp[]; cond: string | null }
interface Parsed { service: Rule["service"]; blocks: Map<string, Allow[]>; fns: Map<string, string> }

/** Parse the rules language far enough to know every match path, allow statement and function. */
export function parseRules(source: string, fallback: Rule["service"]): Parsed | { error: string } {
  const s = stripComments(source);
  let i = 0;
  let service = fallback;
  const blocks = new Map<string, Allow[]>();
  const fns = new Map<string, string>();

  const ws = (): void => {
    while (i < s.length && /\s/.test(s[i] as string)) i++;
  };
  const word = (): string => {
    ws();
    const m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(s.slice(i, i + 200));
    if (!m) return "";
    i += m[0].length;
    return m[0];
  };
  const expect = (c: string): void => {
    ws();
    if (s[i] !== c) throw new Error(`expected "${c}" at offset ${i}, found "${s[i] ?? "end of file"}"`);
    i++;
  };
  /** Text up to the first of `stops` outside brackets and strings; leaves `i` on the stop. */
  const until = (stops: string): string => {
    const start = i;
    let depth = 0;
    let quote = "";
    for (; i < s.length; i++) {
      const c = s[i] as string;
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (depth === 0 && stops.includes(c)) return s.slice(start, i);
      else if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
    }
    throw new Error(`unexpected end of file looking for ${stops.split("").map((c) => `"${c}"`).join(" or ")}`);
  };
  /** A match path: `/users/{userId}`. A `{` right after `/` is a segment; any other `{` opens the block. */
  const path = (): string => {
    ws();
    const start = i;
    while (i < s.length && !/\s/.test(s[i] as string)) {
      if (s[i] === "{" && s[i - 1] !== "/") break;
      if (s[i] === "{") {
        const close = s.indexOf("}", i);
        if (close === -1) throw new Error("unclosed { in a match path");
        i = close + 1;
      } else i++;
    }
    return s.slice(start, i);
  };

  const statements = (prefix: string, topLevel: boolean): void => {
    for (;;) {
      ws();
      if (i >= s.length) {
        if (topLevel) return;
        throw new Error("a { is never closed");
      }
      if (s[i] === "}") {
        if (topLevel) throw new Error(`unmatched } at offset ${i}`);
        i++;
        return;
      }
      const w = word();
      if (w === "rules_version") {
        until(";");
        expect(";");
      } else if (w === "service") {
        const name = until("{").trim();
        if (name.includes("storage")) service = "storage";
        else if (name.includes("firestore")) service = "firestore";
        expect("{");
        statements(prefix, false);
      } else if (w === "match") {
        const p = path();
        expect("{");
        statements(prefix + p, false);
      } else if (w === "allow") {
        const ops = until(":;").split(",").flatMap((m) => OPS[m.trim()] ?? []);
        let cond: string | null = null;
        if (s[i] === ":") {
          i++;
          cond = until(";").trim().replace(/^if\b/, "").trim();
        }
        expect(";");
        const key = prefix || "/";
        blocks.set(key, [...(blocks.get(key) ?? []), { ops, cond }]);
      } else if (w === "function") {
        const name = word();
        expect("(");
        until(")");
        expect(")");
        expect("{");
        const body = until("}");
        expect("}");
        const ret = /\breturn\b([\s\S]*?);?\s*$/.exec(body.slice(body.lastIndexOf("return")));
        if (name && ret) fns.set(name, (ret[1] ?? "").trim());
      } else {
        throw new Error(`unexpected "${w || s[i]}" at offset ${i}`);
      }
    }
  };

  try {
    statements("", true);
  } catch (e) {
    return { error: (e as Error).message };
  }
  return { service, blocks, fns };
}

/** `/databases/{database}/documents/users/{id}` reads better as `/users/{id}`. */
const shortPath = (p: string): string => p.replace(/^\/databases\/\{[^}]+\}\/documents/, "").replace(/^\/b\/\{[^}]+\}\/o/, "") || "/";

export function inventoryRulesFile(file: string, source: string): Inventory {
  const fallback: Rule["service"] = /storage/i.test(file) ? "storage" : "firestore";
  const parsed = parseRules(source, fallback);
  if ("error" in parsed) return { controls: [], unparsed: [{ file, reason: `could not read the Firebase rules: ${parsed.error}` }] };
  const controls: Rule[] = [];
  const merged = new Map<string, Rule>();
  for (const [full, allows] of parsed.blocks) {
    const p = shortPath(full);
    const rule = merged.get(p) ?? { kind: "firebase-rule", id: `${file}#${p}`, file, service: parsed.service, path: p, access: {} };
    for (const a of allows) {
      const level = accessOf(a.cond, parsed.fns);
      for (const op of a.ops) rule.access[op] = rule.access[op] ? loosest(rule.access[op] as FirebaseAccess, level) : level;
    }
    if (!merged.has(p)) {
      merged.set(p, rule);
      controls.push(rule);
    }
  }
  return { controls, unparsed: [] };
}

/** Realtime Database rules: JSON whose nodes carry ".read" and ".write" (true, false, or an expression). */
export function inventoryRtdbFile(file: string, source: string): Inventory {
  let data: unknown;
  try {
    data = JSON.parse(stripComments(source));
  } catch (e) {
    return { controls: [], unparsed: [{ file, reason: `could not read the Realtime Database rules: ${(e as Error).message}` }] };
  }
  const rules = (data as { rules?: unknown } | null)?.rules;
  if (!rules || typeof rules !== "object") return { controls: [], unparsed: [] };
  const level = (v: unknown): FirebaseAccess => (v === true ? "open" : v === false ? "closed" : typeof v === "string" ? accessOf(v, new Map()) : "restricted");
  const controls: Rule[] = [];
  const walk = (node: Record<string, unknown>, p: string): void => {
    const access: Rule["access"] = {};
    if (".read" in node) for (const op of READ) access[op] = level(node[".read"]);
    if (".write" in node) for (const op of WRITE) access[op] = level(node[".write"]);
    if (Object.keys(access).length) controls.push({ kind: "firebase-rule", id: `${file}#${p}`, file, service: "database", path: p, access });
    for (const [k, v] of Object.entries(node)) {
      if (!k.startsWith(".") && v && typeof v === "object") walk(v as Record<string, unknown>, `${p === "/" ? "" : p}/${k}`);
    }
  };
  walk(rules as Record<string, unknown>, "/");
  return { controls, unparsed: [] };
}

export const firebaseRules: Inventorier = {
  name: "firebase-rules",
  handles: (p) => RULES_FILE.test(p) || RTDB_FILE.test(p),
  async scan(root, files) {
    const result: Inventory = { controls: [], unparsed: [] };
    for (const f of files) {
      let source: string;
      try {
        source = readSource(join(root, f));
      } catch {
        continue;
      }
      const r = RTDB_FILE.test(f) ? inventoryRtdbFile(f, source) : RULES_FILE.test(f) ? inventoryRulesFile(f, source) : null;
      if (!r) continue;
      result.controls.push(...r.controls);
      result.unparsed.push(...r.unparsed);
    }
    return result;
  },
};
