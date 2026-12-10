"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_fs_1 = require("node:fs");
const audit_1 = require("./audit");
const baseline_1 = require("./baseline");
const check_1 = require("./check");
const guard_1 = require("./guard");
const inventory_1 = require("./inventory");
const frameworks_1 = require("./frameworks");
const ledger_1 = require("./ledger");
const report_1 = require("./report");
function readHookInput() {
    try {
        return JSON.parse((0, node_fs_1.readFileSync)(0, "utf8"));
    }
    catch {
        return {};
    }
}
/** A warning the user sees, without blocking anything. */
const warn = (message) => {
    process.stdout.write(JSON.stringify({ systemMessage: `pawl: ${message}` }) + "\n");
};
/** Plain-language line about what the Next.js middleware checks and which routes it skips. */
function middlewareNotes(controls) {
    return controls.flatMap((c) => {
        if (c.kind !== "middleware")
            return [];
        if (c.guards.length === 0)
            return [`${c.file} runs but does not check who is calling, so it protects nothing by itself.`];
        const skipped = c.routes.filter((r) => !c.covered.includes(r));
        const base = `${c.file} checks ${c.guards.join(", ")} on ${c.covered.length} of ${c.routes.length} routes.`;
        return [skipped.length ? `${base} It skips: ${skipped.slice(0, 8).join(", ")}${skipped.length > 8 ? ` and ${skipped.length - 8} more` : ""}.` : base];
    });
}
const COMMIT = /\bgit\b[^|;&\n]*\bcommit\b/;
const ACCEPT_PROMPT = /^\s*\/pawl:accept(?:\s+(\S+))?(?:\s+([\s\S]*?))?\s*$/;
/**
 * `/pawl:accept` is handled here, on the raw text the user typed, so quotes, `$` and
 * backticks in the reason never pass through a shell. Only a real user prompt reaches this
 * hook, which is what makes accepting a human-only action.
 */
