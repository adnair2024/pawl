"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.commitSource = commitSource;
exports.checkStaged = checkStaged;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const check_1 = require("./check");
const files_1 = require("./files");
const factsCache_1 = require("./inventory/factsCache");
/**
 * A plain commit records the index, and `commit -a` records the files on disk. Anything
 * else (`git add x && git commit`, a path after `commit`) changes the index after this
 * hook has run, so both have to be checked. Unrecognised commands count as "both".
 */
function commitSource(command) {
    const bare = command
        .replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2\b/g, "") // heredoc messages
        .replace(/"(?:\\[\s\S]|[^"\\])*"|'[^']*'/g, "Q");
    const m = /^\s*git\s+commit((?:\s+(?:-[aqsvn]*m\s*[^\s;&|]+|-[aqsvn]+|--message(?:=|\s+)[^\s;&|]+|--(?:all|amend|no-edit|no-verify|quiet|signoff|allow-empty|verbose)|2>&1))*)\s*($|&&|\|\||;|\|)([\s\S]*)$/.exec(bare);
    if (!m || /\bcommit\b/.test(m[3] ?? ""))
        return "both";
    return /(^|\s)(--all\b|-[qsvn]*a)/.test(m[1] ?? "") ? "worktree" : "index";
}
const git = (cwd, args, input) => (0, node_child_process_1.execFileSync)("git", args, { cwd, input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
const paths = (output) => output.split("\0").filter(Boolean);
/**
 * Compare the baseline to what is staged, by checking the index out into a temporary folder.
 * Returns null when git cannot provide one, so the caller can fall back to the files on disk.
 */
async function checkStaged(root, baseline) {
    let dir;
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
    try {
        // Some hooks (linked worktrees) get GIT_DIR, which would make git treat `root` as the top folder.
        if (!saved.GIT_WORK_TREE)
            delete process.env.GIT_DIR;
        const staged = paths(git(root, ["ls-files", "-z"])).filter((f) => !(0, files_1.isIgnoredPath)(f));
        const prefix = git(root, ["rev-parse", "--show-prefix"]).trim(); // root may sit below the repo's top folder
        dir = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "pawl-staged-"));
        git(root, ["checkout-index", "-z", "--stdin", `--prefix=${dir}/`], staged.map((f) => `${f}\0`).join(""));
        const snapshot = (0, node_path_1.join)(dir, prefix);
        // Files git has never tracked (ignored settings, submodules) are not part of any commit:
        // read them from disk, or they would all look deleted.
        let committed = [];
        try {
            committed = paths(git(root, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]));
        }
        catch {
            /* no commit yet */
        }
        const tracked = new Set([...staged, ...committed]);
        for (const file of new Set(baseline.controls.map((c) => c.file))) {
            if (tracked.has(file) || !(0, node_fs_1.existsSync)((0, node_path_1.join)(root, file)))
                continue;
            (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)((0, node_path_1.join)(snapshot, file)), { recursive: true });
            (0, node_fs_1.copyFileSync)((0, node_path_1.join)(root, file), (0, node_path_1.join)(snapshot, file));
        }
        (0, factsCache_1.setCaching)(false); // a throwaway folder must not leave cache files behind
        // Readers ask git what is ignored; answer from the real repository, or staged secrets are missed.
        const gitDir = git(root, ["rev-parse", "--absolute-git-dir"]).trim();
        process.env.GIT_DIR = gitDir;
        process.env.GIT_WORK_TREE = dir;
        return await (0, check_1.check)(snapshot, baseline);
    }
    catch {
        return null;
    }
    finally {
        (0, factsCache_1.setCaching)(true);
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined)
                delete process.env[name];
            else
                process.env[name] = value;
        }
        if (dir)
            (0, node_fs_1.rmSync)(dir, { recursive: true, force: true });
    }
}
