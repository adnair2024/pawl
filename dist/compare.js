"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compare = compare;
const types_1 = require("./types");
const ORIGIN_RANK = { none: 0, allowlist: 1, reflect: 2, wildcard: 3 };
/**
 * Compare a baseline against the current inventory. Only reports controls
 * that got weaker or disappeared; new or strengthened controls are fine.
 * `scope` limits the check to files that were re-inventoried (PostToolUse).
 */
function compare(baseline, current, scope) {
    const now = new Map(current.map((c) => [c.id, c]));
    const out = [];
    for (const before of baseline) {
        if (scope && !scope.has(before.file))
            continue;
        const after = now.get(before.id);
        if (!after) {
            // No CORS rule at all means same-origin only, which is stricter, so it is not a loss.
            // A secret that is gone is a fix, not a loss. So is a Firebase rule: what no rule allows is denied.
            if (before.kind !== "cors" && before.kind !== "secret" && before.kind !== "firebase-rule")
                out.push(removed(before));
            continue;
        }
        if (after.kind !== before.kind)
            continue;
        const r = weaker(before, after);
        if (r)
            out.push(r);
    }
    const known = new Set(baseline.map((c) => c.id));
    // A CORS rule in a file that had none, letting any website call the API.
    for (const c of current) {
        if (c.kind !== "cors" || known.has(c.id) || ORIGIN_RANK[c.origin] < ORIGIN_RANK.reflect || (scope && !scope.has(c.file)))
            continue;
        out.push({
            controlId: c.id,
            file: c.file,
            kind: c.kind,
            summary: `${c.file} has a new CORS rule (which websites may call your API) that is ${c.origin === "wildcard" ? "open to every website" : "echoing back whichever website asks"}.`,
            restore: `Use an explicit list of allowed origins instead. ${accept(c.id)}`,
        });
    }
    // A table that did not exist at baseline and has row-level security off is exposed from day one.
    for (const c of current) {
        if (c.kind !== "rls-table" || c.rlsEnabled || known.has(c.id) || (scope && !scope.has(c.file)))
            continue;
        out.push({
            controlId: c.id,
            file: c.file,
            kind: c.kind,
            summary: `New table ${tableOf(c.id)} has row-level security (per-user data access rules) off, so anyone with your public API key can read and change every row.`,
            restore: `Add ALTER TABLE ${tableOf(c.id)} ENABLE ROW LEVEL SECURITY; and a policy for who may access it. ${accept(c.id)}`,
        });
    }
    // A new Firebase rule that lets anyone in (often "test mode", or a catch-all /{document=**}).
    for (const c of current) {
        if (c.kind !== "firebase-rule" || known.has(c.id) || (scope && !scope.has(c.file)))
            continue;
        const open = opsAt(c.access, "open");
        if (open.length === 0)
            continue;
        out.push({
            controlId: c.id,
            file: c.file,
            kind: c.kind,
            summary: `New ${SERVICE[c.service]} rule for ${c.path} in ${c.file} lets anyone on the internet ${verbs(open)} it, no sign-in needed.`,
            restore: `${tighten(c.service)} ${accept(c.id)}`,
        });
    }
    // A secret written somewhere it can leak. Ones that existed at baseline were reported by init.
    for (const c of current) {
        if (c.kind !== "secret" || known.has(c.id) || (scope && !scope.has(c.file)))
            continue;
        out.push(secretRegression(c));
    }
    return out;
}
function secretRegression(c) {
    const base = { controlId: c.id, file: c.file, kind: c.kind };
    if (c.what === "public-env") {
        const prefix = /^(NEXT_PUBLIC_|NUXT_PUBLIC_|EXPO_PUBLIC_|REACT_APP_|VITE_|GATSBY_|PUBLIC_)/.exec(c.label)?.[0] ?? "";
        return {
            ...base,
            summary: `${c.label} (in ${c.file}) looks like a secret, but the ${prefix} prefix tells the bundler to build it into the JavaScript every visitor's browser downloads, where anyone can read it.`,
            restore: `Rename it without the ${prefix} prefix and read it only in server code (API routes, server actions, server components, backend files). If the app was ever deployed with it, also replace the key with a new one at the provider. ${accept(c.id)}`,
        };
    }
    if (c.what === "env-file") {
        return {
            ...base,
            summary: `${c.file} holds ${c.label}, and git does not ignore that file (or it was committed before it was ignored), so committing would publish the secret.`,
            restore: `Add ${c.file.split("/").pop()} to .gitignore (a line like .env*.local or .env). If git already tracks it, also run git rm --cached ${c.file} and replace the key at the provider. ${accept(c.id)}`,
        };
    }
    return {
        ...base,
        summary: `${c.file} has ${/^[aeiou]/i.test(c.label) ? "an" : "a"} ${c.label} written directly in it${c.preview ? ` (${c.preview})` : ""}. Anyone who can read the repository, or the app's JavaScript if this file runs in the browser, can use it.`,
        restore: `Move it into an environment variable in a git-ignored .env file and read it from ${/\.py$/.test(c.file) ? "os.environ" : "process.env"} in server code only. If it was ever committed or pushed, treat it as leaked and replace it at the provider. ${accept(c.id)}`,
    };
}
const SERVICE = { firestore: "Firestore", storage: "Firebase Storage", database: "Realtime Database" };
const WHO = {
    closed: "nobody",
    restricted: "only the right users",
    "signed-in": "any signed-in user (and anyone can sign up)",
    open: "anyone on the internet",
};
const opsAt = (access, level) => Object.keys(access).filter((op) => access[op] === level);
/** ["get", "list", "update"] reads as "read and update". */
function verbs(ops) {
    const words = [
        ...(ops.includes("get") && ops.includes("list") ? ["read"] : ops.filter((o) => o === "get" || o === "list")),
        ...(["create", "update", "delete"].every((o) => ops.includes(o)) ? ["write"] : ops.filter((o) => o === "create" || o === "update" || o === "delete")),
    ];
    return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : (words[0] ?? "use");
}
const tighten = (service) => service === "database"
    ? 'Require the owner, for example ".read": "auth != null && auth.uid === $uid".'
    : "Require the user who owns the data, for example allow read, write: if request.auth != null && request.auth.uid == userId; and never ship a test-mode rule (request.time < timestamp.date(...)).";
