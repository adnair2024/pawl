---
description: Check commits made outside Claude Code too (terminal, editor, git apps) with a git pre-commit hook
argument-hint: [--remove]
allowed-tools: Bash(node:*)
disable-model-invocation: true
---

!`node --liftoff-only "${CLAUDE_PLUGIN_ROOT}/dist/cli.js" git-hook $ARGUMENTS`

The output above is the result. Tell the user in one or two plain sentences what happened. If it asks them to add a line to an existing hook, show that line exactly and say which file it goes in. If the hook was installed, mention that a teammate needs to run /pawl:git-hook on their own machine (git does not share hooks), and that the GitHub Action in the README checks pull requests for everyone.
