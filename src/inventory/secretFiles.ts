/** Which files the secrets reader reads. Kept apart from the reader so the registry can ask without loading it. */

/** `.env`, `.env.local`, `apps/web/.env.production`, ... */
export const ENV_FILE = /(^|\/)\.env(\.[^/]+)?$/;
export const EXAMPLE_ENV = /(^|\/)\.env\.(example|sample|template|dist|defaults?)$|example/i;
export const JS_FAMILY = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|astro)$/;
/** Files that can carry a pasted key and are worth reading. Lock files are long and only hold hashes. */
const TEXT_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|astro|py|rb|go|php|java|kt|swift|rs|cs|sql|sh|bash|zsh|ps1|json|jsonc|ya?ml|toml|ini|cfg|conf|properties|xml|tf|tfvars|md|mdx|txt|html)$/;
const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|Cargo\.lock|go\.sum)$|\.min\.js$/;
export const GITIGNORE = /(^|\/)\.gitignore$/;

export const handlesSecrets = (p: string): boolean => ENV_FILE.test(p) || GITIGNORE.test(p) || (TEXT_FILE.test(p) && !LOCK_FILE.test(p));