async function acceptPrompt(root, prompt) {
    const m = ACCEPT_PROMPT.exec(prompt);
    if (!m)
        return 0;
    const [, id, reason] = m;
    const r = id && reason ? await (0, check_1.accept)(root, id, reason) : null;
    const message = r
        ? r.ok
            ? `accepted ${r.controlId}. The baseline was lowered and the reason was logged.`
            : `nothing accepted. ${r.error}`
        : 'nothing accepted. Usage: /pawl:accept <control-id> <reason>';
    process.stdout.write(JSON.stringify({
        systemMessage: `pawl: ${message}`,
        hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: `pawl accept result: ${message}` },
    }) + "\n");
    return 0;
}
async function hook(kind) {
    const input = readHookInput();
    const root = (0, check_1.findRoot)(input.cwd ?? process.cwd());
    if (kind === "prompt")
        return acceptPrompt(root, input.prompt ?? "");
    const file = input.tool_input?.file_path ? (0, check_1.toRelative)(root, input.tool_input.file_path) : undefined;
    if (kind === "guard") {
        const reason = (0, guard_1.guardReason)(input.tool_name, input.tool_input ?? {});
        if (reason)
            process.stderr.write(reason + "\n");
        return reason ? 2 : 0;
    }
    if (kind === "post-tool" && file && !file.startsWith("..") && !/^\.pawl(\/|$)/.test(file)) {
        (0, audit_1.recordEdit)(root, input.tool_name ?? "Edit", file, input.tool_input ?? {}, input.session_id);
    }
    if (kind === "post-tool" && (!file || file.startsWith("..") || !(0, inventory_1.isTracked)(file)))
        return 0;
    if (kind === "pre-commit" && !COMMIT.test(input.tool_input?.command ?? ""))
        return 0;
    if (kind === "stop" && input.stop_hook_active)
        return 0;
    const loaded = (0, baseline_1.readBaseline)(root);
    if (!loaded.ok) {
        warn(`not checking this project (${loaded.reason}). ${loaded.detail}`);
        return 0;
    }
    if (kind === "pre-commit" && loaded.baseline.controls.length === 0) {
        warn("the baseline has no controls, so nothing is being protected. If this project has routes, policies or headers, run /pawl:init again.");
        return 0;
    }
    const result = await (0, check_1.check)(root, loaded.baseline, kind === "post-tool" && file ? [file] : undefined);
    const regressions = kind === "post-tool" ? result.regressions.filter((r) => !r.summary.includes("syntax error")) : result.regressions;
    if (kind === "pre-commit") {
        const lowered = (0, guard_1.unexplainedBaselineChanges)(root);
        if (lowered.length) {
            process.stderr.write(`pawl: commit blocked. The security baseline (.pawl/baseline.json) was lowered for ${lowered.join(", ")} without an accepted reason.\n` +
                'Restore .pawl/ with `git checkout .pawl`, or ask the user to run /pawl:accept <control-id> "<reason>".\n');
            return 2;
        }
    }
    // New unprotected routes are advice: never part of a commit block.
    const notices = kind === "pre-commit" ? [] : result.notices;
    if (regressions.length === 0) {
        if (kind === "stop") {
            // Adopting the new routes here is what makes the notice below a one-time question.
            (0, baseline_1.writeBaseline)(root, (0, check_1.ratchet)(loaded.baseline, result.current.controls, new Set()));
            if (notices.length) {
                process.stderr.write((0, report_1.formatNotices)(notices, true) + "\n");
                return 2;
            }
        }
        if (kind === "post-tool" && notices.length) {
            const additionalContext = (0, report_1.formatNotices)(notices, false);
            process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } }) + "\n");
        }
        return 0;
    }
    const extra = notices.length ? "\n\n" + (0, report_1.formatNotices)(notices, false) : "";
    if (kind === "post-tool") {
        const additionalContext = (0, report_1.formatRegressions)(regressions, "this edit weakened a security protection.") + extra;
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } }) + "\n");
        return 0;
    }
    const intro = kind === "stop" ? "security protections are weaker than the baseline." : "commit blocked, a security protection was weakened.";
    process.stderr.write((0, report_1.formatRegressions)(regressions, intro) + extra + "\n");
    return 2;
}
/** One line per exposed secret, for init and status. */
function secretLines(controls) {
    return controls.flatMap((c) => {
        if (c.kind !== "secret")
            return [];
        if (c.what === "public-env")
            return [`${c.label} (in ${c.file}): a secret-looking name with a browser-public prefix`];
        if (c.what === "env-file")
            return [`${c.label} in ${c.file}: that file is not ignored by git`];
        return [`${c.label} written into ${c.file}${c.preview ? ` (${c.preview})` : ""}`];
    });
}
async function status(root) {
    const loaded = (0, baseline_1.readBaseline)(root);
    if (!loaded.ok) {
        console.log(`pawl: ${loaded.detail}`);
        return;
    }
    const { baseline } = loaded;
    const counts = new Map();
    for (const c of baseline.controls)
        counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1);
    console.log(`Tracked controls: ${baseline.controls.length}`);
    for (const [k, n] of counts)
        console.log(`  ${k}: ${n}`);
    for (const line of middlewareNotes(baseline.controls))
        console.log(`Middleware: ${line}`);
    const headerNames = baseline.controls.flatMap((c) => (c.kind === "header" ? [c.header] : []));
    if (headerNames.length)
        console.log(`Security headers: ${headerNames.join(", ")}`);
    const openCors = baseline.controls.filter((c) => c.kind === "cors" && (c.origin === "wildcard" || c.origin === "reflect"));
    if (openCors.length)
        console.log(`CORS open to any website: ${openCors.map((c) => c.file).join(", ")}`);
    const rlsOff = baseline.controls.filter((c) => c.kind === "rls-table" && !c.rlsEnabled);
    if (rlsOff.length)
        console.log(`Tables with row-level security off: ${rlsOff.map((c) => c.id).join(", ")}`);
    const unprotected = baseline.controls.filter((c) => c.kind === "route-auth" && c.guards.length === 0);
    if (unprotected.length)
        console.log(`Routes with no auth check: ${unprotected.map((c) => c.id).join(", ")}`);
    const { regressions, notices, unparsed, current } = await (0, check_1.check)(root, baseline);
    const exposed = secretLines(current.controls);
    if (exposed.length)
        console.log(`Secrets that could leak:\n${exposed.map((l) => `  - ${l}`).join("\n")}`);
    console.log(regressions.length ? `\nPending regressions (${regressions.length}):` : "\nNo pending regressions.");
    console.log(regressions.map((r) => `- ${r.controlId}: ${r.summary}`).join("\n"));
    if (notices.length)
        console.log(`\nNew routes without an auth check (${notices.length}):\n${notices.map((n) => `- ${n.summary}`).join("\n")}`);
    if (unparsed.length)
        console.log(`\nCould not parse: ${unparsed.map((u) => u.file).join(", ")}`);
    const ledger = (0, ledger_1.readLedger)(root, 5);
    if (ledger.length)
        console.log("\nRecent accepted changes:\n" + ledger.map((l) => `- ${l.timestamp} ${l.controlId}: ${l.reason}`).join("\n"));
}
/** `pawl log [count]` shows recent changes; `pawl log sync` backfills from git history. */
function log(root, args) {
    if (args[0] === "sync") {
        const flag = args.indexOf("--since");
        const since = flag === -1 ? undefined : args.slice(flag + 1).join(" ").trim();
        if (flag !== -1 ? !since || args.slice(1, flag).length > 0 : args.length > 1) {
            console.error('usage: pawl log sync [--since <date>]   (for example --since 2026-01-01 or --since "2 weeks ago")');
            return 1;
        }
        const r = (0, audit_1.syncFromGit)(root, since);
        if (!r.ok) {
            console.error(`pawl: ${r.error}`);
            return 1;
        }
        console.log(`pawl: logged ${r.added} new commit(s) from git (${r.alreadyLogged} already in the audit log).`);
        return 0;
    }
    const count = Number(args[0] ?? 20);
    if (!Number.isInteger(count) || count < 1) {
        console.error("usage: pawl log [count] | pawl log sync [--since <date>]");
        return 1;
    }
    const entries = (0, audit_1.readAudit)(root);
    if (entries.length === 0) {
        console.log("pawl: the audit log is empty. Edits are logged as Claude makes them; run `pawl log sync` to add past commits.");
        return 0;
    }
    console.log(entries.slice(-count).map(audit_1.formatEntry).join("\n"));
    return 0;
}
async function main(argv) {
    const [cmd, ...rest] = argv;
    const root = (0, check_1.findRoot)(process.cwd());
    switch (cmd) {
        case "hook":
            return hook(rest[0] ?? "");
        case "init": {
            const b = await (0, check_1.init)(root);
            console.log(`pawl: baseline written to .pawl/baseline.json with ${b.controls.length} controls.`);
            const found = (0, frameworks_1.detectFrameworks)(root);
            const perFramework = new Map();
            for (const c of b.controls)
                if (c.kind === "route-auth")
                    perFramework.set(c.framework, (perFramework.get(c.framework) ?? 0) + 1);
            if (perFramework.size)
                console.log(`Routes by framework: ${[...perFramework].map(([f, n]) => `${f} ${n}`).join(", ")}`);
            if (found.supported.length && b.controls.length === 0) {
                console.log(`Warning: ${found.supported.join(", ")} detected but no controls were found. Check that routes live where pawl looks (Next.js: app/**/route.ts; Express, FastAPI, Flask and Django: files that import the framework).`);
            }
            if (found.unsupported.length) {
                console.log(`Not covered yet: ${found.unsupported.join(", ")}. pawl cannot see or protect routes written with these.`);
            }
            const open = b.controls.filter((c) => c.kind === "rls-table" && !c.rlsEnabled).map((c) => c.id);
            if (open.length) {
                console.log(`Warning: row-level security (per-user data access rules) is OFF for ${open.length} table(s): ${open.join(", ")}. Anyone with your public API key can read and change every row in them. pawl records this as the starting point and will not block it, but you probably want to turn it on.`);
            }
            const openCors = b.controls.filter((c) => c.kind === "cors" && (c.origin === "wildcard" || c.origin === "reflect"));
            if (openCors.length) {
                console.log(`Warning: CORS (which websites may call your API) lets ANY website through in: ${openCors.map((c) => `${c.file} (${c.kind === "cors" ? c.origin : ""})`).join(", ")}. pawl records this as the starting point and will not block it, but if the API uses cookies or logins you probably want an explicit list of origins.`);
            }
            const exposed = secretLines(b.controls);
            if (exposed.length) {
                console.log(`Warning: ${exposed.length} secret(s) could leak:\n${exposed.map((l) => `  - ${l}`).join("\n")}\npawl records these as the starting point and will not block them, but each one should move to a git-ignored .env file and be read only by server code. A key that was ever committed or pushed should be replaced at the provider.`);
            }
            const routes = b.controls.filter((c) => c.kind === "route-auth" && c.framework !== "django-settings");
            const unguarded = routes.filter((c) => c.kind === "route-auth" && c.guards.length === 0);
            if (unguarded.length)
                console.log(`Routes with no auth check of their own: ${unguarded.length} of ${routes.length}. That is fine for public pages and webhooks; /pawl:status lists them.`);
            for (const line of middlewareNotes(b.controls))
                console.log(`Middleware: ${line}`);
            const headerNames = b.controls.flatMap((c) => (c.kind === "header" ? [c.header] : []));
            if (headerNames.length)
                console.log(`Security headers found: ${headerNames.join(", ")}`);
            for (const p of b.partial ?? [])
                console.log(`Not fully analyzed: ${p.file} (${p.reason}). pawl cannot confirm what it does to row-level security.`);
            if (b.unparsed.length)
                console.log(`Could not parse (not treated as safe): ${b.unparsed.map((u) => u.file).join(", ")}`);
            return 0;
        }
        case "status":
            await status(root);
            return 0;
        case "accept": {
            const [id, ...reason] = rest;
            if (!id) {
                console.error('usage: pawl accept <control-id> "<reason>"');
                return 1;
            }
            const r = await (0, check_1.accept)(root, id, reason.join(" "));
            console.log(r.ok ? `pawl: accepted ${r.controlId}; baseline updated and logged.` : `pawl: ${r.error}`);
            return r.ok ? 0 : 1;
        }
        case "log":
            return log(root, rest);
        default:
            console.error("usage: pawl <init|status|accept|log|hook>");
            return 1;
    }
}
main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    // Fail open: a bug in pawl must never stop the user's session.
    if (process.argv[2] === "hook") {
        warn(`internal error, skipping this check: ${String(err)}`);
        process.exit(0);
    }
    console.error(`pawl: ${String(err)}`);
    process.exit(1);
});
