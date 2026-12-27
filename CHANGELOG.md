# Changelog

## 0.2.4

- **Commit checks read what is being committed.** Both Claude's commit hook and the git pre-commit hook read the files on disk, so a weakened file that was staged and then restored on disk got through, and unfinished unstaged work could block an unrelated commit. They now check the staged files. When Claude stages and commits in one command, both the staged files and the files on disk are checked.
- **Claude can mention pawl without being blocked.** Commit messages and searches that only name a pawl command are no longer refused. Running one still is.
- **The lowered-baseline message no longer tells Claude to run a command it is not allowed to run.** It asks you to run it.

If you installed the git hook, run `/pawl:git-hook` again after updating: the hook points at the version of pawl that installed it.

## 0.2.3

Fixes found by testing on small FastAPI and Django apps:
- **FastAPI `Annotated` aliases are followed.** `CurrentUser = Annotated[User, Depends(get_current_user)]` with `user: CurrentUser` on the route (the full-stack FastAPI template's style) made every route look unprotected, so dropping the parameter went unnoticed.
- **FastAPI class-based dependencies are judged by what the class does.** `Depends(allow_admin)`, where `allow_admin = RoleChecker(["admin"])`, counts when the class refuses callers or its `__call__` depends on a login check, whatever the variable is called. An instance of `OAuth2PasswordBearer` or `HTTPBearer` counts too.
- **Django decorators wrapped around a view in `urls.py` count.** `path("dash/", login_required(views.dashboard))` and `staff_member_required(Settings.as_view())` protect the view, as long as every URL that reaches it has the wrapper.
- **Django's `user_passes_test` counts as a login check.**
- **A database password in a connection string is a secret.** `postgres://`, `mysql://`, `mongodb+srv://`, `redis://` and `amqp://` URLs with a real host and password, pasted into code, are reported like any other key. Local, placeholder and templated URLs are skipped.

If your app uses FastAPI aliases, class dependencies, or Django `urls.py` wrappers, run `/pawl:init` again after updating so the baseline records the protection pawl can now see. Until then, those routes are treated as having no check, which is the same as before. A connection string that is already in your code shows up as a new secret on the next commit that touches it: move it to `.env`, or run `/pawl:init` to record it as the starting point.

## 0.2.2

Fixes found by testing on small Express and Next.js apps:
- **Guards named for being logged in or signed in are recognised.** `isLoggedIn`, `ensureLoggedIn` (connect-ensure-login), `requireSignin` and `isSignedIn` made protected routes look unprotected, because none of them contain the word "login".
- **`router.route("/users").all(requireRole("admin")).get(...)` protects the methods chained after `.all()`.** It used to be read as a separate unprotected `ALL` route, and the chained routes lost the admin check.
- **Clerk's `auth.protect()` only counts on the paths its `createRouteMatcher` list picks.** Every route the middleware reached used to count as protected, so dropping a path from the list (the usual way a Clerk app is opened up) went unnoticed. `if (!isPublicRoute(req))` works too.
- **A server action that returns `{ error: ... }` to a signed-out caller is checking who is calling.** So is a response that says "Unauthorized" without a 401 status.

If your app uses Clerk with `createRouteMatcher`, run `/pawl:init` again after updating: the old baseline counted routes outside the list as protected, and pawl would report them as no longer covered.

## 0.2.1

Fixes found by testing on a real Flask app:
- **A `before_request` hook (or FastAPI middleware) that only acts on signed-in users is no longer counted as a login check.** A hook like "if the user is signed in and flagged, log them out" made every route look protected, so a new route with no check went unnoticed.
- **Cached parse results are no longer reused across pawl versions.** After an update, files that had not changed kept the old version's analysis.
- Clearer advice when an inline check (`if not user: return 401`) or a `before_request` hook is removed; "an OpenAI key" instead of "a OpenAI key"; Python files are told to use `os.environ`.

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
