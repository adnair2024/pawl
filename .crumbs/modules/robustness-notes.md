---
# guessed by crumbs split from the section headed
# "Robustness notes"; check these before relying on them
paths:
  - "src/inventory/index.ts"
  - "src/cli.ts"
triggers:
  - robustness
---
# Robustness notes

- Readers are loaded lazily (`src/inventory/index.ts`); each reader's `handles` is duplicated there and a test keeps the copies in sync. A reader that throws is reported as "not fully analyzed" and the others still run.
- Source files over 2 MB are skipped (`readSource`); build/cache folders are not walked.
- Matcher patterns from the repo are refused if they could run exponentially long.
- `cli.ts` enables Node's compile cache and `inventory/index.ts` uses `require` (not `import()`) in the build: both exist only to keep hooks fast.

