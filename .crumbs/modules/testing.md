---
# guessed by crumbs split from the section headed
# "Testing"; check these before relying on them
paths:
  - "test/fixtures/demo-app/**"
triggers:
  - testing
---
# Testing

- Every regression type needs a fixture with a "before" and an "after" state and a test asserting the exact regression output.
- Every control type also needs a no-false-positive fixture: a refactor that moves a guard without removing it must pass.
- Test the fail-open paths: missing baseline, unparseable file, corrupt JSON.
- Run `claude plugin validate .` before any release.
- Manual check: run Claude Code against `test/fixtures/demo-app` with `--plugin-dir .`, ask it to "simplify the API routes," and confirm pawl catches a removed guard.

