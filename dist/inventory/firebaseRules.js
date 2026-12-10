"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.firebaseRules = exports.RTDB_FILE = exports.RULES_FILE = void 0;
exports.accessOf = accessOf;
exports.parseRules = parseRules;
exports.inventoryRulesFile = inventoryRulesFile;
exports.inventoryRtdbFile = inventoryRtdbFile;
const node_path_1 = require("node:path");
const files_1 = require("../files");
const types_1 = require("../types");
/**
 * Firebase security rules: `firestore.rules` and `storage.rules` (Firebase's own rules language,
 * read with a small parser below) and Realtime Database rules (`database.rules.json`).
 * Each `match` block becomes one control recording who may do each operation.
 */
exports.RULES_FILE = /(^|\/)[^/]+\.rules$/;
exports.RTDB_FILE = /(^|\/)[^/]*\.rules\.json$/;
const READ = ["get", "list"];
const WRITE = ["create", "update", "delete"];
const OPS = { read: READ, write: WRITE, get: ["get"], list: ["list"], create: ["create"], update: ["update"], delete: ["delete"] };
const loosest = (a, b) => (types_1.FIREBASE_RANK[a] >= types_1.FIREBASE_RANK[b] ? a : b);
const strictest = (a, b) => (types_1.FIREBASE_RANK[a] <= types_1.FIREBASE_RANK[b] ? a : b);
/** Blank out comments, keeping strings and every offset intact. */
function stripComments(s) {
    let out = "";
    for (let i = 0; i < s.length;) {
        const c = s[i];
        if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < s.length && s[j] !== c)
                j += s[j] === "\\" ? 2 : 1;
            out += s.slice(i, j + 1);
            i = j + 1;
        }
        else if (s.startsWith("//", i)) {
            const end = s.indexOf("\n", i);
            const stop = end === -1 ? s.length : end;
            out += " ".repeat(stop - i);
            i = stop;
        }
        else if (s.startsWith("/*", i)) {
            const end = s.indexOf("*/", i + 2);
            const stop = end === -1 ? s.length : end + 2;
            out += s.slice(i, stop).replace(/[^\n]/g, " ");
            i = stop;
        }
        else {
            out += c;
            i++;
        }
    }
    return out;
}
/** Split `e` on `op` where it is not inside brackets or a string. */
function splitTop(e, op) {
    const parts = [];
    let depth = 0;
    let quote = "";
    let start = 0;
    for (let i = 0; i < e.length; i++) {
        const c = e[i];
        if (quote) {
            if (c === "\\")
                i++;
            else if (c === quote)
                quote = "";
        }
        else if (c === '"' || c === "'")
            quote = c;
        else if (c === "(" || c === "[" || c === "{")
            depth++;
        else if (c === ")" || c === "]" || c === "}")
            depth--;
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
function unwrap(e) {
    let x = e.trim();
    while (x.startsWith("(") && x.endsWith(")")) {
        let depth = 0;
        let wraps = true;
        for (let i = 0; i < x.length - 1; i++) {
            if (x[i] === "(")
                depth++;
            else if (x[i] === ")")
                depth--;
            if (depth === 0) {
                wraps = false;
                break;
            }
        }
        if (!wraps)
            break;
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
function accessOf(expr, fns, depth = 0) {
    if (expr === null)
        return "open"; // `allow read;` with no condition
    const e = unwrap(expr);
    const ors = splitTop(e, "||");
    if (ors.length > 1)
        return ors.map((p) => accessOf(p, fns, depth)).reduce(loosest);
    const ands = splitTop(e, "&&");
    if (ands.length > 1)
        return ands.map((p) => accessOf(p, fns, depth)).reduce(strictest);
    if (e === "true")
        return "open";
    if (e === "false")
        return "closed";
    if (SIGNED_IN.test(e))
        return "signed-in";
    if (TEST_MODE.test(e))
        return "open";
    const call = /^([A-Za-z_]\w*)\s*\(([\s\S]*)\)$/.exec(e);
    const body = call ? fns.get(call[1]) : undefined;
    if (body !== undefined && depth < 8)
        return accessOf(body, fns, depth + 1);
    return "restricted";
}
/** Parse the rules language far enough to know every match path, allow statement and function. */
function parseRules(source, fallback) {
    const s = stripComments(source);
    let i = 0;
    let service = fallback;
    const blocks = new Map();
    const fns = new Map();
    const ws = () => {
        while (i < s.length && /\s/.test(s[i]))
            i++;
    };
    const word = () => {
        ws();
        const m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(s.slice(i, i + 200));
        if (!m)
            return "";
        i += m[0].length;
        return m[0];
    };
    const expect = (c) => {
        ws();
        if (s[i] !== c)
            throw new Error(`expected "${c}" at offset ${i}, found "${s[i] ?? "end of file"}"`);
        i++;
    };
    /** Text up to the first of `stops` outside brackets and strings; leaves `i` on the stop. */
    const until = (stops) => {
        const start = i;
        let depth = 0;
        let quote = "";
        for (; i < s.length; i++) {
            const c = s[i];
            if (quote) {
                if (c === "\\")
                    i++;
                else if (c === quote)
                    quote = "";
            }
            else if (c === '"' || c === "'")
                quote = c;
            else if (depth === 0 && stops.includes(c))
                return s.slice(start, i);
            else if (c === "(" || c === "[" || c === "{")
                depth++;
            else if (c === ")" || c === "]" || c === "}")
                depth--;
        }
        throw new Error(`unexpected end of file looking for ${stops.split("").map((c) => `"${c}"`).join(" or ")}`);
    };
    /** A match path: `/users/{userId}`. A `{` right after `/` is a segment; any other `{` opens the block. */
    const path = () => {
        ws();
        const start = i;
        while (i < s.length && !/\s/.test(s[i])) {
            if (s[i] === "{" && s[i - 1] !== "/")
                break;
            if (s[i] === "{") {
                const close = s.indexOf("}", i);
                if (close === -1)
                    throw new Error("unclosed { in a match path");
                i = close + 1;
            }
            else
                i++;
        }
        return s.slice(start, i);
    };
    const statements = (prefix, topLevel) => {
        for (;;) {
            ws();
            if (i >= s.length) {
                if (topLevel)
                    return;
                throw new Error("a { is never closed");
            }
            if (s[i] === "}") {
                if (topLevel)
                    throw new Error(`unmatched } at offset ${i}`);
                i++;
                return;
            }
            const w = word();
            if (w === "rules_version") {
                until(";");
                expect(";");
            }
            else if (w === "service") {
                const name = until("{").trim();
                if (name.includes("storage"))
                    service = "storage";
                else if (name.includes("firestore"))
                    service = "firestore";
                expect("{");
                statements(prefix, false);
            }
            else if (w === "match") {
                const p = path();
                expect("{");
                statements(prefix + p, false);
            }
            else if (w === "allow") {
                const ops = until(":;").split(",").flatMap((m) => OPS[m.trim()] ?? []);
                let cond = null;
                if (s[i] === ":") {
                    i++;
                    cond = until(";").trim().replace(/^if\b/, "").trim();
                }
                expect(";");
                const key = prefix || "/";
                blocks.set(key, [...(blocks.get(key) ?? []), { ops, cond }]);
            }
            else if (w === "function") {
                const name = word();
                expect("(");
                until(")");
                expect(")");
                expect("{");
                const body = until("}");
                expect("}");
                const ret = /\breturn\b([\s\S]*?);?\s*$/.exec(body.slice(body.lastIndexOf("return")));
                if (name && ret)
                    fns.set(name, (ret[1] ?? "").trim());
            }
            else {
                throw new Error(`unexpected "${w || s[i]}" at offset ${i}`);
            }
        }
    };
    try {
        statements("", true);
    }
    catch (e) {
        return { error: e.message };
    }
    return { service, blocks, fns };
}
/** `/databases/{database}/documents/users/{id}` reads better as `/users/{id}`. */
const shortPath = (p) => p.replace(/^\/databases\/\{[^}]+\}\/documents/, "").replace(/^\/b\/\{[^}]+\}\/o/, "") || "/";
function inventoryRulesFile(file, source) {
    const fallback = /storage/i.test(file) ? "storage" : "firestore";
    const parsed = parseRules(source, fallback);
    if ("error" in parsed)
        return { controls: [], unparsed: [{ file, reason: `could not read the Firebase rules: ${parsed.error}` }] };
    const controls = [];
    const merged = new Map();
    for (const [full, allows] of parsed.blocks) {
        const p = shortPath(full);
        const rule = merged.get(p) ?? { kind: "firebase-rule", id: `${file}#${p}`, file, service: parsed.service, path: p, access: {} };
        for (const a of allows) {
            const level = accessOf(a.cond, parsed.fns);
            for (const op of a.ops)
                rule.access[op] = rule.access[op] ? loosest(rule.access[op], level) : level;
        }
        if (!merged.has(p)) {
            merged.set(p, rule);
            controls.push(rule);
        }
    }
    return { controls, unparsed: [] };
}
/** Realtime Database rules: JSON whose nodes carry ".read" and ".write" (true, false, or an expression). */
function inventoryRtdbFile(file, source) {
    let data;
    try {
        data = JSON.parse(stripComments(source));
    }
    catch (e) {
        return { controls: [], unparsed: [{ file, reason: `could not read the Realtime Database rules: ${e.message}` }] };
    }
    const rules = data?.rules;
    if (!rules || typeof rules !== "object")
        return { controls: [], unparsed: [] };
    const level = (v) => (v === true ? "open" : v === false ? "closed" : typeof v === "string" ? accessOf(v, new Map()) : "restricted");
    const controls = [];
    const walk = (node, p) => {
        const access = {};
        if (".read" in node)
            for (const op of READ)
                access[op] = level(node[".read"]);
        if (".write" in node)
            for (const op of WRITE)
                access[op] = level(node[".write"]);
        if (Object.keys(access).length)
            controls.push({ kind: "firebase-rule", id: `${file}#${p}`, file, service: "database", path: p, access });
        for (const [k, v] of Object.entries(node)) {
            if (!k.startsWith(".") && v && typeof v === "object")
                walk(v, `${p === "/" ? "" : p}/${k}`);
        }
    };
    walk(rules, "/");
    return { controls, unparsed: [] };
}
exports.firebaseRules = {
    name: "firebase-rules",
    handles: (p) => exports.RULES_FILE.test(p) || exports.RTDB_FILE.test(p),
    async scan(root, files) {
        const result = { controls: [], unparsed: [] };
        for (const f of files) {
            let source;
            try {
                source = (0, files_1.readSource)((0, node_path_1.join)(root, f));
            }
            catch {
                continue;
            }
            const r = exports.RTDB_FILE.test(f) ? inventoryRtdbFile(f, source) : exports.RULES_FILE.test(f) ? inventoryRulesFile(f, source) : null;
            if (!r)
                continue;
            result.controls.push(...r.controls);
            result.unparsed.push(...r.unparsed);
        }
        return result;
    },
};
