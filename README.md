# pawl

> A pawl is the part of a ratchet that stops it from slipping backward.

**pawl stops Claude Code from quietly weakening your app's security.**

When you build by prompting, the "fix it" loop tends to delete protections without anyone noticing: a route loses its login check during a refactor, a database migration turns row-level security off, a Firebase rule goes back to "test mode", CORS becomes `*`. pawl takes a snapshot of the protections your app already has, then warns Claude the moment an edit removes or loosens one, and **blocks the commit** unless you explicitly accept the change with a reason.

It also catches the two mistakes new apps make most: a **new route that forgot the login check** its neighbours have, and a **secret key** pasted into code, given a browser-public name, or left in a `.env` file git does not ignore.

It is deterministic and runs entirely on your machine: no LLM calls, no telemetry, no network calls while it checks your code.

## Install

In Claude Code:

```
/plugin install pawl --marketplace adnair2024/pawl
```

(or `/plugin marketplace add adnair2024/pawl`, then `/plugin install pawl@pawl`).

**Requirements:** Node.js 20 or newer and git. On Windows, Claude Code runs hooks through Git Bash.
The first session after installing runs a one-time `npm install` inside the plugin folder (needs internet once); until it finishes, pawl tells you it could not start and skips its checks.

## Use it

1. In your project, run **`/pawl:init`**. pawl records what is protected today in `.pawl/baseline.json` and tells you what it found, including anything already risky (tables with row-level security off, CORS open to every website).
2. **Commit the `.pawl/` folder** so the baseline travels with your code.
3. Carry on building. From now on:
   - **After every edit** pawl re-checks the touched files and tells Claude if a protection got weaker.
   - **When Claude finishes** a turn, pawl checks the whole project and sends anything weaker back to Claude to fix.
   - **When a session starts** pawl reports anything weaker than the baseline (changed outside Claude Code, or left unresolved last time) so Claude raises it with you first. It also takes in protections that are new or stronger since last time, such as a teammate's guarded routes. It never lowers anything. Turn that refresh off with `/pawl:config refresh-on-start off`; the report stays on.
   - **Before `git commit`** pawl blocks the commit if a protection is weaker than the baseline, or a new secret could leak. It reads what is about to be committed: the staged files, plus the files on disk when the command also stages them.
   - **A new route with no auth check** among routes that all have one gets a warning, never a block. Claude hears about it after the edit and once more when it finishes the turn, so it either adds the check or tells you the route is public on purpose. After that pawl records the route and does not ask again.
4. If you *want* a change that lowers protection, run **`/pawl:accept <control-id> <reason>`**. The reason is written to `.pawl/ledger.jsonl`, which is committed, so it shows up in code review.
5. **`/pawl:status`** shows what is tracked, what is currently weaker, and recently accepted changes.
6. **`/pawl:git-hook`** also checks commits you make outside Claude Code (terminal, VS Code, GitHub Desktop) with a regular git pre-commit hook, which reads the staged files. It never overwrites a hook you already have; if you use husky or another hook manager, it prints the one line to add instead. Each teammate runs it once on their own machine, because git does not share hooks. `/pawl:git-hook --remove` takes it out.
7. **`/pawl:config`** shows this project's settings (stored in `.pawl/config.json`, committed so the team shares them).
8. **`/pawl:log [count]`** prints the audit log: every file Claude edited (tool, lines added/removed) and, after `/pawl:log sync`, every git commit (flagged `[claude]` when co-authored by Claude). The log is `.pawl/audit.jsonl`. It is append-only, and Claude cannot write to it. `sync` only adds commits that are not logged yet, so it is safe to repeat; `/pawl:log sync --since "2 weeks ago"` skips older history.

Only you can accept: Claude is blocked from running `accept`, from re-running `init`, from editing anything inside `.pawl/`, and from removing or bypassing the git hook once you install it.

## Check pull requests (GitHub Actions)

To check every pull request, including ones written without Claude, add `.github/workflows/pawl.yml`:

```yaml
name: pawl
on: [pull_request, push]
jobs:
  pawl:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # lets pawl compare the baseline with the target branch
      - uses: adnair2024/pawl@main
```

The check fails when a protection is weaker than the committed baseline, a new secret could leak, or `.pawl/baseline.json` was lowered without a reason in `.pawl/ledger.jsonl`. Problems show up as notes on the changed files. New routes without an auth check are shown as warnings and do not fail the check.

The same check runs anywhere with `node <pawl>/dist/cli.js check` (add `--base <branch>` to compare the baseline with a branch). It exits 1 when something is weaker. Like the hooks, it never fails because of pawl's own errors.

## What it protects

