import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findSecrets, secrets } from "../src/inventory/secrets";
import { compare } from "../src/compare";

// Keys are assembled at runtime so this repository never contains a string a secret scanner would flag.
const body = "Zq8RwT3vLm9XkP2sYb7NcH4j";
const KEYS = {
  stripe: ["sk", "live", body].join("_"),
  openai: ["sk", "proj", body + "Ab12Cd34"].join("-"),
  anthropic: ["sk", "ant", "api03", body + "Ef56Gh78"].join("-"),
  github: ["ghp", body + "Ab12Cd34Ef56"].join("_"),
  aws: "AKIA" + "QX7ZK2LM9PW4RT3V",
};
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (role: string) => [b64({ alg: "HS256", typ: "JWT" }), b64({ iss: "supabase", ref: "abcd", role }), "c2lnbmF0dXJlLXZhbHVlLWhlcmU"].join(".");

const ids = (file: string, text: string) => findSecrets(file, text).map((f) => f.control);

describe("findSecrets", () => {
  it("recognises provider key formats and never stores the key itself", () => {
    for (const [name, key] of Object.entries(KEYS)) {
      const found = ids("lib/client.ts", `const k = "${key}";\n`);
      expect(found, name).toHaveLength(1);
      expect(found[0]?.what).toBe("hardcoded");
      expect(JSON.stringify(found), name).not.toContain(key);
    }
    const [stripe] = ids("lib/pay.ts", `stripe(${JSON.stringify(KEYS.stripe)})`);
    expect(stripe?.label).toBe("Stripe live secret key");
    expect(stripe?.preview).toBe(`sk_live_…${body.slice(-4)}`);
    expect(stripe?.id).toMatch(/^lib\/pay\.ts#stripe-live:[0-9a-f]{12}$/);
  });

  it("flags a Supabase service_role JWT but not the public anon key", () => {
    expect(ids("lib/supabase.ts", `createClient(url, "${jwt("service_role")}")`)[0]?.label).toContain("service_role");
    expect(ids("lib/supabase.ts", `createClient(url, "${jwt("anon")}")`)).toEqual([]);
  });

  it("flags a private key block", () => {
    const pem = ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + "\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n";
    expect(ids("keys/service-account.json", pem)[0]?.label).toBe("private key");
  });

  it("flags a database password in a connection string, but not local, placeholder or templated ones", () => {
    const pw = "Tq7" + "vR2mX9kLp";
    const url = (user: string, pass: string, host: string, scheme = "postgresql") => `${scheme}://${user}:${pass}@${host}`;
    const [pg] = ids("lib/db.ts", `new Pool({ connectionString: "${url("postgres.abcd", pw, "aws-0-us-east-1.pooler.supabase.com")}:6543/postgres" })`);
    expect(pg?.label).toBe("database password (in a connection string)");
    expect(pg?.preview).toBe("postgresql://postgres.abcd:…@aws-0-us-east-1.pooler.supabase.com");
    expect(JSON.stringify(pg)).not.toContain(pw);
    for (const [scheme, host] of [["mysql+pymysql", "db.prod.internal.com"], ["mongodb+srv", "cluster0.ab12c.mongodb.net"], ["rediss", "us1-cat-1234.upstash.io"]]) {
      expect(ids("app/db.py", `engine = create_engine("${url("app", pw, host ?? "", scheme)}/app")`), scheme).toHaveLength(1);
    }
    for (const text of [
      url("postgres", "postgres", "localhost:5432/dev"),
      url("app", pw, "db:5432/app"), // docker compose service name
      url("user", "password", "db.abcd.supabase.co"),
      url("postgres", "[YOUR-PASSWORD]", "db.abcd.supabase.co"),
      url("app", pw, "db.example.com"),
      "`postgres://${user}:${pass}@${host}/db`",
    ]) expect(ids("lib/db.ts", `const u = "${text}";`), text).toEqual([]);
    // a .env file reports it by name, as before
    expect(ids(".env", `DATABASE_URL=${url("app", pw, "db.abcd.supabase.co")}`).map((c) => c.id)).toEqual([".env#env:DATABASE_URL"]);
  });

  it("skips placeholders, test keys and look-alikes", () => {
    for (const text of [
      `const k = "${["sk", "live", "x".repeat(24)].join("_")}";`,
      `const k = "${["sk", "live", "your", "key", "here", "0000000000"].join("_")}";`,
      `const k = "${["sk", "test", body].join("_")}";`,
      `const k = "${["sk", "live", "a".repeat(30)].join("_")}";`,
      "const desk = 'desk-proj-thing';",
    ]) expect(ids("a.ts", text), text).toEqual([]);
  });

  it("flags secret-looking names with a browser-public prefix, but not keys that are public by design", () => {
    const code = [
      "const a = process.env.NEXT_PUBLIC_OPENAI_API_KEY;",
      "const b = import.meta.env.VITE_STRIPE_SECRET_KEY;",
      "const c = process.env.REACT_APP_DATABASE_URL;",
      "const d = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;",
      "const e = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;",
      "const f = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;",
      "const g = process.env.OPENAI_API_KEY;",
    ].join("\n");
    expect(ids("app/page.tsx", code).map((c) => c.id)).toEqual([
      "public-env:NEXT_PUBLIC_OPENAI_API_KEY",
      "public-env:VITE_STRIPE_SECRET_KEY",
      "public-env:REACT_APP_DATABASE_URL",
    ]);
    // Python files and test code are not bundled for the browser; a name in a comment is not a read.
    expect(ids("settings.py", "os.environ['NEXT_PUBLIC_OPENAI_API_KEY']")).toEqual([]);
    expect(ids("app/page.test.tsx", "process.env.NEXT_PUBLIC_OPENAI_API_KEY")).toEqual([]);
    expect(ids("lib/env.ts", "// never name it NEXT_PUBLIC_OPENAI_API_KEY")).toEqual([]);
    expect(ids("lib/env.ts", 'const k = process.env["NEXT_PUBLIC_OPENAI_API_KEY"];').map((c) => c.id)).toEqual(["public-env:NEXT_PUBLIC_OPENAI_API_KEY"]);
    expect(ids("src/routes/+page.svelte", "import { PUBLIC_STRIPE_SECRET_KEY } from '$env/static/public';").map((c) => c.id)).toEqual(["public-env:PUBLIC_STRIPE_SECRET_KEY"]);
  });

  it("reads credential names from a .env file, skipping public, local and placeholder values", () => {
    const env = [
      "# comment",
      "STRIPE_SECRET_KEY=" + body,
      'export GITHUB_TOKEN="' + body + '"',
      "NEXT_PUBLIC_SUPABASE_URL=https://abcd.supabase.co",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY=" + body,
      "STRIPE_PUBLISHABLE_KEY=" + body,
      "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app",
      "OPENAI_API_KEY=your-openai-key",
      "PORT=3000",
      "SESSION_SECRET=",
    ].join("\n");
    expect(ids(".env", env).map((c) => c.id)).toEqual([".env#env:STRIPE_SECRET_KEY", ".env#env:GITHUB_TOKEN"]);
    expect(ids(".env.example", env)).toEqual([]);
    // A known key format in a .env is reported once, as that format.
    expect(ids(".env", `STRIPE_SECRET_KEY=${KEYS.stripe}`).map((c) => c.what)).toEqual(["hardcoded"]);
  });
});

describe("secrets reader", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  function repo(files: Record<string, string>): string {
    const d = mkdtempSync(join(tmpdir(), "pawl-secrets-"));
    dirs.push(d);
    execFileSync("git", ["init", "-q"], { cwd: d });
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(d, f)), { recursive: true });
      writeFileSync(join(d, f), text);
    }
    return d;
  }
  const scan = async (d: string, files: string[]) => (await secrets.scan(d, files)).controls.map((c) => c.id);

  it("drops findings in files git ignores, keeps them once the ignore rule goes", async () => {
    const d = repo({ ".env": `STRIPE_SECRET_KEY=${body}\n`, ".gitignore": ".env\n", "lib/pay.ts": `const k = "${KEYS.stripe}";` });
    expect(await scan(d, [".env", "lib/pay.ts"])).toEqual([expect.stringMatching(/^lib\/pay\.ts#stripe-live:/)]);
    writeFileSync(join(d, ".gitignore"), "node_modules\n");
    const expanded = await secrets.expand?.(d, [".gitignore"]);
    expect(expanded).toContain(".env");
    expect(await scan(d, expanded ?? [])).toEqual([".env#env:STRIPE_SECRET_KEY"]);
  });

  it("treats a tracked .env as exposed even when .gitignore lists it now", async () => {
    const d = repo({ ".env": `STRIPE_SECRET_KEY=${body}\n` });
    execFileSync("git", ["add", ".env"], { cwd: d });
    writeFileSync(join(d, ".gitignore"), ".env\n");
    expect(await scan(d, [".env"])).toEqual([".env#env:STRIPE_SECRET_KEY"]);
  });

  it("keeps public-prefixed secrets even in an ignored file: the bundler still ships them", async () => {
    const d = repo({ ".env.local": `NEXT_PUBLIC_OPENAI_API_KEY=${body}\n`, ".gitignore": ".env*.local\n" });
    expect(await scan(d, [".env.local"])).toEqual(["public-env:NEXT_PUBLIC_OPENAI_API_KEY"]);
  });

  it("compare reports a new exposure, not an old one, and not one that went away", () => {
    const old = { kind: "secret" as const, id: "a.ts#stripe-live:111111111111", file: "a.ts", what: "hardcoded" as const, label: "Stripe live secret key", preview: "sk_live_…abcd" };
    const fresh = { ...old, id: "b.ts#stripe-live:222222222222", file: "b.ts" };
    expect(compare([old], [old])).toEqual([]);
    expect(compare([old], [])).toEqual([]);
    const r = compare([old], [old, fresh]);
    expect(r.map((x) => x.controlId)).toEqual([fresh.id]);
    expect(r[0]?.summary).toBe(
      "b.ts has a Stripe live secret key written directly in it (sk_live_…abcd). Anyone who can read the repository, or the app's JavaScript if this file runs in the browser, can use it.",
    );
  });
});
