---
# guessed by crumbs split from the section headed
# "Tech choices"; check these before relying on them
triggers:
  - tech
  - choices
---
# Tech choices

- **TypeScript on Node.** The target users already have Node installed, so there's no extra runtime.
- **ast-grep (`@ast-grep/napi`)** for TS/TSX parsing. Do not use regexes on source code.
- **A SQL parser** for migrations, not regexes. If a statement can't be parsed, report it as "unparsed," never as safe.
- Minimal dependencies. Every dependency gets justified in the PR that adds it.

