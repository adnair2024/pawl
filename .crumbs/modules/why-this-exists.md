---
# guessed by crumbs split from the section headed
# "Why this exists"; check these before relying on them
triggers:
  - exists
---
# Why this exists

Vibe-coded apps tend to get *less* secure over time. The fix-it loop quietly deletes protections during refactors: a route loses its auth check, a migration disables RLS, CORS becomes `*`. Existing tools mostly scan for bad patterns that exist ("findings"). pawl baselines the good things that exist ("controls") and refuses to let them regress.

**Positioning against existing tools:**
- **Skylos** (`SKY-L021`): line-based, fixed list of decorator names, Python-first, no Supabase/Next.js, misses tenant filters and CORS. pawl is structural, learns project-specific guards, and targets the JS/Supabase stack.
- **Anthropic's security-guidance plugin**: LLM review that feeds findings back but does not block. pawl is deterministic and can hard-block. The two should run side by side without conflict.

