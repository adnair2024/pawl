"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isOurs = exports.manualLine = exports.MARKER = void 0;
exports.hookScript = hookScript;
exports.hookPlace = hookPlace;
exports.hookInstalled = hookInstalled;
exports.installHook = installHook;
exports.removeHook = removeHook;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
/** Marks a pre-commit hook as pawl's, so it can be updated or removed and is never mistaken for the user's own. */
exports.MARKER = "# pawl-git-hook";
const git = (root, args) => {
    try {
        return (0, node_child_process_1.execFileSync)("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    }
    catch {
        return null;
    }
};
/** Quote for a POSIX shell: wrap in single quotes, and close-escape-reopen any single quote inside. */
const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
/** The hook as written to .git/hooks/pre-commit. Paths use forward slashes so Git for Windows' sh reads them. */
function hookScript(cli, node) {
    const fwd = (p) => p.replace(/\\/g, "/");
    return `#!/bin/sh
${exports.MARKER}: blocks commits that weaken a security protection or leak a secret.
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
const manualLine = (cli) => `node --liftoff-only "${cli.replace(/\\/g, "/")}" check`;
exports.manualLine = manualLine;
/**
 * Where git looks for the pre-commit hook. `managed` is true when core.hooksPath sends git
 * somewhere else (husky and friends): pawl then asks the user to add one line instead of writing there.
 */
function hookPlace(root) {
    const dir = git(root, ["rev-parse", "--git-path", "hooks"]);
    if (dir === null)
        return { ok: false, error: "this folder is not a git repository (run `git init` first)." };
    const managed = (git(root, ["config", "--get", "core.hooksPath"]) ?? "") !== "";
    return { ok: true, file: (0, node_path_1.join)((0, node_path_1.resolve)(root, dir), "pre-commit"), managed };
}
const isOurs = (file) => {
    try {
        return (0, node_fs_1.readFileSync)(file, "utf8").includes(exports.MARKER);
    }
    catch {
        return false;
    }
};
exports.isOurs = isOurs;
/** True when pawl's own hook is installed in this repository. Cheap: no git process. */
function hookInstalled(root) {
    return (0, exports.isOurs)((0, node_path_1.join)(root, ".git", "hooks", "pre-commit"));
}
function installHook(root, cli, node) {
    const place = hookPlace(root);
    if (!place.ok)
        return `pawl: no hook installed, ${place.error}`;
    if (place.managed) {
        return `pawl: this repository's hooks are managed by another tool (core.hooksPath is set, often husky). Add this line to its pre-commit hook:\n  ${(0, exports.manualLine)(cli)}`;
    }
    if ((0, node_fs_1.existsSync)(place.file) && !(0, exports.isOurs)(place.file)) {
        return `pawl: ${place.file} already exists and is not pawl's, so it was left alone. Add this line to it:\n  ${(0, exports.manualLine)(cli)}`;
    }
    const updating = (0, node_fs_1.existsSync)(place.file);
    (0, node_fs_1.mkdirSync)((0, node_path_1.join)(place.file, ".."), { recursive: true });
    (0, node_fs_1.writeFileSync)(place.file, hookScript(cli, node));
    (0, node_fs_1.chmodSync)(place.file, 0o755);
    return updating
        ? `pawl: updated the git pre-commit hook at ${place.file}.`
        : `pawl: installed a git pre-commit hook at ${place.file}. Commits made outside Claude Code (terminal, editor, git apps) are now checked too.`;
}
function removeHook(root) {
    const place = hookPlace(root);
    if (!place.ok)
        return `pawl: nothing removed, ${place.error}`;
    if (!(0, node_fs_1.existsSync)(place.file))
        return "pawl: there is no pre-commit hook to remove.";
    if (!(0, exports.isOurs)(place.file))
        return `pawl: ${place.file} is not pawl's hook, so it was left alone.`;
    (0, node_fs_1.rmSync)(place.file);
    return "pawl: removed the git pre-commit hook. Commits made outside Claude Code are no longer checked.";
}
