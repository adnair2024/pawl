"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fastapiRoutes = void 0;
exports.factsForFile = factsForFile;
exports.controlsFromFacts = controlsFromFacts;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const files_1 = require("../files");
const factsCache_1 = require("./factsCache");
const pyShared_1 = require("./pyShared");
const PY_FILE = /\.py$/;
const HTTP = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);
/** Names that mean "this checks who is calling", for dependencies we cannot read (third-party, class instances). */
const GUARD_NAME = /(auth|current_user|get_user|verify|token|permission|require|role|admin|login|session|api_key|apikey|oauth|bearer|jwt|credential|security|guard|protect)/i;
/** `get_user` -> "get_user"; `require_role("admin")` -> "require_role(admin)"; `auth.get_user` -> "get_user". */
function depLabel(arg) {
    if (!arg)
        return null;
    if (arg.kind() === "identifier")
        return arg.text();
    if (arg.kind() === "attribute")
        return (0, pyShared_1.lastSegment)(arg.text());
    if (arg.kind() === "call") {
        const callee = (0, pyShared_1.lastSegment)(arg.field("function")?.text() ?? "");
        const first = (0, pyShared_1.strOf)((0, pyShared_1.positional)(arg)[0]);
        return callee ? (first ? `${callee}(${first})` : callee) : null;
    }
    return null;
}
/** Every `Depends(x)` / `Security(x)` inside `node`: parameters, Annotated types, dependencies=[...]. */
function dependsIn(node) {
    if (!node)
        return [];
    const out = [];
    for (const c of node.findAll({ rule: { kind: "call" } })) {
        const fn = (0, pyShared_1.lastSegment)(c.field("function")?.text() ?? "");
        if (fn !== "Depends" && fn !== "Security")
            continue;
        const label = depLabel((0, pyShared_1.positional)(c)[0]);
        if (label)
            out.push(label);
    }
    return out;
}
/** Type names on parameters (`user: CurrentUser`, `user: deps.CurrentUser`) that could be Annotated aliases. */
function typeRefs(params) {
    const out = [];
    for (const p of params?.children() ?? []) {
        if (p.kind() !== "typed_parameter" && p.kind() !== "typed_default_parameter")
            continue;
        const t = p.field("type")?.children().find((c) => c.isNamed());
        if (t?.kind() === "identifier" || t?.kind() === "attribute")
            out.push((0, pyShared_1.lastSegment)(t.text()));
    }
    return out;
}
const isAnnotated = (n) => (n?.kind() === "subscript" || n?.kind() === "generic_type") && (0, pyShared_1.lastSegment)(n.children().find((c) => c.isNamed())?.text() ?? "") === "Annotated";
function factsForFile(file, source) {
    const parsed = (0, pyShared_1.parsePy)(source);
    if ("error" in parsed)
        return parsed;
    const { root } = parsed;
    const facts = { file, imports: (0, pyShared_1.importsOf)(root), defs: [], classes: [], instances: [], weak: [], middleware: [], vars: [], aliases: [], includes: [], routes: [] };
    for (const fn of root.findAll({ rule: { kind: "function_definition" } })) {
        const name = fn.field("name")?.text();
        const body = fn.field("body");
        if (name && body)
            facts.defs.push({ name, denies: (0, pyShared_1.bodyDenies)(body), deps: dependsIn(fn.field("parameters")), refs: typeRefs(fn.field("parameters")) });
    }
    // `CurrentUser = Annotated[...]`, `CurrentUser: TypeAlias = Annotated[...]` and `type CurrentUser = Annotated[...]`.
    for (const a of root.findAll({ rule: { kind: "assignment" } })) {
        const left = a.field("left");
        if (left?.kind() === "identifier" && isAnnotated(a.field("right")))
            facts.aliases.push({ name: left.text(), deps: dependsIn(a.field("right")) });
    }
    for (const t of root.findAll({ rule: { kind: "type_alias_statement" } })) {
        const [name, value] = t.children().filter((c) => c.kind() === "type");
        if (name && isAnnotated(value?.children().find((c) => c.isNamed())))
            facts.aliases.push({ name: name.text(), deps: dependsIn(value) });
    }
    for (const c of root.findAll({ rule: { kind: "class_definition" } })) {
        const name = c.field("name")?.text();
        const body = c.field("body");
        const call = body?.children().find((d) => d.kind() === "function_definition" && d.field("name")?.text() === "__call__");
        if (name && body)
            facts.classes.push({ name, denies: (0, pyShared_1.bodyDenies)(body), deps: dependsIn(call?.field("parameters")), refs: typeRefs(call?.field("parameters")) });
    }
    for (const a of root.findAll({ rule: { kind: "assignment" } })) {
        const left = a.field("left");
        const right = a.field("right");
        if (left?.kind() !== "identifier" || right?.kind() !== "call")
            continue;
        if ((0, pyShared_1.keyword)(right, "auto_error")?.text() === "False")
            facts.weak.push(left.text());
        const callee = right.field("function");
        if (callee?.kind() === "identifier" || callee?.kind() === "attribute")
            facts.instances.push({ name: left.text(), cls: (0, pyShared_1.lastSegment)(callee.text()) });
        if (!/^(FastAPI|APIRouter)$/.test((0, pyShared_1.lastSegment)(right.field("function")?.text() ?? "")))
            continue;
        facts.vars.push({ name: left.text(), deps: dependsIn((0, pyShared_1.keyword)(right, "dependencies")) });
    }
    for (const call of root.findAll({ rule: { kind: "call" } })) {
        const fn = call.field("function");
        const verb = fn?.kind() === "attribute" ? fn.field("attribute")?.text() : undefined;
        const owner = fn?.field("object");
        if (verb === "add_middleware" && owner?.kind() === "identifier") {
            const cls = (0, pyShared_1.lastSegment)((0, pyShared_1.positional)(call)[0]?.text() ?? "");
            if (cls)
                facts.middleware.push({ receiver: owner.text(), label: `middleware:${cls}`, name: cls, denies: null });
            continue;
        }
        if ((verb === "add_api_route" || verb === "add_api_websocket_route") && owner?.kind() === "identifier") {
            const path = (0, pyShared_1.strOf)((0, pyShared_1.positional)(call)[0]);
            const endpoint = (0, pyShared_1.positional)(call)[1];
            const methods = (0, pyShared_1.keyword)(call, "methods")?.find({ rule: { kind: "string" } });
            const def = endpoint?.kind() === "identifier" ? facts.defs.find((d) => d.name === endpoint.text()) : undefined;
            if (path === null)
                continue;
            facts.routes.push({
                receiver: owner.text(),
                method: verb === "add_api_websocket_route" ? "WS" : ((0, pyShared_1.strOf)(methods ?? null) ?? "GET").toUpperCase(),
                path,
                deps: [...dependsIn((0, pyShared_1.keyword)(call, "dependencies")), ...(def?.deps ?? [])],
                refs: def?.refs ?? [],
                inline: [],
            });
            continue;
        }
        if (verb !== "include_router")
            continue;
        const recv = owner;
        const target = (0, pyShared_1.positional)(call)[0];
        if (recv?.kind() !== "identifier" || !target)
            continue;
        const inc = { receiver: recv.text(), deps: dependsIn((0, pyShared_1.keyword)(call, "dependencies")), ident: null, obj: null, attr: null };
        if (target.kind() === "identifier")
            inc.ident = target.text();
        else if (target.kind() === "attribute" && target.field("object")?.kind() === "identifier") {
            inc.obj = target.field("object")?.text() ?? null;
            inc.attr = target.field("attribute")?.text() ?? null;
        }
        else
            continue;
        facts.includes.push(inc);
    }
    for (const dd of root.findAll({ rule: { kind: "decorated_definition" } })) {
        const fn = dd.children().find((c) => c.kind() === "function_definition");
        if (!fn)
            continue;
        for (const dec of dd.children().filter((c) => c.kind() === "decorator")) {
            const call = dec.children().find((c) => c.kind() === "call");
            const callee = call?.field("function");
            if (!call || callee?.kind() !== "attribute" || callee.field("object")?.kind() !== "identifier")
                continue;
            const verb = callee.field("attribute")?.text() ?? "";
            if (verb === "middleware") {
                const body = fn.field("body");
                const name = fn.field("name")?.text();
                if (body && name)
                    facts.middleware.push({ receiver: callee.field("object")?.text() ?? "", label: `middleware:${name}`, name, denies: (0, pyShared_1.refusesAnonymous)(body) });
                continue;
            }
            if (!HTTP.has(verb) && verb !== "api_route" && verb !== "websocket")
                continue;
            const path = (0, pyShared_1.strOf)((0, pyShared_1.positional)(call)[0]) ?? (0, pyShared_1.strOf)((0, pyShared_1.keyword)(call, "path")) ?? "<dynamic>";
            facts.routes.push({
                receiver: callee.field("object")?.text() ?? "",
                method: verb === "api_route" ? "ANY" : verb === "websocket" ? "WS" : verb.toUpperCase(),
                path,
                deps: [...dependsIn((0, pyShared_1.keyword)(call, "dependencies")), ...dependsIn(fn.field("parameters"))],
                refs: typeRefs(fn.field("parameters")),
                inline: (0, pyShared_1.inlineGuards)(fn.field("body")),
            });
        }
    }
    return facts;
}
function controlsFromFacts(parsed) {
    // A parameter typed with an Annotated alias (`user: CurrentUser`) runs the alias's dependencies,
    // the same as writing `user: User = Depends(get_current_user)`.
    const aliases = new pyShared_1.DefIndex(parsed.map((f) => ({ file: f.file, imports: f.imports, defs: f.aliases.map((a) => ({ name: a.name, denies: false, deps: a.deps })) })));
    const viaAliases = (refs, file) => (refs ?? []).flatMap((r) => aliases.lookup(r, file).flatMap((a) => a.def.deps));
    const all = parsed.map((f) => ({
        ...f,
        defs: f.defs.map((d) => ({ ...d, deps: [...d.deps, ...viaAliases(d.refs, f.file)] })),
        classes: f.classes.map((c) => ({ ...c, deps: [...c.deps, ...viaAliases(c.refs, f.file)] })),
        routes: f.routes.map((r) => ({ ...r, deps: [...r.deps, ...viaAliases(r.refs, f.file)] })),
    }));
    const known = new Set(all.map((f) => f.file));
    const byFile = new Map(all.map((f) => [f.file, f]));
    const index = new pyShared_1.DefIndex(all);
    const weak = new Set(all.flatMap((f) => f.weak));
    const classDenies = new Map(all.flatMap((f) => f.classes.map((c) => [c.name, c.denies])));
    const middlewareGuard = new Map();
    for (const f of all)
        for (const m of f.middleware)
            middlewareGuard.set(m.label, m.denies ?? classDenies.get(m.name) ?? GUARD_NAME.test(m.name));
    const classes = new Map(all.flatMap((f) => f.classes.map((c) => [c.name, { ...c, file: f.file }])));
    const instances = all.flatMap((f) => f.instances.map((i) => ({ ...i, file: f.file })));
    /** A dependency guards if the project's own definition refuses callers (directly or via its own dependencies). */
    const isGuard = (label, file, depth = 0) => {
        if (label.startsWith("middleware:"))
            return middlewareGuard.get(label) ?? false;
        const base = label.split("(")[0] ?? label;
        if (weak.has(base) || /optional/i.test(base))
            return false;
        const found = index.lookup(base, file);
        if (found.length)
            return depth < 4 && found.every((d) => d.def.denies || d.def.deps.some((x) => isGuard(x, d.file, depth + 1)));
        // `Depends(RoleChecker(["admin"]))`, or `allow_admin = RoleChecker(["admin"])` then `Depends(allow_admin)`:
        // the class's own body (usually its __call__) decides, not its name.
        const classGuard = (name) => {
            const c = classes.get(name);
            return c ? depth < 4 && (c.denies || c.deps.some((x) => isGuard(x, c.file, depth + 1))) : null;
        };
        const own = classGuard(base);
        if (own !== null)
            return own;
        const inst = instances.filter((i) => i.name === base && i.file === file)[0] ?? instances.find((i) => i.name === base);
        if (inst)
            return classGuard(inst.cls) ?? (GUARD_NAME.test(base) || GUARD_NAME.test(inst.cls));
        return GUARD_NAME.test(base);
    };
    const edges = all.flatMap((f) => f.includes.flatMap((inc) => {
        const t = (0, pyShared_1.resolveRef)({ file: f.file, imports: f.imports, varNames: f.vars.map((v) => v.name) }, inc, known);
        return t ? [{ from: f.file, receiver: inc.receiver, deps: inc.deps, to: t }] : [];
    }));
    const ownDeps = (file, name) => [
        ...(byFile.get(file)?.vars.find((v) => v.name === name)?.deps ?? []),
        ...(byFile.get(file)?.middleware.filter((m) => m.receiver === name).map((m) => m.label) ?? []),
    ];
    const inherited = (file, name, seen) => {
        const key = `${file}::${name}`;
        if (seen.has(key))
            return [];
        const incoming = edges.filter((e) => e.to.file === file && e.to.name === name);
        if (incoming.length === 0)
            return [];
        // A router included in two places is only protected if every place protects it.
        const per = incoming.map((e) => [...e.deps.filter((d) => isGuard(d, e.from)), ...ownDeps(e.from, e.receiver).filter((d) => isGuard(d, e.from)), ...inherited(e.from, e.receiver, new Set([...seen, key]))]);
        return (per[0] ?? []).filter((g) => per.every((p) => p.includes(g)));
    };
    const controls = [];
    for (const f of all) {
        const used = new Map();
        for (const r of f.routes) {
            const guards = [
                ...inherited(f.file, r.receiver, new Set()),
                ...ownDeps(f.file, r.receiver).filter((d) => isGuard(d, f.file)),
                ...r.deps.filter((d) => isGuard(d, f.file)),
                ...r.inline,
            ];
            const base = `${f.file}#${r.method} ${r.path}`;
            const n = (used.get(base) ?? 0) + 1;
            used.set(base, n);
            controls.push({
                kind: "route-auth",
                id: n === 1 ? base : `${base} #${n}`,
                file: f.file,
                lang: "py",
                framework: "fastapi",
                guards: guards.filter((g, i) => guards.indexOf(g) === i),
            });
        }
    }
    return controls;
}
const mentionsFastapi = (root, file) => {
    try {
        const src = (0, files_1.readSource)((0, node_path_1.join)(root, file));
        return src.includes("fastapi") || src.includes("starlette");
    }
    catch {
        return false;
    }
};
exports.fastapiRoutes = {
    name: "fastapi-routes",
    handles: (p) => PY_FILE.test(p),
    expand(root, files) {
        // Dependencies and routers live in different files from the routes that use them.
        if (!files.some((f) => PY_FILE.test(f) && mentionsFastapi(root, f)))
            return files;
        return [...new Set([...files, ...(0, files_1.listFiles)(root).filter((f) => PY_FILE.test(f) && mentionsFastapi(root, f))])];
    },
    async scan(root, files) {
        const cache = new factsCache_1.FactsCache("fastapi-4", root);
        const result = { controls: [], unparsed: [] };
        const facts = [];
        for (const f of files.filter((p) => PY_FILE.test(p))) {
            let source;
            let st;
            try {
                st = (0, node_fs_1.statSync)((0, node_path_1.join)(root, f));
                source = (0, files_1.readSource)((0, node_path_1.join)(root, f));
            }
            catch {
                continue;
            }
            if (!source.includes("fastapi") && !source.includes("starlette"))
                continue;
            const entry = cache.get(f, st, () => factsForFile(f, source));
            if ("error" in entry)
                result.unparsed.push({ file: f, reason: entry.error });
            else
                facts.push(entry);
        }
        cache.save();
        result.controls = controlsFromFacts(facts);
        return result;
    },
};
