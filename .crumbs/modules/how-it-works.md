---
# guessed by crumbs split from the section headed
# "How it works"; check these before relying on them
paths:
  - ".pawl/**"
triggers:
  - works
---
# How it works

1. **`/pawl:init`** scans the repo and writes the baseline to `.pawl/baseline.json` (committed to the repo).
2. **PostToolUse hook** on `Edit|Write|MultiEdit`: re-inventories only the touched files and **warns** Claude on regressions. It never blocks here.
3. **Stop hook**: full compare against the baseline. Feeds regressions back to Claude so it can restore the control.
4. **PreToolUse hook** on `Bash` matching `git commit`: **blocks** the commit if any unaccepted regression exists in what is about to be committed (`src/staged.ts`: a plain commit is checked against a temporary checkout of the index, `-a` against the files on disk, anything that also stages files against both), or if `.pawl/baseline.json` was lowered since `HEAD` without a new ledger entry.
4b. **PreToolUse guard** on `Bash|Edit|Write|MultiEdit`: stops Claude from running `accept`/`init` or writing to `.pawl/`. Read-only looks (`cat`, `ls`, `git diff`...) pass. This prevents mistakes, not a determined bypass.
5. **`/pawl:accept <control-id> <reason>`** (handled by a `UserPromptSubmit` hook on the raw prompt text, so quotes, `$` and backticks in the reason are safe and only a real user prompt can trigger it) is the only way to lower the baseline. It appends to `.pawl/ledger.jsonl` (timestamp, control, before, after, reason) and updates the baseline.
6. **`/pawl:status`** shows the current inventory, pending regressions, and recent ledger entries.
7. **Audit log** (`.pawl/audit.jsonl`, separate from the accept ledger): the PostToolUse hook appends one line per `Edit|Write|MultiEdit` (any file in the project, tracked or not) before the tracked-file early return. `/pawl:log [count]` prints recent entries compactly; `/pawl:log sync` appends git commits (sha, author, subject, per-file numstat, `claude` flag from a Claude/Anthropic `Co-Authored-By` trailer) not already logged, deduped by sha; `--since <date>` is passed to `git log --since` to skip old history. Logging never throws and never affects hook exit codes.

