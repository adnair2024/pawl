---
# guessed by crumbs split from the section headed
# "v1 scope"; check these before relying on them
paths:
  - "**/middleware.ts"
triggers:
  - scope
---
# v1 scope

## Controls tracked
1. **Supabase RLS** (from `supabase/migrations/*.sql`):
   - RLS enabled per table (`ENABLE ROW LEVEL SECURITY`)
   - Policies per table: count, commands covered, and whether `USING`/`WITH CHECK` is literally `true`
   - Regressions: `DISABLE ROW LEVEL SECURITY`, `DROP POLICY`, a policy loosened to `true`, a new table created without RLS
2. **Next.js route auth** (`app/**/route.ts`, server actions, `middleware.ts`):
   - Per route handler and HTTP method: which auth guard(s) run before the handler body
   - Guards are *learned* at init: any function called at the top of handlers that throws, redirects, or returns 401/403 on a missing session (`auth()`, `getUser()`, `supabase.auth.getUser()`, project-specific helpers)
   - `middleware.ts` matcher coverage
3. **CORS and security headers** (`next.config.*`, `middleware.ts`, route responses):
   - Origin allowlist becoming `*` or reflecting the request origin
   - Removal of CSP, HSTS, X-Frame-Options, or similar headers

## Explicitly out of scope for v1
- Owner/tenant filter detection in queries (the general IDOR problem). This is a stretch goal; do not attempt it until the core is stable.
- Frameworks beyond the list above (Rails, Go, PHP, etc.).
- Network calls, LLM calls, and telemetry. pawl is fully local and deterministic.