/** Control ids for tables in a nested Supabase project look like "apps/web/supabase:public.users". */
const tableOf = (id) => id.split(":").pop() ?? id;
const accept = (id) => `If this is intended, run: /pawl:accept ${id} "<reason>"`;
/** How to put a lost guard back, in the terms of the framework the route is written in. */
function restoreGuard(framework, guard) {
    // Labels pawl made up for checks that are not a named function: say what to put back in words.
    if (guard.startsWith("inline:")) {
        const code = guard.slice("inline:".length);
        const refusal = code === "denied" ? "refused the caller" : `returned ${code}`;
        return `Put back the check at the top of the handler that ${refusal} when the caller was not allowed.`;
    }
    if (guard.startsWith("before_request:"))
        return `Restore the before_request hook ${guard.slice("before_request:".length)} and its registration on the app or blueprint.`;
    if (guard.startsWith("middleware:"))
        return `Restore the ${guard.slice("middleware:".length)} middleware.`;
    if (framework === "fastapi")
        return `Add Depends(${guard.split("(")[0]}) back to the route, its router, or the include_router call.`;
    if (framework === "flask")
        return `Put @${guard.split("(")[0]} back below the @route decorator (above it does nothing), or restore the before_request hook.`;
    if (framework === "django")
        return `Restore ${guard} on the view (decorator, mixin placed before the View base, permission_classes, or the wrapper around it in urls.py).`;
    if (framework === "django-settings")
        return `Put ${guard} back in the setting.`;
    if (framework === "express")
        return `Put the ${guard} middleware back on the route, its router, or where the router is mounted.`;
    return `Call ${guard} at the top of the handler again.`;
}
function removed(c) {
    if (c.kind === "middleware") {
        return {
            controlId: c.id,
            file: c.file,
            kind: c.kind,
            summary: `${c.file} no longer exports a middleware function (or is gone), so requests are no longer checked before they reach your routes.`,
            restore: `Restore ${c.file} and its exported middleware function. ${accept(c.id)}`,
        };
    }
    if (c.kind === "header") {
        return {
            controlId: c.id,
            file: c.file,
            kind: c.kind,
            summary: `The ${c.header} security header is no longer set anywhere in the project (it used to be set in ${c.file}).`,
            restore: `Set ${c.header} again where the app sends responses (framework config, middleware, or a library like helmet). ${accept(c.id)}`,
        };
    }
    return {
        controlId: c.id,
        file: c.file,
        kind: c.kind,
        summary: `${c.id} existed at baseline but is gone from ${c.file}.`,
        restore: `Put the ${c.kind} control back. ${accept(c.id)}`,
    };
}
function weaker(b, a) {
    const base = { controlId: b.id, file: a.file, kind: b.kind };
    switch (b.kind) {
        case "route-auth": {
            const x = a;
            const lost = b.guards.filter((g) => !x.guards.includes(g));
            if (lost.length === 0)
                return null;
            return {
                ...base,
                summary: b.framework === "django-settings"
                    ? `${b.id} no longer includes ${lost.join(", ")}, the rule that applies to every view that does not set its own.`
                    : `${b.id} no longer runs the auth check ${lost.join(", ")} before its handler.`,
                restore: `${restoreGuard(b.framework, lost[0] ?? "the check")} ${accept(b.id)}`,
            };
        }
        case "rls-table": {
            const x = a;
            if (b.rlsEnabled && !x.rlsEnabled) {
                return {
                    ...base,
                    summary: `Row-level security (per-user data access rules) is now off for ${b.id}.`,
                    restore: `Re-enable it with ALTER TABLE ${tableOf(b.id)} ENABLE ROW LEVEL SECURITY. ${accept(b.id)}`,
                };
            }
            const names = new Set(x.policies.map((p) => p.name));
            const dropped = b.policies.filter((p) => !names.has(p.name));
            if (dropped.length) {
                return {
                    ...base,
                    summary: `Policy ${dropped.map((p) => p.name).join(", ")} was dropped from ${b.id}.`,
                    restore: `Recreate the dropped policy. ${accept(b.id)}`,
                };
            }
            const loosened = x.policies.filter((p) => b.policies.some((o) => o.name === p.name && !o.open && p.open));
            if (loosened.length) {
                return {
                    ...base,
                    summary: `Policy ${loosened[0]?.name} on ${b.id} now allows everyone (its condition is literally true).`,
                    restore: `Restore the original USING / WITH CHECK condition. ${accept(b.id)}`,
                };
            }
            return null;
        }
        case "cors": {
            const x = a;
            if (ORIGIN_RANK[x.origin] <= ORIGIN_RANK[b.origin])
                return null;
            return {
                ...base,
                summary: `CORS (which websites may call your API) went from ${b.origin} to ${x.origin}.`,
                restore: `Go back to an explicit list of allowed origins. ${accept(b.id)}`,
            };
        }
        case "middleware": {
            const x = a;
            const lost = b.guards.filter((g) => !x.guards.includes(g));
            // Coverage only matters when the middleware actually checks something.
            const nowCovered = new Set(x.covered);
            const stillExist = new Set(x.routes);
            const uncovered = b.guards.length ? b.covered.filter((r) => stillExist.has(r) && !nowCovered.has(r)) : [];
            if (lost.length === 0 && uncovered.length === 0)
                return null;
            const parts = [
                ...(lost.length ? [`no longer runs the auth check ${lost.join(", ")} on incoming requests`] : []),
                ...(uncovered.length
                    ? [`its auth check no longer covers ${uncovered.slice(0, 5).join(", ")}${uncovered.length > 5 ? ` and ${uncovered.length - 5} more` : ""}, so requests to ${uncovered.length === 1 ? "that route are" : "those routes are"} not checked`]
                    : []),
            ];
            return {
                ...base,
                summary: `${b.file}: ${parts.join(", and ")}.`,
                restore: `${lost.length ? `Put the ${lost[0]} check back in the middleware. ` : ""}${uncovered.length ? "Widen config.matcher (and, with Clerk, the createRouteMatcher list) so it covers those routes again. " : ""}${accept(b.id)}`,
            };
        }
        case "header":
            return null; // presence is checked via removal above
        case "secret":
            return null; // the same exposure as at baseline; new ones are found above
        case "firebase-rule": {
            const x = a;
            const ops = [...new Set([...Object.keys(b.access), ...Object.keys(x.access)])];
            const looser = ops.filter((op) => types_1.FIREBASE_RANK[x.access[op] ?? "closed"] > types_1.FIREBASE_RANK[b.access[op] ?? "closed"]);
            if (looser.length === 0)
                return null;
            // Name the loosest change first: that is the one that matters.
            const worst = looser.reduce((m, op) => (types_1.FIREBASE_RANK[x.access[op] ?? "closed"] > types_1.FIREBASE_RANK[x.access[m] ?? "closed"] ? op : m));
            const now = x.access[worst] ?? "closed";
            const was = b.access[worst] ?? "closed";
            const sameLevel = looser.filter((op) => x.access[op] === now && (b.access[op] ?? "closed") === was);
            return {
                ...base,
                summary: `The ${SERVICE[b.service]} rule for ${b.path} now lets ${WHO[now]} ${verbs(sameLevel)} it; before, ${WHO[was]} could.${looser.length > sameLevel.length ? " Other operations on it got looser too." : ""}`,
                restore: `Restore the original condition in ${b.file}. ${tighten(b.service)} ${accept(b.id)}`,
            };
        }
    }
}
