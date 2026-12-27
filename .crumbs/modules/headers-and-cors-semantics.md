---
# guessed by crumbs split from the section headed
# "Headers and CORS semantics"; check these before relying on them
triggers:
  - headers
  - cors
  - semantics
---
# Headers and CORS semantics

- **Headers are project-wide:** `header:<Name>` is present if any non-test file sets it, so moving a header between files is not a regression. Library defaults count (`helmet()`, `Talisman(app)`, Django's `SecurityMiddleware` / `XFrameOptionsMiddleware`).
- **CORS is per file:** `<file>#cors` holds the most permissive origin rule in that file (`none < allowlist < reflect < wildcard`). Widening is a regression; a *new* file with a wildcard or reflecting rule is too. Removing CORS entirely is stricter, so it is not flagged.
- **Echoing the request origin** counts as `reflect` only when no allowlist check surrounds it.
- Test and fixture paths (`isTestPath`) never count as protection.

