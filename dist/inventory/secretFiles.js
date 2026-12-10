"use strict";
/** Which files the secrets reader reads. Kept apart from the reader so the registry can ask without loading it. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.handlesSecrets = exports.GITIGNORE = exports.JS_FAMILY = exports.EXAMPLE_ENV = exports.ENV_FILE = void 0;
/** `.env`, `.env.local`, `apps/web/.env.production`, ... */
exports.ENV_FILE = /(^|\/)\.env(\.[^/]+)?$/;
exports.EXAMPLE_ENV = /(^|\/)\.env\.(example|sample|template|dist|defaults?)$|example/i;
exports.JS_FAMILY = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|astro)$/;
/** Files that can carry a pasted key and are worth reading. Lock files are long and only hold hashes. */
const TEXT_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|astro|py|rb|go|php|java|kt|swift|rs|cs|sql|sh|bash|zsh|ps1|json|jsonc|ya?ml|toml|ini|cfg|conf|properties|xml|tf|tfvars|md|mdx|txt|html)$/;
const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|Cargo\.lock|go\.sum)$|\.min\.js$/;
exports.GITIGNORE = /(^|\/)\.gitignore$/;
const handlesSecrets = (p) => exports.ENV_FILE.test(p) || exports.GITIGNORE.test(p) || (TEXT_FILE.test(p) && !LOCK_FILE.test(p));
exports.handlesSecrets = handlesSecrets;
