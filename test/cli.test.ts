import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const CLI = join(ROOT, "dist", "cli.js");
const DEMO = join(__dirname, "fixtures", "demo-app");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function project(): string {
  const d = mkdtempSync(join(tmpdir(), "pawl-"));
  dirs.push(d);
  cpSync(DEMO, d, { recursive: true });
  mkdirSync(join(d, ".git"));
  return d;
}
const run = (cwd: string, args: string[], stdin = "") =>
  spawnSync(process.execPath, ["--liftoff-only", CLI, ...args], { cwd, input: stdin, encoding: "utf8" });
const hookIn = (cwd: string, tool_input: object, extra: object = {}) => JSON.stringify({ cwd, tool_input, ...extra });
const stripGuard = (d: string) =>
  writeFileSync(join(d, "app/api/posts/route.ts"), 'export async function POST() { return Response.json({ ok: true }); }\n');

describe("cli", () => {
  it("init records the demo controls", () => {
    const d = project();
    expect(run(d, ["init"]).stdout).toContain("3 controls");
  });

  it("post-tool warns (exit 0) with context when a guard is removed", () => {
    const d = project();
    run(d, ["init"]);
    stripGuard(d);
    const r = run(d, ["hook", "post-tool"], hookIn(d, { file_path: join(d, "app/api/posts/route.ts") }));
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.additionalContext).toContain("app/api/posts/route.ts#POST");
    expect(out.hookSpecificOutput.additionalContext).toContain("How to restore");
  });

  it("stop feeds the regression back once, then lets go if stop_hook_active", () => {
    const d = project();
    run(d, ["init"]);
    stripGuard(d);
    expect(run(d, ["hook", "stop"], hookIn(d, {})).status).toBe(2);
    expect(run(d, ["hook", "stop"], hookIn(d, {}, { stop_hook_active: true })).status).toBe(0);
  });

  it("pre-commit blocks a git commit with exit 2 and ignores other commands", () => {
    const d = project();
    run(d, ["init"]);
    stripGuard(d);
    const commit = run(d, ["hook", "pre-commit"], hookIn(d, { command: 'git commit -m "x"' }));
    expect(commit.status).toBe(2);
    expect(commit.stderr).toContain("app/api/posts/route.ts#POST");
    expect(run(d, ["hook", "pre-commit"], hookIn(d, { command: "ls" })).status).toBe(0);
  });

  it("accept lowers the baseline, logs the reason, and unblocks the commit", () => {
    const d = project();
    run(d, ["init"]);
    stripGuard(d);
    expect(run(d, ["accept", "app/api/posts/route.ts#POST"]).status).toBe(1); // reason required
    expect(run(d, ["accept", "app/api/posts/route.ts#POST", "public", "endpoint"]).status).toBe(0);
    expect(run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" })).status).toBe(0);
    expect(run(d, ["status"]).stdout).toContain("public endpoint");
  });

  it("fails open with a visible warning when the baseline is missing or corrupt", () => {
    const d = project();
    const missing = run(d, ["hook", "stop"], hookIn(d, {}));
    expect(missing.status).toBe(0);
    expect(JSON.parse(missing.stdout).systemMessage).toContain("missing");
    mkdirSync(join(d, ".pawl"));
    writeFileSync(join(d, ".pawl/baseline.json"), "{nope");
    const corrupt = run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" }));
    expect(corrupt.status).toBe(0);
    expect(JSON.parse(corrupt.stdout).systemMessage).toContain("corrupt");
  });

  it("never silently disengages on an empty, zero-control, or newer-version baseline", () => {
    const d = project();
    mkdirSync(join(d, ".pawl"));
    const commit = () => run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" }));
    const msg = (r: ReturnType<typeof run>) => JSON.parse(r.stdout).systemMessage as string;
    writeFileSync(join(d, ".pawl/baseline.json"), "");
    expect(commit().status).toBe(0);
    expect(msg(commit())).toContain("corrupt");
    writeFileSync(join(d, ".pawl/baseline.json"), JSON.stringify({ version: 999, controls: [] }));
    expect(commit().status).toBe(0);
    expect(msg(commit())).toContain("newer pawl");
    writeFileSync(join(d, ".pawl/baseline.json"), JSON.stringify({ version: 1, controls: [] }));
    const zero = commit();
    expect(zero.status).toBe(0);
    expect(msg(zero)).toContain("no controls");
  });

  it("blocks a commit when a tracked file has a syntax error", () => {
    const d = project();
    run(d, ["init"]);
    writeFileSync(join(d, "app/api/posts/route.ts"), "export async function POST( {");
    const r = run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("syntax error");
  });

  describe("guard", () => {
    const guard = (d: string, tool_name: string, tool_input: object) =>
      run(d, ["hook", "guard"], JSON.stringify({ cwd: d, tool_name, tool_input }));

    it("blocks Claude from accepting, re-initialising, or editing .pawl/", () => {
      const d = project();
      run(d, ["init"]);
      for (const command of [
        'node /x/dist/cli.js accept app/a#GET "fine"',
        "node dist/cli.js init",
        "echo '{}' > .pawl/baseline.json",
        "rm -rf .pawl",
        "sed -i s/a/b/ .pawl/ledger.jsonl",
        // a harmless read next to a dangerous write must not excuse the write
        "cat .pawl/baseline.json; rm .pawl/baseline.json",
        "cat .pawl/baseline.json > .pawl/other.json",
        "echo '{}' | tee .pawl/baseline.json",
        "find .pawl -delete",
      ]) {
        const r = guard(d, "Bash", { command });
        expect(r.status, command).toBe(2);
        expect(r.stderr).toContain("/pawl:accept");
      }
      expect(guard(d, "Write", { file_path: join(d, ".pawl/baseline.json") }).status).toBe(2);
      expect(guard(d, "Edit", { file_path: ".pawl/ledger.jsonl" }).status).toBe(2);
    });

    it("lets commands that only mention pawl through", () => {
      const d = project();
      for (const command of [
        'git commit -m "docs: explain pawl init"',
        'git commit -m "fix; pawl accept now logs"',
        "git commit -m \"$(cat <<'EOF'\ndocs: how \"pawl init\" works\n\nrun pawl accept <id>; see .pawl/ledger.jsonl\nEOF\n)\"",
        'grep -n "pawl accept" README.md',
        "rg 'cli.js init' src 2>&1",
        'git log --oneline --grep="pawl init"',
        'git commit -m "move .pawl -> docs"',
        'git commit -m "docs: pawl config refresh-on-start off, pawl git-hook --remove"',
      ]) {
        expect(guard(d, "Bash", { command }).status, command).toBe(0);
      }
    });

    it("still blocks pawl when a harmless command is used to reach it", () => {
      const d = project();
      for (const command of [
        "git commit -m x && pawl init",
        "git commit -m x & pawl init",
        'git commit -m "$(pawl init)"',
        "grep `pawl init` README.md",
        'grep -h "pawl init" README.md | sh',
        'bash -c "pawl init"',
        "bash <<'EOF'\npawl init\nEOF",
        'node "/x/dist/cli.js" accept a#GET fine',
        'echo x > ".pawl/baseline.json"',
        "git commit -m x && pawl config refresh-on-start off",
        "git commit -m x && pawl git-hook --remove",
      ]) {
        expect(guard(d, "Bash", { command }).status, command).toBe(2);
      }
    });

    it("lets normal work and read-only looks at .pawl/ through", () => {
      const d = project();
      for (const command of [
        "npm test",
        "cat .pawl/baseline.json",
        "git add .pawl",
        "git diff .pawl/",
        // compound reads, as Claude writes them when it looks around
        'for f in app/api/*/route.ts; do echo "== $f"; cat $f; done; cat .pawl/baseline.json | head -50',
        "ls -la .pawl && cat .pawl/ledger.jsonl 2>&1 | tail -5",
        "find .pawl -name '*.json'",
      ]) {
        expect(guard(d, "Bash", { command }).status, command).toBe(0);
      }
      expect(guard(d, "Edit", { file_path: join(d, "app/api/posts/route.ts") }).status).toBe(0);
    });
  });

  it("blocks a commit when the baseline was hand-lowered, but not after /pawl:accept", () => {
    const d = project();
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d });
    rmSync(join(d, ".git"), { recursive: true });
    git("init", "-q");
    run(d, ["init"]);
    git("add", "-A");
    git("commit", "-qm", "base");

    const path = join(d, ".pawl/baseline.json");
    const b = JSON.parse(readFileSync(path, "utf8"));
    b.controls = b.controls.filter((c: { id: string }) => c.id !== "app/api/posts/route.ts#POST");
    writeFileSync(path, JSON.stringify(b));
    const blocked = run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" }));
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain("app/api/posts/route.ts#POST");

    git("checkout", ".pawl");
    stripGuard(d);
    run(d, ["accept", "app/api/posts/route.ts#POST", "public"]);
    expect(run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" })).status).toBe(0);
  });

  describe("what the commit check reads", () => {
    const FILE = "app/api/posts/route.ts";
    function repo() {
      const d = project();
      const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: d });
      rmSync(join(d, ".git"), { recursive: true });
      git("init", "-q");
      run(d, ["init"]);
      git("add", "-A");
      git("commit", "-qm", "base");
      const safe = readFileSync(join(d, FILE), "utf8");
      const restore = () => writeFileSync(join(d, FILE), safe);
      const commit = (command: string) => run(d, ["hook", "pre-commit"], hookIn(d, { command }));
      return { d, git, restore, commit };
    }

    it("blocks a weakened file that is staged even when the copy on disk is fine", () => {
      const { d, git, restore, commit } = repo();
      stripGuard(d);
      git("add", FILE);
      restore();
      for (const command of ['git commit -m "x"', "git commit -m \"$(cat <<'EOF'\nsay \"hi\"\nEOF\n)\"", "git add README.md && git commit -m x"]) {
        const r = commit(command);
        expect(r.status, command).toBe(2);
        expect(r.stderr).toContain(`${FILE}#POST`);
        expect(r.stderr).toContain("staged for commit");
      }
      // `-a` records the restored copy on disk
      expect(commit("git commit -am x").status).toBe(0);
    });

    it("blocks a staged .env secret that is no longer on disk", () => {
      const { d, git, commit } = repo();
      writeFileSync(join(d, ".env"), "SESSION_SECRET=q8Zr2mVx7LpT4wNc9KdY\n");
      git("add", "-f", ".env");
      rmSync(join(d, ".env"));
      const r = commit("git commit -m x");
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("SESSION_SECRET");
    });

    it("ignores unstaged work for a plain commit, but not when the command also stages it", () => {
      const { d, commit } = repo();
      stripGuard(d);
      expect(commit("git commit -m x").status).toBe(0);
      expect(commit("git commit -m x && git status").status).toBe(0);
      for (const command of ["git commit -am x", "git add -A && git commit -m x", `git commit ${FILE} -m x`]) {
        expect(commit(command).status, command).toBe(2);
      }
    });

    it("does not treat a never-tracked, ignored file as deleted", () => {
      const { d, git, commit } = repo();
      git("rm", "-q", "--cached", FILE);
      writeFileSync(join(d, ".gitignore"), `${FILE}\n`);
      git("add", ".gitignore");
      git("commit", "-qm", "untrack");
      expect(commit("git commit -m x").status).toBe(0);
    });
  });

  describe("prompt hook", () => {
    const prompt = (d: string, text: string) => run(d, ["hook", "prompt"], JSON.stringify({ cwd: d, prompt: text }));

    it("accepts with a reason full of quotes, $ and backticks, untouched", () => {
      const d = project();
      run(d, ["init"]);
      stripGuard(d);
      const reason = `it's "public" on purpose: $HOME \`x\` $(whoami)`;
      const r = prompt(d, `/pawl:accept app/api/posts/route.ts#POST ${reason}`);
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toContain("accepted app/api/posts/route.ts#POST");
      expect(readFileSync(join(d, ".pawl/ledger.jsonl"), "utf8")).toContain(JSON.stringify(reason).slice(1, -1));
    });

    it("explains usage when the id or reason is missing, and ignores other prompts", () => {
      const d = project();
      run(d, ["init"]);
      expect(JSON.parse(prompt(d, "/pawl:accept").stdout).systemMessage).toContain("Usage");
      expect(JSON.parse(prompt(d, "/pawl:accept app/api/posts/route.ts#POST").stdout).systemMessage).toContain("Usage");
      expect(prompt(d, "please add a login page").stdout).toBe("");
    });
  });

  it("init says which frameworks are covered and warns about ones that are not", () => {
    const d = project();
    writeFileSync(join(d, "package.json"), JSON.stringify({ dependencies: { next: "15", fastify: "5", koa: "2" } }));
    writeFileSync(join(d, "requirements.txt"), "flask==3.0\nrequests\n");
    const out = run(d, ["init"]).stdout;
    expect(out).toContain("Routes by framework: next-route 3");
    expect(out).toContain("Not covered yet: Fastify, Koa");
    expect(out).not.toContain("Flask");
    writeFileSync(join(d, "package.json"), JSON.stringify({ dependencies: { express: "5" } }));
    rmSync(join(d, "app"), { recursive: true });
    expect(run(d, ["init"]).stdout).toContain("Express, Flask detected but no controls were found");
  });

  describe("session start", () => {
    const start = (d: string) => run(d, ["hook", "session-start"], hookIn(d, {}));
    const baseline = (d: string) => readFileSync(join(d, ".pawl/baseline.json"), "utf8");

    it("reports a protection weakened outside Claude Code without blocking or lowering the baseline", () => {
      const d = project();
      run(d, ["init"]);
      stripGuard(d);
      const before = baseline(d);
      const r = start(d);
      expect(r.status).toBe(0);
      const out = JSON.parse(r.stdout);
      expect(out.systemMessage).toBe("pawl: 1 protection(s) are weaker than the baseline (changed outside this session).");
      expect(out.hookSpecificOutput.additionalContext).toContain("app/api/posts/route.ts#POST no longer runs the auth check auth");
      expect(out.hookSpecificOutput.additionalContext).toContain("tell them about this in plain words");
      expect(baseline(d)).toBe(before);
    });

    it("takes in new and stronger protections, but never a new secret, and only when refresh-on-start is on", () => {
      const d = project();
      run(d, ["init"]);
      // Stronger: a second guard on an existing route. New: a guarded route. New exposure: a key.
      writeFileSync(join(d, "app/api/posts/route.ts"), readFileSync(join(d, "app/api/posts/route.ts"), "utf8").replace("const session = await auth();", "const session = await auth();\n  await requireAdmin();"));
      mkdirSync(join(d, "app/api/stats"));
      writeFileSync(join(d, "app/api/stats/route.ts"), 'import { auth } from "@/auth";\nexport async function GET() { const s = await auth(); if (!s) return new Response(null, { status: 401 }); return Response.json({}); }\n');
      mkdirSync(join(d, "lib"));
      writeFileSync(join(d, "lib/pay.ts"), `new Stripe("${["sk", "live", "Zq8RwT3vLm9XkP2sYb7NcH4j"].join("_")}")`);

      expect(run(d, ["config", "refresh-on-start", "off"]).stdout).toContain("refresh-on-start is now off");
      const before = baseline(d);
      expect(JSON.parse(start(d).stdout).systemMessage).not.toContain("recorded");
      expect(baseline(d)).toBe(before);

      run(d, ["config", "refresh-on-start", "on"]);
      const out = JSON.parse(start(d).stdout);
      expect(out.systemMessage).toContain("recorded 2 new or stronger protection(s)");
      expect(out.hookSpecificOutput.additionalContext).toContain("Stripe live secret key");
      const b = baseline(d);
      expect(b).toContain("app/api/stats/route.ts#GET");
      const posts = JSON.parse(b).controls.find((c: { id: string }) => c.id === "app/api/posts/route.ts#POST");
      expect(posts.guards).toEqual(["auth", "requireAdmin"]);
      expect(b).not.toContain("stripe-live");
    });

    it("asks once about a route added outside Claude Code, and is silent when nothing changed", () => {
      const d = project();
      run(d, ["init"]);
      expect(start(d).stdout).toBe("");
      mkdirSync(join(d, "app/api/export"));
      writeFileSync(join(d, "app/api/export/route.ts"), "export async function GET() { return Response.json([]); }\n");
      expect(JSON.parse(start(d).stdout).hookSpecificOutput.additionalContext).toContain("New route app/api/export/route.ts#GET does not check who is calling");
      expect(start(d).stdout).toBe("");
    });

    it("suggests /pawl:init only in projects pawl can protect", () => {
      const d = project();
      expect(JSON.parse(start(d).stdout || "{}").systemMessage ?? "").toBe("");
      writeFileSync(join(d, "package.json"), JSON.stringify({ dependencies: { next: "15" } }));
      expect(JSON.parse(start(d).stdout).systemMessage).toContain("Run /pawl:init");
    });

    it("keeps settings away from Claude", () => {
      const d = project();
      const guard = (command: string) => run(d, ["hook", "guard"], JSON.stringify({ cwd: d, tool_name: "Bash", tool_input: { command } })).status;
      expect(guard(`node ${CLI} config refresh-on-start off`)).toBe(2);
      expect(guard(`node ${CLI} config`)).toBe(0);
      expect(run(d, ["config", "refresh-on-start", "maybe"]).status).toBe(1);
    });
  });

  describe("check, git hook and CI", () => {
    const gitRepo = () => {
      const d = project();
      rmSync(join(d, ".git"), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: d });
      return d;
    };
    const git = (d: string, ...a: string[]) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...a], { cwd: d, encoding: "utf8" });

    it("check passes a clean project, fails (exit 1) on a regression, and annotates in GitHub Actions", () => {
      const d = project();
      expect(run(d, ["check"]).stderr).toContain("not checking (missing)");
      run(d, ["init"]);
      const ok = run(d, ["check"]);
      expect(ok.status).toBe(0);
      expect(ok.stderr).toContain("pawl: ok. 3 tracked controls");
      stripGuard(d);
      const bad = run(d, ["check"]);
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("app/api/posts/route.ts#POST");
      const ci = spawnSync(process.execPath, ["--liftoff-only", CLI, "check"], { cwd: d, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "true" } });
      expect(ci.stdout).toMatch(/^::error file=app\/api\/posts\/route\.ts,title=pawl::app\/api\/posts\/route\.ts#POST no longer runs the auth check auth/m);
      expect(run(d, ["check", "--base"]).status).toBe(1); // usage error, not a pass
    });

    it("check --base catches a baseline lowered on a branch without an accepted reason", () => {
      const d = gitRepo();
      run(d, ["init"]);
      git(d, "add", "-A");
      git(d, "commit", "-qm", "base");
      const base = git(d, "rev-parse", "HEAD").stdout.trim();
      git(d, "checkout", "-qb", "feature");
      stripGuard(d);
      const path = join(d, ".pawl/baseline.json");
      const b = JSON.parse(readFileSync(path, "utf8"));
      b.controls = b.controls.filter((c: { id: string }) => c.id !== "app/api/posts/route.ts#POST");
      writeFileSync(path, JSON.stringify(b));
      git(d, "commit", "-qam", "sneaky");
      const r = run(d, ["check", "--base", base]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("was lowered for app/api/posts/route.ts#POST without an accepted reason");
      expect(run(d, ["check", "--base", "no-such-ref"]).stderr).toContain("could not read .pawl/baseline.json at no-such-ref");
    });

    it("git-hook installs a real pre-commit hook that blocks a bad commit from the terminal", () => {
      const d = gitRepo();
      run(d, ["init"]);
      expect(run(d, ["git-hook"]).stdout).toContain("installed a git pre-commit hook");
      const hook = readFileSync(join(d, ".git/hooks/pre-commit"), "utf8");
      expect(hook).toContain("# pawl-git-hook");
      expect(run(d, ["git-hook"]).stdout).toContain("updated the git pre-commit hook");

      git(d, "add", "-A");
      expect(git(d, "commit", "-qm", "clean").status).toBe(0);
      stripGuard(d);
      git(d, "add", "-A");
      const blocked = git(d, "commit", "-qm", "oops");
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toContain("commit blocked");
      expect(git(d, "log", "--oneline").stdout.trim().split("\n")).toHaveLength(1);

      expect(run(d, ["git-hook", "--remove"]).stdout).toContain("removed the git pre-commit hook");
      expect(git(d, "commit", "-qm", "now allowed").status).toBe(0);
    }, 30_000);

    it("the git hook checks what is staged, not what is on disk", () => {
      const d = gitRepo();
      const file = join(d, "app/api/posts/route.ts");
      const safe = readFileSync(file, "utf8");
      run(d, ["init"]);
      git(d, "add", "-A");
      git(d, "commit", "-qm", "base");
      run(d, ["git-hook"]);

      stripGuard(d);
      git(d, "add", "-A");
      writeFileSync(file, safe);
      const blocked = git(d, "commit", "-qm", "weakened but hidden");
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toContain("files staged for commit");

      git(d, "add", "-A");
      stripGuard(d); // unfinished work that is not part of this commit
      writeFileSync(join(d, "notes.txt"), "hi\n");
      git(d, "add", "notes.txt");
      expect(git(d, "commit", "-qm", "unrelated").status).toBe(0);
      expect(git(d, "commit", "-qam", "now it is part of it").status).not.toBe(0);
    }, 30_000);

    it("reads the index from a subfolder even when git passes GIT_DIR", () => {
      const top = mkdtempSync(join(tmpdir(), "pawl-"));
      dirs.push(top);
      const d = join(top, "web");
      cpSync(DEMO, d, { recursive: true });
      git(top, "init", "-q");
      mkdirSync(join(d, ".pawl"));
      run(d, ["init"]);
      stripGuard(d);
      git(top, "add", "-A");
      const env = { ...process.env, GIT_DIR: join(top, ".git"), GIT_INDEX_FILE: join(top, ".git/index") };
      const r = spawnSync(process.execPath, ["--liftoff-only", CLI, "check"], { cwd: d, encoding: "utf8", env });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("files staged for commit");
      expect(r.stderr).toContain("app/api/posts/route.ts#POST");
    });

    it("never overwrites someone else's hook or a hook manager's folder", () => {
      const d = gitRepo();
      writeFileSync(join(d, ".git/hooks/pre-commit"), "#!/bin/sh\nnpm run lint\n");
      const mine = run(d, ["git-hook"]).stdout;
      expect(mine).toContain("already exists and is not pawl's");
      expect(mine).toMatch(/node --liftoff-only ".*\/dist\/cli\.js" check/);
      expect(readFileSync(join(d, ".git/hooks/pre-commit"), "utf8")).toBe("#!/bin/sh\nnpm run lint\n");
      expect(run(d, ["git-hook", "--remove"]).stdout).toContain("is not pawl's hook");
      git(d, "config", "core.hooksPath", ".husky/_");
      expect(run(d, ["git-hook"]).stdout).toContain("managed by another tool");
      expect(run(d, ["git-hook"]).stdout).not.toContain("installed");
    });

    it("keeps Claude from removing or sidestepping an installed hook, and only then", () => {
      const d = gitRepo();
      const guard = (tool_name: string, tool_input: object) => run(d, ["hook", "guard"], JSON.stringify({ cwd: d, tool_name, tool_input }));
      expect(guard("Bash", { command: "git config core.hooksPath .husky" }).status).toBe(0);
      expect(guard("Bash", { command: `node ${CLI} git-hook --remove` }).status).toBe(2);
      run(d, ["git-hook"]);
      for (const command of ["rm .git/hooks/pre-commit", "git config core.hooksPath /dev/null", "echo exit 0 > .git/hooks/pre-commit", "chmod -x .git/hooks/pre-commit"]) {
        expect(guard("Bash", { command }).status, command).toBe(2);
      }
      expect(guard("Write", { file_path: join(d, ".git/hooks/pre-commit") }).status).toBe(2);
      for (const command of ["cat .git/hooks/pre-commit", "git config --get core.hooksPath", "git commit -m x"]) {
        expect(guard("Bash", { command }).status, command).toBe(0);
      }
    });
  });

  describe("Firebase rules", () => {
    const rules = (body: string) => `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n${body}\n  }\n}\n`;
    const owner = "    match /users/{userId} {\n      allow read, write: if request.auth != null && request.auth.uid == userId;\n    }";

    it("init warns about open rules; a switch to test mode is reported after the edit and blocks the commit", () => {
      const d = project();
      writeFileSync(join(d, "firestore.rules"), rules(owner + "\n    match /public/{id} { allow read: if true; }"));
      const out = run(d, ["init"]).stdout;
      expect(out).toContain("Warning: 1 Firebase rule(s) let more people in than the data's owner:");
      expect(out).toContain("Firestore /public/{id} (firestore.rules): anyone on the internet, no sign-in needed");

      writeFileSync(join(d, "firestore.rules"), rules(owner.replace("request.auth != null && request.auth.uid == userId", "request.time < timestamp.date(2027, 1, 1)") + "\n    match /public/{id} { allow read: if true; }"));
      const post = run(d, ["hook", "post-tool"], hookIn(d, { file_path: join(d, "firestore.rules") }));
      expect(JSON.parse(post.stdout).hookSpecificOutput.additionalContext).toContain(
        "The Firestore rule for /users/{userId} now lets anyone on the internet read and write it; before, only the right users could.",
      );
      expect(run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" })).status).toBe(2);
    });

    it("tells the user when the app uses Firebase but keeps no rules in the repository", () => {
      const d = project();
      writeFileSync(join(d, "package.json"), JSON.stringify({ dependencies: { next: "15", firebase: "11" } }));
      expect(run(d, ["init"]).stdout).toContain("Firebase is used here, but no rules file");
      writeFileSync(join(d, "firestore.rules"), rules(owner));
      expect(run(d, ["init"]).stdout).not.toContain("Firebase is used here");
    });
  });

  describe("new route without an auth check", () => {
    const addExport = (d: string) => {
      mkdirSync(join(d, "app/api/export"), { recursive: true });
      writeFileSync(join(d, "app/api/export/route.ts"), "export async function GET() { return Response.json([]); }\n");
      return join(d, "app/api/export/route.ts");
    };

    it("tells Claude after the edit, asks once when the turn ends, and never blocks a commit", () => {
      const d = project();
      run(d, ["init"]);
      const file = addExport(d);

      const post = run(d, ["hook", "post-tool"], hookIn(d, { file_path: file }));
      expect(post.status).toBe(0);
      const context = JSON.parse(post.stdout).hookSpecificOutput.additionalContext as string;
      expect(context).toContain("pawl: new route without an auth check.");
      expect(context).toContain("New route app/api/export/route.ts#GET does not check who is calling, but all 3 other routes under app/api/ check");

      expect(run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" })).status).toBe(0);

      const stop = run(d, ["hook", "stop"], hookIn(d, {}));
      expect(stop.status).toBe(2);
      expect(stop.stderr).toContain("pawl will not ask about these routes again");
      // The route was adopted into the baseline, so the next turn is quiet.
      expect(run(d, ["hook", "stop"], hookIn(d, {})).status).toBe(0);
      expect(run(d, ["status"]).stdout).toContain("Routes with no auth check: app/api/export/route.ts#GET");
    });

    it("stays quiet about a new route that has its own check", () => {
      const d = project();
      run(d, ["init"]);
      const file = addExport(d);
      writeFileSync(file, 'import { auth } from "@/auth";\nexport async function GET() { const s = await auth(); if (!s) return new Response(null, { status: 401 }); return Response.json([]); }\n');
      expect(run(d, ["hook", "post-tool"], hookIn(d, { file_path: file })).stdout).toBe("");
      expect(run(d, ["hook", "stop"], hookIn(d, {})).status).toBe(0);
    });
  });

  describe("secrets", () => {
    // Assembled at runtime so this repository never holds a string a secret scanner would flag.
    const key = ["sk", "live", "Zq8RwT3vLm9XkP2sYb7NcH4j"].join("_");
    const gitRepo = () => {
      const d = project();
      rmSync(join(d, ".git"), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: d });
      return d;
    };

    it("blocks a commit that adds a hardcoded key, without repeating the key, until the user accepts it", () => {
      const d = project();
      run(d, ["init"]);
      mkdirSync(join(d, "lib"));
      writeFileSync(join(d, "lib/pay.ts"), `export const stripe = new Stripe("${key}");\n`);

      const post = run(d, ["hook", "post-tool"], hookIn(d, { file_path: join(d, "lib/pay.ts") }));
      expect(JSON.parse(post.stdout).hookSpecificOutput.additionalContext).toContain(`lib/pay.ts has a Stripe live secret key written directly in it (sk_live_…${key.slice(-4)})`);

      const commit = run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" }));
      expect(commit.status).toBe(2);
      expect(commit.stderr).toContain("replace it at the provider");
      expect(commit.stderr + commit.stdout).not.toContain(key);
      expect(readFileSync(join(d, ".pawl/baseline.json"), "utf8")).not.toContain(key);

      const id = /\/pawl:accept (\S+)/.exec(commit.stderr)?.[1] ?? "";
      expect(id).toMatch(/^lib\/pay\.ts#stripe-live:/);
      expect(run(d, ["accept", id, "test", "fixture", "key"]).status).toBe(0);
      expect(run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" })).status).toBe(0);
    });

    it("init reports a secret that is already there without blocking on it, and forgets it once removed", () => {
      const d = project();
      mkdirSync(join(d, "lib"));
      writeFileSync(join(d, "lib/pay.ts"), `export const stripe = new Stripe("${key}");\n`);
      const out = run(d, ["init"]).stdout;
      expect(out).toContain("Warning: 1 secret(s) could leak:");
      expect(out).toContain("Stripe live secret key written into lib/pay.ts");
      expect(run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" })).status).toBe(0);

      writeFileSync(join(d, "lib/pay.ts"), "export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);\n");
      expect(run(d, ["hook", "stop"], hookIn(d, {})).status).toBe(0);
      expect(readFileSync(join(d, ".pawl/baseline.json"), "utf8")).not.toContain("stripe-live");
    });

    it("blocks committing a .env that git does not ignore, and lets it go once .gitignore covers it", () => {
      const d = gitRepo();
      run(d, ["init"]);
      writeFileSync(join(d, ".env"), "STRIPE_SECRET_KEY=Zq8RwT3vLm9XkP2sYb7NcH4j\n");
      const commit = run(d, ["hook", "pre-commit"], hookIn(d, { command: "git add -A && git commit -m x" }));
      expect(commit.status).toBe(2);
      expect(commit.stderr).toContain(".env holds STRIPE_SECRET_KEY, and git does not ignore that file");

      writeFileSync(join(d, ".gitignore"), ".env\n");
      const post = run(d, ["hook", "post-tool"], hookIn(d, { file_path: join(d, ".gitignore") }));
      expect(post.stdout).toBe("");
      expect(run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" })).status).toBe(0);
    });
  });

  it("catches a migration that turns RLS off or adds an unprotected table, and lets the user accept the new table", () => {
    const d = mkdtempSync(join(tmpdir(), "pawl-"));
    dirs.push(d);
    cpSync(join(__dirname, "fixtures", "rls-policy-removed", "before"), d, { recursive: true });
    mkdirSync(join(d, ".git"));
    run(d, ["init"]);
    const file = join(d, "supabase/migrations/20240301000000_oops.sql");
    writeFileSync(file, "alter table public.profiles disable row level security;\ncreate table public.invoices (id bigint);\n");

    const post = run(d, ["hook", "post-tool"], hookIn(d, { file_path: file }));
    const context = JSON.parse(post.stdout).hookSpecificOutput.additionalContext as string;
    expect(context).toContain("Row-level security (per-user data access rules) is now off for public.profiles");
    expect(context).toContain("New table public.invoices has row-level security");

    const commit = run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" }));
    expect(commit.status).toBe(2);

    // Only the new table is accepted; the disabled RLS on profiles still blocks the commit.
    expect(run(d, ["accept", "public.invoices", "internal", "table"]).status).toBe(0);
    const after = run(d, ["hook", "pre-commit"], hookIn(d, { command: "git commit -m x" }));
    expect(after.status).toBe(2);
    expect(after.stderr).toContain("public.profiles");
    expect(after.stderr).not.toContain("public.invoices");
  });
});
