import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isTestPath, listFiles, readSource } from "../files";
import type { Control, Inventorier, Inventory } from "../types";
import { ENV_FILE, EXAMPLE_ENV, GITIGNORE, JS_FAMILY, handlesSecrets } from "./secretFiles";

type Secret = Extract<Control, { kind: "secret" }>;

/**
 * Secrets in the wrong place. Unlike the other readers this one works on text, not a syntax tree:
 * a key pasted into a JSON file, a README or a comment leaks just the same. To stay precise it only
 * recognises keys by the formats their providers publish (a fixed prefix and length), and skips
 * values that look like placeholders. A generic high-entropy string is not reported.
 */

interface TokenFormat {
  slug: string;
  label: string;
  /** Where to revoke it, for the message. */
  provider: string;
  re: RegExp;
  /** Extra check on a match (a JWT is only a problem if it is a service_role key). */
  accept?: (match: string) => boolean;
  /** Text after the match to hash too, when the match itself is the same for every key (PEM headers). */
  tail?: number;
}

const supabaseServiceRole = (jwt: string): boolean => {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")) as { role?: unknown };
    return payload.role === "service_role";
  } catch {
    return false;
  }
};

/** Hosts that only exist on the developer's machine or in docs. A docker service name has no dot. */
const NOT_REAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?|[^.]+|.*\.(local|localhost|test|invalid|example)|(.*\.)?example\.(com|org|net))$/i;
/** Passwords written as a stand-in: `password`, `PASSWORD`, `[YOUR-PASSWORD]`, `<password>`, `${DB_PASSWORD}`. */
const PLACEHOLDER_PASSWORD = /^(pass(word)?|passwd|pwd|secret|pw|admin|root|postgres|changeme|test|user|[[<{$%].*)$/i;

/** `postgres://user:pass@db.abc.supabase.co`: a real host with a real-looking password in it. */
const connectionString = (url: string): boolean => {
  const m = /^[a-z+]+:\/\/[^:]+:([^@]+)@([^:/?#]+)/i.exec(url);
  const [, password = "", host = ""] = m ?? [];
  return !!m && password.length >= 6 && !PLACEHOLDER_PASSWORD.test(decodeURIComponent(password.replace(/%(?![0-9a-f]{2})/gi, "%25"))) && !NOT_REAL_HOST.test(host);
};

const TOKENS: TokenFormat[] = [
  { slug: "stripe-live", label: "Stripe live secret key", provider: "Stripe dashboard (Developers > API keys)", re: /\b[rs]k_live_[0-9A-Za-z]{20,}/g },
  { slug: "openai", label: "OpenAI API key", provider: "OpenAI dashboard (API keys)", re: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}/g },
  { slug: "anthropic", label: "Anthropic API key", provider: "Claude Console (API keys)", re: /\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{20,}/g },
  { slug: "aws", label: "AWS access key", provider: "AWS IAM console", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { slug: "github", label: "GitHub token", provider: "GitHub settings (Developer settings > Tokens)", re: /\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{50,}/g },
  { slug: "slack", label: "Slack token", provider: "Slack app settings", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { slug: "supabase-secret", label: "Supabase secret key", provider: "Supabase dashboard (Project settings > API keys)", re: /\bsb_secret_[A-Za-z0-9_-]{20,}/g },
  {
    slug: "supabase-service-role",
    label: "Supabase service_role key (bypasses row-level security)",
    provider: "Supabase dashboard (Project settings > API keys)",
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    accept: supabaseServiceRole,
  },
  { slug: "sendgrid", label: "SendGrid API key", provider: "SendGrid settings (API keys)", re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/g },
  { slug: "groq", label: "Groq API key", provider: "Groq console (API keys)", re: /\bgsk_[A-Za-z0-9]{40,}/g },
  { slug: "huggingface", label: "Hugging Face token", provider: "Hugging Face settings (Access tokens)", re: /\bhf_[A-Za-z0-9]{30,}/g },
  {
    slug: "database-url",
    label: "database password (in a connection string)",
    provider: "your database host (reset the database user's password)",
    re: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|amqps?)(?:\+[a-z0-9]+)?:\/\/[^\s:@/'"`]+:[^\s@/'"`]+@[^\s/:'"`?#]+/g,
    accept: connectionString,
  },
  { slug: "private-key", label: "private key", provider: "the service that issued it", re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----/g, tail: 80 },
];

/** Values people put in docs and templates instead of a real key. */
const PLACEHOLDER = /x{5,}|X{5,}|\*{4,}|\.{3}|example|your[_-]?|placeholder|dummy|fake|redacted|changeme|0{8,}|1234567|abcdefg/i;

const looksReal = (token: string, f: TokenFormat): boolean => {
  if (f.slug === "private-key" || f.slug === "supabase-service-role") return true;
  if (PLACEHOLDER.test(token)) return false;
  return new Set(token).size >= 10; // a prefix followed by one repeated letter is not a key
};

const fingerprint = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 12);
/** The provider prefix and the last four characters: `sk_live_…9f2c`, `AKIA…MPLE`. */
const mask = (token: string): string =>
  token.startsWith("-----") ? token : token.includes("://") ? token.replace(/:\/\/([^:]+):[^@]+@/, "://$1:…@") : `${/^[A-Za-z]+[_-](?:[a-z]+[_-])?/.exec(token)?.[0] ?? token.slice(0, 4)}…${token.slice(-4)}`;

/**
 * Browser-public prefixes: bundlers build any variable named like this into the JavaScript every
 * visitor downloads. `PUBLIC_` is SvelteKit's; the word boundary keeps it from matching inside NEXT_PUBLIC_.
 */
const PUBLIC_VAR = /\b(NEXT_PUBLIC_|NUXT_PUBLIC_|EXPO_PUBLIC_|REACT_APP_|VITE_|GATSBY_|PUBLIC_)([A-Z0-9_]+)\b/g;
/** What comes right before a variable name when code reads it: `process.env.`, `import.meta.env.`, `env["`. */
const ENV_ACCESS = /\benv(\.|\[\s*["'`])$/;
/** Names that only a secret has. Publishable, anon and map keys are public by design and do not match. */
const SECRET_NAME = /SECRET|SERVICE_ROLE|PRIVATE_KEY|PASSWORD|PASSWD|DATABASE_URL|DB_URL|AUTH_TOKEN|(^|_)(OPENAI|ANTHROPIC|CLAUDE|GROQ|MISTRAL|COHERE|REPLICATE|TOGETHER|PERPLEXITY|DEEPSEEK|XAI|GEMINI|ELEVENLABS|RESEND|SENDGRID)(_API)?_(KEY|TOKEN)$/;
/** In a .env file, the names that hold credentials (a broader net, since the whole file may be published). */
const ENV_SECRET_NAME = /SECRET|PASSWORD|PASSWD|PRIVATE_KEY|SERVICE_ROLE|CREDENTIAL|(^|_)(API_)?KEY$|TOKEN$|DATABASE_URL|DB_URL|_DSN$|CONNECTION_STRING/;
const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const LOCAL_VALUE = /\b(localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal)\b/;

const envValue = (raw: string): string => {
  const v = raw.trim();
  const q = v[0];
  if ((q === '"' || q === "'" || q === "`") && v.lastIndexOf(q) > 0) return v.slice(1, v.lastIndexOf(q));
  return v.replace(/\s+#.*$/, "").trim();
};

interface Finding {
  control: Secret;
  /** Findings in a git-ignored file never reach the repository, so they are dropped. Public-env ones leak through the bundle instead. */
  needsTracking: boolean;
}

/** All findings in one file's text. Pure, for tests. */
export function findSecrets(file: string, text: string): Finding[] {
  const out: Finding[] = [];
  const isEnv = ENV_FILE.test(file);
  const isExample = isEnv && EXAMPLE_ENV.test(file.split("/").pop() ?? "");
  const tokenLines = new Set<number>();
  const lineAt = (i: number): number => text.slice(0, i).split("\n").length;

  for (const f of TOKENS) {
    // In a .env file a connection string is already reported by its variable name (DATABASE_URL).
    if (isEnv && f.slug === "database-url") continue;
    f.re.lastIndex = 0;
    for (let m = f.re.exec(text); m; m = f.re.exec(text)) {
      const token = m[0];
      if ((f.accept && !f.accept(token)) || !looksReal(token, f)) continue;
      tokenLines.add(lineAt(m.index));
      const material = f.tail ? text.slice(m.index, m.index + token.length + f.tail) : token;
      out.push({
        control: { kind: "secret", id: `${file}#${f.slug}:${fingerprint(material)}`, file, what: "hardcoded", label: f.label, preview: mask(token) },
        needsTracking: true,
      });
    }
  }

  // Test code is not bundled for the browser, and a name only leaks where it is read from the environment.
  if ((JS_FAMILY.test(file) && !isTestPath(file)) || isEnv) {
    const svelteImport = /\$env\/(static|dynamic)\/public/.test(text);
    PUBLIC_VAR.lastIndex = 0;
    for (let m = PUBLIC_VAR.exec(text); m; m = PUBLIC_VAR.exec(text)) {
      if (!SECRET_NAME.test(m[2] ?? "")) continue;
      if (!isEnv && !svelteImport && !ENV_ACCESS.test(text.slice(Math.max(0, m.index - 24), m.index))) continue;
      out.push({ control: { kind: "secret", id: `public-env:${m[0]}`, file, what: "public-env", label: m[0] }, needsTracking: false });
    }
  }

  if (isEnv && !isExample) {
    text.split("\n").forEach((line, i) => {
      const m = ENV_LINE.exec(line);
      if (!m || tokenLines.has(i + 1)) return;
      const [, name = "", raw = ""] = m;
      const value = envValue(raw);
      PUBLIC_VAR.lastIndex = 0;
      if (PUBLIC_VAR.test(name) || !ENV_SECRET_NAME.test(name) || /PUBLISHABLE|PUBLIC|ANON/.test(name)) return;
      if (value.length < 8 || PLACEHOLDER.test(value) || /^[<{[]/.test(value) || LOCAL_VALUE.test(value)) return;
      out.push({ control: { kind: "secret", id: `${file}#env:${name}`, file, what: "env-file", label: name }, needsTracking: true });
    });
  }
  return out;
}

/**
 * Which of `files` git ignores, or null when git cannot say (not a repository, git missing).
 * Tracked files are never reported as ignored, which is right: a committed .env is exposed
 * even if .gitignore lists it now.
 */
function gitIgnored(root: string, files: string[]): Set<string> | null {
  if (files.length === 0) return new Set();
  const r = spawnSync("git", ["check-ignore", "--stdin", "-z"], { cwd: root, input: files.join("\0"), encoding: "utf8" });
  if (r.error || (r.status !== 0 && r.status !== 1)) return null;
  return new Set(r.stdout.split("\0").filter(Boolean));
}

export const secrets: Inventorier = {
  name: "secrets",
  handles: handlesSecrets,
  expand(root, files) {
    // Editing .gitignore can expose (or hide) every .env file in the project.
    if (!files.some((f) => GITIGNORE.test(f))) return files;
    return [...new Set([...files, ...listFiles(root).filter((f) => ENV_FILE.test(f))])];
  },
  async scan(root, files) {
    const found: Finding[] = [];
    for (const f of files.filter(handlesSecrets)) {
      if (GITIGNORE.test(f)) continue;
      let text: string;
      try {
        text = readSource(join(root, f));
      } catch {
        continue; // gone, unreadable, or a huge generated file
      }
      found.push(...findSecrets(f, text));
    }

    const tracked = found.filter((x) => x.needsTracking).map((x) => x.control.file);
    const ignored = gitIgnored(root, [...new Set(tracked)]);
    const result: Inventory = { controls: [], unparsed: [] };
    const seen = new Set<string>();
    for (const { control, needsTracking } of found) {
      if (needsTracking) {
        // Without git we cannot tell a private .env from a published one, so say nothing about them.
        if (ignored === null ? ENV_FILE.test(control.file) : ignored.has(control.file)) continue;
      }
      if (seen.has(control.id)) continue;
      seen.add(control.id);
      result.controls.push(control);
    }
    return result;
  },
};
