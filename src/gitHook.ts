import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** Marks a pre-commit hook as pawl's, so it can be updated or removed and is never mistaken for the user's own. */
export const MARKER = "# pawl-git-hook";

const git = (root: string, args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};

/** Quote for a POSIX shell: wrap in single quotes, and close-escape-reopen any single quote inside. */
const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The hook as written to .git/hooks/pre-commit. Paths use forward slashes so Git for Windows' sh reads them. */
export function hookScript(cli: string, node: string): string {
  const fwd = (p: string) => p.replace(/\\/g, "/");
  return `#!/bin/sh
${MARKER}: blocks commits that weaken a security protection or leak a secret.
# Written by /pawl:git-hook. Run it again if pawl moves; remove it with /pawl:git-hook --remove.
PAWL=${shq(fwd(cli))}
NODE=${shq(fwd(node))}
[ -f "$NODE" ] || NODE=node
if [ ! -f "$PAWL" ]; then
  echo "pawl: not found at $PAWL, so this commit was not checked. Run /pawl:git-hook again in Claude Code." >&2
  exit 0
fi
if ! command -v "$NODE" >/dev/null 2>&1; then
  echo "pawl: Node.js was not found, so this commit was not checked." >&2
  exit 0
fi
exec "$NODE" --liftoff-only "$PAWL" check
`;
}

/** The line to add to a hook pawl does not own (husky, lefthook, a hand-written one). */
export const manualLine = (cli: string): string => `node --liftoff-only "${cli.replace(/\\/g, "/")}" check`;

export type HookPlace = { ok: true; file: string; managed: boolean } | { ok: false; error: string };

/**
 * Where git looks for the pre-commit hook. `managed` is true when core.hooksPath sends git
 * somewhere else (husky and friends): pawl then asks the user to add one line instead of writing there.
 */
export function hookPlace(root: string): HookPlace {
  const dir = git(root, ["rev-parse", "--git-path", "hooks"]);
  if (dir === null) return { ok: false, error: "this folder is not a git repository (run `git init` first)." };
  const managed = (git(root, ["config", "--get", "core.hooksPath"]) ?? "") !== "";
  return { ok: true, file: join(resolve(root, dir), "pre-commit"), managed };
}

export const isOurs = (file: string): boolean => {
  try {
    return readFileSync(file, "utf8").includes(MARKER);
  } catch {
    return false;
  }
};

/** True when pawl's own hook is installed in this repository. Cheap: no git process. */
export function hookInstalled(root: string): boolean {
  return isOurs(join(root, ".git", "hooks", "pre-commit"));
}

export function installHook(root: string, cli: string, node: string): string {
  const place = hookPlace(root);
  if (!place.ok) return `pawl: no hook installed, ${place.error}`;
  if (place.managed) {
    return `pawl: this repository's hooks are managed by another tool (core.hooksPath is set, often husky). Add this line to its pre-commit hook:\n  ${manualLine(cli)}`;
  }
  if (existsSync(place.file) && !isOurs(place.file)) {
    return `pawl: ${place.file} already exists and is not pawl's, so it was left alone. Add this line to it:\n  ${manualLine(cli)}`;
  }
  const updating = existsSync(place.file);
  mkdirSync(join(place.file, ".."), { recursive: true });
  writeFileSync(place.file, hookScript(cli, node));
  chmodSync(place.file, 0o755);
  return updating
    ? `pawl: updated the git pre-commit hook at ${place.file}.`
    : `pawl: installed a git pre-commit hook at ${place.file}. Commits made outside Claude Code (terminal, editor, git apps) are now checked too.`;
}

export function removeHook(root: string): string {
  const place = hookPlace(root);
  if (!place.ok) return `pawl: nothing removed, ${place.error}`;
  if (!existsSync(place.file)) return "pawl: there is no pre-commit hook to remove.";
  if (!isOurs(place.file)) return `pawl: ${place.file} is not pawl's hook, so it was left alone.`;
  rmSync(place.file);
  return "pawl: removed the git pre-commit hook. Commits made outside Claude Code are no longer checked.";
}
