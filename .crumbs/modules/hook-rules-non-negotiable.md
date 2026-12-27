---
# guessed by crumbs split from the section headed
# "Hook rules (non-negotiable)"; check these before relying on them
triggers:
  - hook
  - non-negotiable
---
# Hook rules (non-negotiable)

- **Fail open on our own errors.** If pawl crashes, can't parse a file, or the baseline is missing, exit 0 and print a visible warning. A broken security tool must never brick the user's session.
- **Fail closed on a real regression at commit time.** Exit 2 with a stderr message Claude can act on.
- **Fast.** PostToolUse must finish in under 300 ms on a typical project. Only the Stop and commit hooks may do a full scan.
- **Messages are written for Claude and for a non-developer.** Each regression message names the file, the control, what changed, how to restore it, and how to accept it if intended. No jargon without a one-line explanation.
- **Never silently disengage.** An empty, corrupt, or newer-version baseline is an error state shown to the user, not a pass.
- Never modify user code. pawl reports; Claude or the user fixes.

