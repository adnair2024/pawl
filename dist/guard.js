"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.baselineFile = exports.gitShow = void 0;
exports.guardReason = guardReason;
exports.unexplainedBaselineChanges = unexplainedBaselineChanges;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const baseline_1 = require("./baseline");
const compare_1 = require("./compare");
const gitHook_1 = require("./gitHook");
const ledger_1 = require("./ledger");
const ASK_USER = 'Ask the user to run it themselves: /pawl:accept <control-id> "<reason>" (or /pawl:init to re-snapshot). Do not work around this.';
/** A single command that only looks at files, never changes them. */
const READ_ONLY = /^\s*(cat|ls|head|tail|less|grep|rg|wc|jq|diff|stat|file|git\s+(diff|log|show|status|add|commit|ls-files|check-ignore)|find\b(?!.*(-delete|-exec|-fprint|-ok)))\b/;
/**
 * Split a shell line into its simple commands so one safe `cat` cannot excuse a dangerous
 * neighbour. Separators inside quotes (a commit message, a search pattern) do not split.
 */
function segments(cmd) {
    const out = [];
    let start = 0;
    for (const m of cmd.matchAll(/\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'[^']*'|&&|\|\||[;&|\n]/g)) {
        if (/^(&&|\|\||[;|\n])$/.test(m[0]) || (m[0] === "&" && !/[<>]$/.test(cmd.slice(0, m.index)) && cmd[m.index + 1] !== ">")) {
            out.push(cmd.slice(start, m.index));
            start = m.index + m[0].length;
        }
    }
    out.push(cmd.slice(start));
    return out.map((x) => x.trim()).filter(Boolean);
}
/** `"$(cat <<'EOF' ... EOF)"` is how long commit messages are written: plain text, never run. */
const MESSAGE_HEREDOC = /"\$\(cat <<-?\s*'(\w+)'\n[\s\S]*?\n\s*\1\n\s*\)"/g;
/** Commands that only treat their arguments as text, so naming pawl in them runs nothing. */
const TEXT_ONLY = /^(grep|rg|git\s+(commit|log|grep))\b/;
const RUNS_INPUT = /^(sh|bash|zsh|fish|source|eval|xargs)\b/;
const INVOKES_PAWL = /\bcli\.js\b[^|;&\n]*\b(accept|init)\b|\bpawl\s+(accept|init)\b|\b(cli\.js|pawl)\s+config\s+\S/;
const REMOVES_HOOK = /\b(cli\.js|pawl)\s+git-hook\b[^|;&\n]*--remove/;
/**
 * Why Claude may not run this tool call, or null if it may.
 * Only the user may lower the baseline, so Claude is kept away from the accept path
 * and from the files that record it. This stops mistakes, not a determined bypass.
 */
function guardReason(tool, input, root) {
    if (input.file_path && /(^|[\\/])\.pawl([\\/]|$)/.test(input.file_path)) {
        return `pawl: .pawl/ holds the security baseline and accepted-change log; editing it by hand would hide weakened protections. ${ASK_USER}`;
    }
    const cmd = input.command;
    if (tool === "Bash" && cmd) {
        const parts = segments(cmd.replace(MESSAGE_HEREDOC, '"message"'));
        const piped = parts.some((seg) => RUNS_INPUT.test(seg));
        // `$(...)` and backticks run even inside an otherwise harmless command.
        const textOnly = (seg) => !piped && TEXT_ONLY.test(seg) && !/\$\(|`|<\(/.test(seg.replace(/'[^']*'/g, ""));
        if (parts.some((seg) => INVOKES_PAWL.test(seg) && !textOnly(seg))) {
            return `pawl: only the user may accept a weakened protection or re-snapshot the baseline. ${ASK_USER}`;
        }
        if (parts.some((seg) => REMOVES_HOOK.test(seg) && !textOnly(seg))) {
            return `pawl: only the user may turn off the git hook. Ask them to run /pawl:git-hook --remove themselves. Do not work around this.`;
        }
        // Any segment that touches .pawl must be a plain read, with no redirect into it.
        const unquoted = (seg) => seg.replace(/"(?:\\[\s\S]|[^"\\])*"|'[^']*'/g, "Q").replace(/2>&1|2>\/dev\/null/g, "");
        const risky = parts.some((seg) => /\.pawl\b/.test(seg) && (!READ_ONLY.test(seg) || />/.test(unquoted(seg))));
        if (risky) {
            return `pawl: .pawl/ holds the security baseline and accepted-change log; changing it from the shell would hide weakened protections. ${ASK_USER}`;
        }
    }
    // Once the user installed pawl's git hook, keep Claude from removing or sidestepping it.
    if (root && (0, gitHook_1.hookInstalled)(root)) {
        const HOOK = /\.git[\\/]hooks[\\/]pre-commit\b|\bhooks[\\/]pre-commit\b|core\.hooksPath/;
        const touches = input.file_path ? HOOK.test(input.file_path) : tool === "Bash" && !!cmd && segments(cmd).some((seg) => HOOK.test(seg) && !READ_ONLY.test(seg) && !/^\s*git\s+config\s+(--get|--list|-l)\b/.test(seg));
        if (touches)
            return "pawl: the git pre-commit hook was installed by the user so that every commit is checked. Do not change, move or bypass it; if it is in the way, tell the user and let them decide.";
    }
    return null;
}
const gitShow = (root, path, ref = "HEAD") => {
    try {
        return (0, node_child_process_1.execFileSync)("git", ["show", `${ref}:${path}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    }
    catch {
        return null; // no commit yet, file untracked, or git missing: nothing to compare
    }
};
exports.gitShow = gitShow;
const parseLedger = (text) => text.split("\n").filter(Boolean);
/**
 * Controls the working baseline lowered compared to `ref` (the last commit, or a pull request's
 * base branch) without a new ledger entry explaining why. Catches hand-edited baselines.
 */
function unexplainedBaselineChanges(root, ref = "HEAD") {
    const head = (0, exports.gitShow)(root, ".pawl/baseline.json", ref);
    if (!head)
        return [];
    let before;
    try {
        before = JSON.parse(head);
    }
    catch {
        return [];
    }
    const now = (0, baseline_1.readBaseline)(root);
    if (!now.ok)
        return [];
    let accepted = new Set();
    try {
        const old = new Set(parseLedger((0, exports.gitShow)(root, ".pawl/ledger.jsonl", ref) ?? ""));
        accepted = new Set(parseLedger((0, node_fs_1.readFileSync)((0, ledger_1.ledgerPath)(root), "utf8"))
            .filter((l) => !old.has(l))
            .map((l) => JSON.parse(l).controlId));
    }
    catch {
        /* no ledger file: nothing was accepted */
    }
    return (0, compare_1.compare)(before.controls, now.baseline.controls)
        .map((r) => r.controlId)
        .filter((id) => !accepted.has(id));
}
const baselineFile = (root) => (0, node_path_1.join)(root, ".pawl", "baseline.json");
exports.baselineFile = baselineFile;
