---
# guessed by crumbs split from the section headed
# "Repo layout"; check these before relying on them
paths:
  - ".claude-plugin/plugin.json"
  - "hooks/hooks.json"
  - "commands/**"
  - "skills/pawl/SKILL.md"
  - "src/**"
  - ".pawl/baseline.json"
  - "test/**"
triggers:
  - repo
---
# Repo layout

```
.claude-plugin/plugin.json   # manifest
hooks/hooks.json             # hook registration
commands/                    # /pawl:init, /pawl:accept, /pawl:status
skills/pawl/SKILL.md         # tells Claude how to respond to pawl output
src/
  cli.ts                     # thin launcher: loads main.ts inside a try so missing deps fail open
  main.ts                     # entry point the hooks call (init, status, accept, hook <post-tool|stop|pre-commit|guard|prompt>)
  check.ts                   # scan + compare + init/accept/ratchet
  guard.ts                   # block Claude from accept/init/.pawl edits; detect hand-lowered baselines
  staged.ts                  # check what a commit will record (temporary checkout of the index)
  report.ts                  # regression messages
  files.ts                   # project file walk
  frameworks.ts              # detect frameworks from manifests; init warns about uncovered ones
  inventory/
    supabaseRls.ts           # Supabase RLS: replays supabase/migrations/*.sql in order via libpg-query (the real Postgres parser)
    nextRoutes.ts            # Next.js route + server action guards (ast-grep)
    expressRoutes.ts         # Express routes; guards from mounts, router.use, route middleware, inline req.user checks
    fastapiRoutes.ts         # FastAPI routes; Depends() from decorators, params, APIRouter(), include_router(); learns guards from project dependency definitions
    flaskRoutes.ts           # Flask routes; decorators below @route, blueprint/app before_request, inline abort(401)
    djangoRoutes.ts          # Django views: decorators, mixins (order-aware), DRF permission_classes, REST_FRAMEWORK defaults, MIDDLEWARE
    pyShared.ts              # Python parsing + guard-learning helpers (shared by FastAPI/Flask/Django)
    factsCache.ts            # per-file parse cache in the OS temp dir (keeps hooks fast)
    jsGuards.ts              # guard-learning helpers shared by all JS/TS readers
    nextMiddleware.ts        # Next.js middleware/proxy: guards it runs + which app routes its config.matcher covers (path-to-regexp compiler, helper lookup)
    jsHeaders.ts             # JS/TS headers + CORS: next.config headers(), middleware, cors(), helmet(), setHeader, vercel.json, _headers
    pyHeaders.ts             # Python headers + CORS: Starlette CORSMiddleware, Flask-CORS, Talisman, Django SECURE_*/MIDDLEWARE/CORS_* settings
    headerNames.ts           # tracked header list, project-wide header / per-file CORS control building
  compare.ts                 # baseline vs. current → regressions
  baseline.ts                # read/write .pawl/baseline.json
  ledger.ts                  # append-only accept log
  audit.ts                   # audit log: record edits, sync commits from git, format entries
test/
  fixtures/                  # small Next.js + Supabase apps, one per regression type
```

