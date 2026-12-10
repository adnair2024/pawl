---
description: Show or change pawl's settings for this project (refresh-on-start on|off)
argument-hint: [refresh-on-start on|off]
allowed-tools: Bash(node:*)
disable-model-invocation: true
---

!`node --liftoff-only "${CLAUDE_PLUGIN_ROOT}/dist/cli.js" config $ARGUMENTS`

The output above is the result. Tell the user in one plain sentence what the setting now is. For refresh-on-start, explain if useful: when on, each session start takes in protections that are new or stronger since last time (it never lowers anything); when off, the baseline only moves when a Claude turn ends. Either way, pawl reports at session start anything that got weaker outside Claude Code.
