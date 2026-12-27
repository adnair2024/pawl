import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readBaseline } from "./baseline";
import { compare } from "./compare";
import { hookInstalled } from "./gitHook";
import { ledgerPath, type LedgerEntry } from "./ledger";
import type { Baseline } from "./types";

const ASK_USER =
  'Ask the user to run it themselves: /pawl:accept <control-id> "<reason>" (or /pawl:init to re-snapshot). Do not work around this.';

/** A single command that only looks at files, never changes them. */
const READ_ONLY = /^\s*(cat|ls|head|tail|less|grep|rg|wc|jq|diff|stat|file|git\s+(diff|log|show|status|add|commit|ls-files|check-ignore)|find\b(?!.*(-delete|-exec|-fprint|-ok)))\b/;

/**
 * Split a shell line into its simple commands so one safe `cat` cannot excuse a dangerous
 * neighbour. Separators inside quotes (a commit message, a search pattern) do not split.
 */
function segments(cmd: string): string[] {
  const out: string[] = [];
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
export function guardReason(tool: string | undefined, input: { file_path?: string; command?: string }, root?: string): string | null {
  if (input.file_path && /(^|[\\/])\.pawl([\\/]|$)/.test(input.file_path)) {
    return `pawl: .pawl/ holds the security baseline and accepted-change log; editing it by hand would hide weakened protections. ${ASK_USER}`;
  }
  const cmd = input.command;
  if (tool === "Bash" && cmd) {
    const parts = segments(cmd.replace(MESSAGE_HEREDOC, '"message"'));
    const piped = parts.some((seg) => RUNS_INPUT.test(seg));
    // `$(...)` and backticks run even inside an otherwise harmless command.
    const textOnly = (seg: string) => !piped && TEXT_ONLY.test(seg) && !/\$\(|`|<\(/.test(seg.replace(/'[^']*'/g, ""));
    if (parts.some((seg) => INVOKES_PAWL.test(seg) && !textOnly(seg))) {
      return `pawl: only the user may accept a weakened protection or re-snapshot the baseline. ${ASK_USER}`;
    }
    if (parts.some((seg) => REMOVES_HOOK.test(seg) && !textOnly(seg))) {
      return `pawl: only the user may turn off the git hook. Ask them to run /pawl:git-hook --remove themselves. Do not work around this.`;
    }
    // Any segment that touches .pawl must be a plain read, with no redirect into it.
    const unquoted = (seg: string) => seg.replace(/"(?:\\[\s\S]|[^"\\])*"|'[^']*'/g, "Q").replace(/2>&1|2>\/dev\/null/g, "");
    const risky = parts.some((seg) => /\.pawl\b/.test(seg) && (!READ_ONLY.test(seg) || />/.test(unquoted(seg))));
    if (risky) {
      return `pawl: .pawl/ holds the security baseline and accepted-change log; changing it from the shell would hide weakened protections. ${ASK_USER}`;
    }
  }
  // Once the user installed pawl's git hook, keep Claude from removing or sidestepping it.
  if (root && hookInstalled(root)) {
    const HOOK = /\.git[\\/]hooks[\\/]pre-commit\b|\bhooks[\\/]pre-commit\b|core\.hooksPath/;
    const touches = input.file_path ? HOOK.test(input.file_path) : tool === "Bash" && !!cmd && segments(cmd).some((seg) => HOOK.test(seg) && !READ_ONLY.test(seg) && !/^\s*git\s+config\s+(--get|--list|-l)\b/.test(seg));
    if (touches) return "pawl: the git pre-commit hook was installed by the user so that every commit is checked. Do not change, move or bypass it; if it is in the way, tell the user and let them decide.";
  }
  return null;
}

export const gitShow = (root: string, path: string, ref = "HEAD"): string | null => {
  try {
    return execFileSync("git", ["show", `${ref}:${path}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null; // no commit yet, file untracked, or git missing: nothing to compare
  }
};

const parseLedger = (text: string): string[] => text.split("\n").filter(Boolean);

/**
 * Controls the working baseline lowered compared to `ref` (the last commit, or a pull request's
 * base branch) without a new ledger entry explaining why. Catches hand-edited baselines.
 */
export function unexplainedBaselineChanges(root: string, ref = "HEAD"): string[] {
  const head = gitShow(root, ".pawl/baseline.json", ref);
  if (!head) return [];
  let before: Baseline;
  try {
    before = JSON.parse(head) as Baseline;
  } catch {
    return [];
  }
  const now = readBaseline(root);
  if (!now.ok) return [];

  let accepted = new Set<string>();
  try {
    const old = new Set(parseLedger(gitShow(root, ".pawl/ledger.jsonl", ref) ?? ""));
    accepted = new Set(
      parseLedger(readFileSync(ledgerPath(root), "utf8"))
        .filter((l) => !old.has(l))
        .map((l) => (JSON.parse(l) as LedgerEntry).controlId),
    );
  } catch {
    /* no ledger file: nothing was accepted */
  }
  return compare(before.controls, now.baseline.controls)
    .map((r) => r.controlId)
    .filter((id) => !accepted.has(id));
}

export const baselineFile = (root: string) => join(root, ".pawl", "baseline.json");
