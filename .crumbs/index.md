# pawl

> A pawl is the part of a ratchet that stops it from slipping backward.

pawl is a Claude Code plugin that stops AI-assisted edits from silently weakening an app's security controls. It snapshots the controls a project already has (auth guards, Supabase row-level security, CORS, security headers) and blocks any change that removes or loosens one, unless the user explicitly accepts it with a reason.

## Target user and stack (v1)

- People who build mostly by prompting Claude Code, often non-developers.
- **JavaScript/TypeScript and Python backends.** First-class: Next.js (App Router), Express, FastAPI, Flask, Django, plus Supabase for RLS. Each language lives behind a common inventory interface (`src/inventory/<lang>/`), so adding a framework never touches `compare.ts`, `baseline.ts`, or the hooks.

## Distribution

- `dist/` is **committed** (tsc output) so the plugin installs straight from git. Run `npm run build` before committing source changes; `npm test` rebuilds it too, so a stale `dist/` shows up as a diff.
- Native parsers (`@ast-grep/napi`, `@ast-grep/lang-python`) are runtime dependencies installed by a `SessionStart` hook (`npm install --omit=dev` in the plugin root, skipped when already present). Until that finishes, hooks fail open with a visible message.

## Performance note

Every plugin command runs `node --liftoff-only dist/cli.js`. The Postgres parser (`libpg-query`, WASM) otherwise makes the process take ~500 ms longer to exit, because V8 waits on background optimization of the WASM at shutdown. The flag only affects WebAssembly, which nothing else here uses. Keep it on any new command that can reach the SQL reader.

## Conventions

- Small commits with descriptive messages. One regression type per PR.
- No `any` in TypeScript. Strict mode on.
- Update this file whenever scope, layout, or hook behavior changes.

## Modules

- why-this-exists: Why this exists
- v1-scope: v1 scope
- how-it-works: How it works
- repo-layout: Repo layout
- headers-and-cors-semantics: Headers and CORS semantics
- robustness-notes: Robustness notes
- tech-choices: Tech choices
- hook-rules-non-negotiable: Hook rules (non-negotiable)
- testing: Testing
