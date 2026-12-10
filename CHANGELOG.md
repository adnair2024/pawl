# Changelog

## 0.2.0

New checks:
- **New routes without an auth check.** A new route whose neighbours all check who is calling, and it does not, gets a warning (never a commit block). Claude is asked once to add the check or confirm the route is public.
- **Secrets.** Provider keys written into files, secret-looking variables with a browser-public prefix (`NEXT_PUBLIC_`, `VITE_`, ...), and credentials in `.env` files git does not ignore. A new one blocks the commit. The baseline stores a hash, never the key.
- **Firebase security rules** (`firestore.rules`, `storage.rules`, `database.rules.json`). A rule that lets more people in, or a new rule open to everyone (including "test mode"), blocks the commit.

Beyond Claude Code:
- **`/pawl:git-hook`** installs a git pre-commit hook so commits from the terminal, editors and git apps are checked too.
- **GitHub Action** (`uses: adnair2024/pawl@main`) checks every pull request. See the README.
- **`pawl check [--base <branch>]`** runs the same check anywhere.

Session start:
- pawl reports protections that got weaker outside Claude Code, and takes in new or stronger ones (`/pawl:config refresh-on-start on|off`).
- In a project with no baseline that pawl can protect, it suggests `/pawl:init`.

If you use the git hook, run `/pawl:git-hook` again after updating.

## 0.1.0

First release: route and page auth (Next.js, Express, FastAPI, Flask, Django), Next.js middleware, Supabase row-level security, CORS and security headers; `/pawl:init`, `/pawl:accept`, `/pawl:status`, `/pawl:log`.
