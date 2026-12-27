"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const audit_1 = require("./audit");
const baseline_1 = require("./baseline");
const check_1 = require("./check");
const guard_1 = require("./guard");
const gitHook_1 = require("./gitHook");
const config_1 = require("./config");
const inventory_1 = require("./inventory");
const frameworks_1 = require("./frameworks");
const ledger_1 = require("./ledger");
const report_1 = require("./report");
const staged_1 = require("./staged");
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
    if (kind === "session-start")
        return sessionStart(root);
    const file = input.tool_input?.file_path ? (0, check_1.toRelative)(root, input.tool_input.file_path) : undefined;
    if (kind === "guard") {
        const reason = (0, guard_1.guardReason)(input.tool_name, input.tool_input ?? {}, root);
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
    const source = kind === "pre-commit" ? (0, staged_1.commitSource)(input.tool_input?.command ?? "") : "worktree";
    const staged = source === "worktree" ? null : await (0, staged_1.checkStaged)(root, loaded.baseline);
    // If git cannot show the index, the files on disk are the next best thing.
    const result = source === "index" && staged ? staged : await (0, check_1.check)(root, loaded.baseline, kind === "post-tool" && file ? [file] : undefined);
    const onDisk = new Set(result.regressions.map((r) => r.controlId));
    const stagedOnly = source === "both" && staged ? staged.regressions.filter((r) => !onDisk.has(r.controlId)) : [];
    result.regressions.push(...stagedOnly);
    const regressions = kind === "post-tool" ? result.regressions.filter((r) => !r.summary.includes("syntax error")) : result.regressions;
    if (kind === "pre-commit") {
        const lowered = (0, guard_1.unexplainedBaselineChanges)(root);
        if (lowered.length) {
            process.stderr.write(`pawl: commit blocked. The security baseline (.pawl/baseline.json) was lowered for ${lowered.join(", ")} without an accepted reason.\n` +
                'Ask the user to restore it by typing `! git checkout HEAD -- .pawl`, or, if the change is intended, to run /pawl:accept <control-id> "<reason>".\n');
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
    const note = stagedOnly.length || (source === "index" && staged)
        ? "\n\nThis check read the files staged for commit. After restoring, stage the fix with `git add <file>` as its own command, then commit."
        : "";
    process.stderr.write((0, report_1.formatRegressions)(regressions, intro) + extra + note + "\n");
    return 2;
}
/** Firebase rules that let more than the right users in, worst first, for init and status. */
function firebaseLines(controls) {
    const label = { firestore: "Firestore", storage: "Storage", database: "Realtime Database" };
    return controls.flatMap((c) => {
        if (c.kind !== "firebase-rule")
            return [];
        const levels = Object.values(c.access);
        if (levels.includes("open"))
            return [`${label[c.service]} ${c.path} (${c.file}): anyone on the internet, no sign-in needed`];
        if (levels.includes("signed-in"))
            return [`${label[c.service]} ${c.path} (${c.file}): any signed-in user, and anyone can sign up`];
        return [];
    }).sort((a, b) => Number(b.includes("anyone on the internet")) - Number(a.includes("anyone on the internet")));
}
/**
 * At the start of a session: report anything weaker than the baseline (changed outside Claude Code,
 * or left over from last time) so Claude raises it before building on top, and take in what is new
 * or stronger so the baseline stays current. Never lowers the baseline and never blocks.
 */
async function sessionStart(root) {
    const loaded = (0, baseline_1.readBaseline)(root);
    if (!loaded.ok) {
        if (loaded.reason !== "missing") {
            warn(`not checking this project (${loaded.reason}). ${loaded.detail}`);
            return 0;
        }
        // Only suggest pawl in projects it can protect; it is installed for every folder Claude Code opens.
        const found = (0, frameworks_1.detectFrameworks)(root);
        if (found.supported.length || found.firebase || (0, node_fs_1.existsSync)((0, node_path_1.join)(root, "supabase", "migrations"))) {
            warn("this project is not protected yet. Run /pawl:init to record the security protections it has today.");
        }
        return 0;
    }
    const { baseline } = loaded;
    const { regressions, notices, current } = await (0, check_1.check)(root, baseline);
    let adopted = 0;
    if ((0, config_1.readConfig)(root).refreshOnStart) {
        const next = (0, check_1.ratchet)(baseline, current.controls, new Set(regressions.map((r) => r.controlId)));
        const before = new Map(baseline.controls.map((c) => [c.id, JSON.stringify(c)]));
        adopted = next.controls.filter((c) => before.get(c.id) !== JSON.stringify(c)).length;
        if (adopted || next.controls.length !== baseline.controls.length)
            (0, baseline_1.writeBaseline)(root, next);
    }
    const parts = [];
    if (regressions.length) {
        parts.push((0, report_1.formatRegressions)(regressions, "at the start of this session, some protections are weaker than the baseline. They changed since pawl last checked: outside Claude Code, or left unresolved last time.") +
            "\nBefore starting on the user's request, tell them about this in plain words and ask whether to restore it. If they meant it, they can run the /pawl:accept line.");
    }
    if (notices.length)
        parts.push((0, report_1.formatNotices)(notices, true));
    const said = [
        ...(regressions.length ? [`${regressions.length} protection(s) are weaker than the baseline (changed outside this session).`] : []),
        ...(notices.length ? [`${notices.length} new route(s) have no auth check.`] : []),
        ...(adopted ? [`recorded ${adopted} new or stronger protection(s) since last time.`] : []),
    ];
    if (said.length === 0)
        return 0;
    process.stdout.write(JSON.stringify({
        systemMessage: `pawl: ${said.join(" ")}`,
        ...(parts.length ? { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: parts.join("\n\n") } } : {}),
    }) + "\n");
    return 0;
}
/** `pawl config [<setting> on|off]`: show or change a per-project setting. */
function configCommand(root, args) {
    const [name, value] = args;
    if (!name) {
        const c = (0, config_1.readConfig)(root);
        console.log(`refresh-on-start: ${c.refreshOnStart ? "on" : "off"}  (at session start, take in new or stronger protections; never lowers anything)`);
        return 0;
    }
    const key = config_1.SETTINGS[name];
    if (!key || (value !== "on" && value !== "off")) {
        console.error(`usage: pawl config [${Object.keys(config_1.SETTINGS).join("|")} on|off]`);
        return 1;
    }
    (0, config_1.writeConfig)(root, { ...(0, config_1.readConfig)(root), [key]: value === "on" });
    console.log(`pawl: ${name} is now ${value}. Commit .pawl/config.json to share it with your team.`);
    return 0;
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
    const loose = firebaseLines(current.controls);
    if (loose.length)
        console.log(`Firebase rules wider than the data's owner:\n${loose.map((l) => `  - ${l}`).join("\n")}`);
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
/** GitHub Actions turns these lines into notes on the pull request's changed files. */
function annotate(level, r) {
    const esc = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    return `::${level} file=${esc(r.file).replace(/[,:]/g, (c) => (c === "," ? "%2C" : "%3A"))},title=pawl::${esc(`${r.summary} ${r.restore}`)}`;
}
/**
 * `pawl check [--base <ref>]`: the commit check, for a git hook or CI. Inside a git commit hook
 * it reads the staged files, otherwise the files on disk. Exits 1 when a protection is
 * weaker than the baseline, a new secret could leak, or the baseline was lowered without a reason
 * (compared to HEAD, or to --base such as a pull request's target branch). Like the hooks, it
 * fails open on pawl's own problems: a missing baseline or a crash is a warning, not a failure.
 */
async function checkCommand(root, args) {
    const at = args.indexOf("--base");
    const base = at === -1 ? "HEAD" : args[at + 1];
    if (!base || args.some((a, i) => a !== "--base" && i !== at + 1)) {
        console.error("usage: pawl check [--base <git-ref>]");
        return 1;
    }
    const loaded = (0, baseline_1.readBaseline)(root);
    if (!loaded.ok) {
        console.error(`pawl: not checking (${loaded.reason}). ${loaded.detail}`);
        return 0;
    }
    const inCi = process.env.GITHUB_ACTIONS === "true";
    let failed = false;
    if (base !== "HEAD" && (0, guard_1.gitShow)(root, ".pawl/baseline.json", base) === null) {
        console.error(`pawl: could not read .pawl/baseline.json at ${base}, so a hand-lowered baseline cannot be detected. In GitHub Actions, check out with fetch-depth: 0.`);
    }
    const lowered = (0, guard_1.unexplainedBaselineChanges)(root, base);
    if (lowered.length) {
        failed = true;
        console.error(`pawl: the security baseline (.pawl/baseline.json) was lowered for ${lowered.join(", ")} without an accepted reason in .pawl/ledger.jsonl. Restore .pawl/ from ${base}, or accept each change with /pawl:accept <control-id> "<reason>".`);
    }
    // git sets GIT_INDEX_FILE for commit hooks, naming exactly what this commit will record.
    const staged = process.env.GIT_INDEX_FILE ? await (0, staged_1.checkStaged)(root, loaded.baseline) : null;
    const { regressions, notices } = staged ?? (await (0, check_1.check)(root, loaded.baseline));
    if (regressions.length) {
        failed = true;
        console.error((0, report_1.formatRegressions)(regressions, base === "HEAD" ? "commit blocked, a security protection was weakened." : "a security protection was weakened."));
        if (staged)
            console.error("\nThis check read the files staged for commit. After restoring, stage the fix with `git add <file>`, then commit again.");
        if (inCi)
            for (const r of regressions)
                console.log(annotate("error", r));
    }
    if (notices.length) {
        console.error((0, report_1.formatNotices)(notices, true).replace("tell the user that plainly in your reply. pawl will not ask about these routes again.", "nothing needs to change."));
        if (inCi)
            for (const n of notices)
                console.log(annotate("warning", n));
    }
    if (!failed)
        console.error(`pawl: ok. ${loaded.baseline.controls.length} tracked controls, none weaker than the baseline.`);
    return failed ? 1 : 0;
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
            const loose = firebaseLines(b.controls);
            if (loose.length) {
                console.log(`Warning: ${loose.length} Firebase rule(s) let more people in than the data's owner:\n${loose.map((l) => `  - ${l}`).join("\n")}\npawl records these as the starting point and will not block them, but each one should check request.auth.uid against the data. A "test mode" rule (request.time < timestamp.date(...)) is open to everyone until that date.`);
            }
            if (found.firebase && !b.controls.some((c) => c.kind === "firebase-rule") && !b.unparsed.some((u) => /\.rules(\.json)?$/.test(u.file))) {
                console.log("Firebase is used here, but no rules file (firestore.rules, storage.rules, database.rules.json) is in the project, so pawl cannot see who may read your data. Rules edited only in the Firebase console are invisible to pawl and to code review: run `firebase init firestore` (or storage, database) to keep them in the repository, then /pawl:init again.");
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
        case "check":
            return checkCommand(root, rest);
        case "config":
            return configCommand(root, rest);
        case "git-hook":
            console.log(rest[0] === "--remove" ? (0, gitHook_1.removeHook)(root) : (0, gitHook_1.installHook)(root, (0, node_path_1.join)(__dirname, "cli.js"), process.execPath));
            return 0;
        case "log":
            return log(root, rest);
        default:
            console.error("usage: pawl <init|status|check|accept|log|git-hook|config|hook>");
            return 1;
    }
}
main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    // Fail open: a bug in pawl must never stop the user's session.
    if (process.argv[2] === "hook") {
        warn(`internal error, skipping this check: ${String(err)}`);
        process.exit(0);
    }
    if (process.argv[2] === "check") {
        console.error(`pawl: internal error, so this was not checked: ${String(err)}`);
        process.exit(0);
    }
    console.error(`pawl: ${String(err)}`);
    process.exit(1);
});