| Area | What pawl notices |
|---|---|
| **Route and page auth** | A route or server action that stopped checking who is calling. Learns your own helper functions, not just a fixed list of names. In FastAPI that includes `Annotated` aliases (`user: CurrentUser`) and role-checker classes; in Django, decorators wrapped around a view in `urls.py` (`login_required(views.dashboard)`). |
| **Next.js middleware** | The middleware's auth check was removed, deleted, or its `matcher` was narrowed so some routes skip it. With Clerk, a path dropped from the `createRouteMatcher` list around `auth.protect()` counts too. |
| **Supabase** (`supabase/migrations`) | Row-level security switched off, a policy dropped, a policy loosened to `true`, a new table with RLS off. |
| **CORS** | An allowed-origins list becoming `*`, or echoing back whichever website asks; a new file that does either. |
| **Security headers** | CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy and the Cross-Origin-* headers disappearing from the whole project. Library defaults count (`helmet()`, Talisman, Django's middleware). |
| **Firebase** (`firestore.rules`, `storage.rules`, `database.rules.json`) | A rule that lets more people in than before, per operation (read, list, create, update, delete): from the data's owner to any signed-in user, or to anyone at all. "Test mode" rules (`request.time < timestamp.date(...)`, `now < ...`) count as open. A new rule open to everyone, like a catch-all `/{document=**}`. Functions in the rules are followed. If the app uses Firebase but keeps no rules file, `/pawl:init` says so. |
| **New routes** (warning) | A new route with no auth check, when its nearest neighbours (same file, then same folder or URL prefix, then the whole project) all have one. Protection by Next.js middleware counts. Quiet if the area already has a public route. |
| **Secrets** | A provider key written into a file (Stripe, OpenAI, Anthropic, AWS, GitHub, Slack, Supabase secret and `service_role` keys, SendGrid, Groq, Hugging Face, private keys), and a database password inside a connection string (`postgres://`, `mysql://`, `mongodb+srv://`, `redis://`) that points at a real host. A secret-looking variable with a browser-public prefix (`NEXT_PUBLIC_`, `VITE_`, `REACT_APP_`, `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `GATSBY_`, SvelteKit `PUBLIC_`), which ships it to every visitor. A credential in a `.env` file that git does not ignore or already tracks. Files git ignores are left alone. The baseline stores a short hash, never the key. |

Frameworks: **Next.js (App Router), Express, FastAPI, Flask, Django**, plus Supabase and Firebase.
Languages: TypeScript, JavaScript, Python, SQL, Firebase rules.

Moving a protection somewhere else, renaming a variable, or reformatting a check is **not** flagged. Removing it, or making it weaker, is.

## What it does not do

pawl is a ratchet, not a scanner. It mostly guards controls that already exist. The new-route and secret checks catch two common mistakes in new code, but pawl does not find vulnerabilities in general, and it does not replace a security review.

- It recognises protections by structure and by what your helper functions do. A custom check with an unusual shape, or a guard defined in a library pawl cannot read, may be missed.
- Not covered yet: other frameworks (Fastify, Koa, Hono, NestJS, Rails, Go, ...), the Next.js Pages Router, owner/tenant filters in database queries (the general "IDOR" problem), and the *values* of headers (removal is caught; weakening a CSP is not).
- Routes registered dynamically (in loops, by string) are not seen.
- The new-route check compares a route to its neighbours; in a project where no route checks auth yet, there is nothing to compare to and it stays quiet.
- Secrets are recognised by the formats their providers publish. A password or a key with no fixed prefix is only caught when it sits in a `.env` file under a credential-like name, or inside a database connection string. pawl does not search git history: a key that was committed before is still in it, so replace it at the provider.
- Secrets pawl finds at `/pawl:init` are reported but not blocked, like everything else that is already there.
- Firebase rules edited only in the Firebase console are invisible to pawl; keep them in the repository (`firebase init firestore`). pawl judges who a condition lets in from its shape: `true` and test mode are open, `request.auth != null` is any signed-in user, anything that looks at the user's id or the data counts as restricted. It does not check that such a condition is actually correct.
- The git hook and `pawl check` look at the files on disk, not only what is staged.
- A file pawl cannot parse is reported as "not checked" and **never treated as safe**. If a tracked file has a syntax error at commit time, the commit is blocked.
- The guard against Claude changing the baseline stops mistakes and well-meaning shortcuts. It is not tamper-proof against a determined workaround; review `.pawl/` changes in your commits like any other code.

## Updates

pawl updates when its version number changes; see [CHANGELOG.md](CHANGELOG.md). Run `/plugin marketplace update pawl` to fetch the latest. After an update, run `/pawl:git-hook` again if you use the git hook, because the plugin's folder moves with each version.

## When something looks wrong

- **"pawl could not start"**: restart Claude Code so the first-run setup can finish (needs internet once).
- **"no baseline"**: run `/pawl:init` in the project root.
- **Blocked commit you did not expect**: read the message. It names the file, what changed, how to restore it, and the exact `/pawl:accept` line if the change was intended.
- **pawl itself crashes**: it fails open. You see a warning and your session continues; it never blocks your work because of its own bug.

## For contributors

```
npm install
npm test         # builds dist/ and runs the suite
npm run typecheck
claude plugin validate .
```

`dist/` is committed so the plugin installs straight from git. Run `npm run build` (or `npm test`) before committing source changes; CI fails if `dist/` is stale.

Design rules every change must keep:

- **Fail open on our own errors.** If pawl crashes, cannot parse something, or the baseline is missing, it prints a visible warning and exits 0. A broken security tool must never brick a session. An empty, corrupt or newer-version baseline is shown as an error, never as a pass.
- **Fail closed on a real regression at commit time** (exit 2, with a message Claude and a non-developer can act on).
- **Fast.** The post-edit hook must stay well under 300 ms on a typical project; only the stop and commit hooks may do a full scan. Readers load lazily and parse results are cached.
- **Structural, not regex.** Source is parsed (ast-grep for JS/TS/Python, the real Postgres parser for SQL). Anything unparseable is reported as unparsed, never as safe. The one exception is the secrets reader: a pasted key leaks from a README or a JSON file just the same, so it reads text, and stays precise by matching only published key formats and skipping placeholders.
- **Never store or repeat a secret.** Baselines, ledgers and messages carry a hash and a masked preview (`sk_live_…9f2c`). Tests assemble fake keys at runtime so this repository never holds one.
- **Never modify user code.** pawl reports; Claude or the user fixes.
- **Every regression type has a before/after fixture with the exact message asserted, and a no-false-positive fixture** (a refactor that keeps the protection must pass).
