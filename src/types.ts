export type Lang = "ts" | "js" | "py" | "sql";

export const BASELINE_VERSION = 1;

/** A security control that exists in the project today. Language-agnostic. */
export type Control =
  | {
      kind: "route-auth";
      id: string; // e.g. "app/api/users/route.ts#GET"
      file: string;
      lang: Lang;
      framework: string;
      /** Guards that run before the handler body. Empty means unprotected. */
      guards: string[];
    }
  | {
      kind: "rls-table";
      id: string; // e.g. "public.profiles"
      file: string;
      lang: "sql";
      rlsEnabled: boolean;
      /** `open`: a permissive policy whose USING / WITH CHECK is literally `true` for a non-admin role. */
      policies: { name: string; command: string; open: boolean }[];
    }
  | {
      kind: "cors";
      id: string;
      file: string;
      lang: Lang;
      origin: "none" | "allowlist" | "wildcard" | "reflect";
    }
  | {
      kind: "middleware";
      id: string; // e.g. "middleware.ts#middleware"
      file: string;
      lang: Lang;
      /** Auth checks the middleware itself runs on every request it sees. */
      guards: string[];
      /** The `config.matcher` patterns as written; "all" when there is none, "unknown" when it is not a literal. */
      matcher: string[] | "all" | "unknown";
      /** Routes (from app/**\/page|route files) the matcher lets through the middleware, and every route that existed. */
      covered: string[];
      routes: string[];
    }
  | {
      kind: "header";
      id: string; // e.g. "next.config.js#Content-Security-Policy"
      file: string;
      lang: Lang;
      header: string;
    }
  | {
      /**
       * Not a protection but an exposure: a secret somewhere it can leak. Recorded so init can
       * report the ones that already exist; a new one is a regression, and one that goes away is fine.
       * Never holds the secret itself, only a short hash of it (in the id) and a masked preview.
       */
      kind: "secret";
      id: string; // e.g. "lib/pay.ts#stripe-live:1a2b3c4d5e6f", "public-env:NEXT_PUBLIC_OPENAI_API_KEY", ".env#env:STRIPE_SECRET_KEY"
      file: string;
      /** hardcoded: a key written into a file; public-env: a secret-looking variable with a browser-public prefix; env-file: a secret in a .env file git does not ignore. */
      what: "hardcoded" | "public-env" | "env-file";
      /** What it is, in words: "Stripe live secret key", "NEXT_PUBLIC_OPENAI_API_KEY". */
      label: string;
      /** Enough to find it (`sk_live_…9f2c`), never enough to use it. */
      preview?: string;
    };

export interface Baseline {
  version: number;
  createdAt: string;
  controls: Control[];
  /** Things we could not parse. Reported, never treated as safe. */
  unparsed: { file: string; reason: string }[];
  /** Parsed fine, but part of it (e.g. a DO block that runs dynamic SQL) could not be followed. Visible, not blocking. */
  partial?: { file: string; reason: string }[];
}

export interface Regression {
  controlId: string;
  file: string;
  kind: Control["kind"];
  summary: string;
  restore: string;
}

export interface Inventory {
  controls: Control[];
  unparsed: { file: string; reason: string }[];
  partial?: { file: string; reason: string }[];
}

/** One implementation per language/framework family. */
export interface Inventorier {
  name: string;
  /** Cheap filename test so hooks can re-inventory only touched files. */
  handles(relPath: string): boolean;
  scan(root: string, files: string[]): Promise<Inventory>;
  /**
   * Extra files whose controls can change when `files` change (e.g. an Express router
   * inherits guards from the file that mounts it). Optional.
   */
  expand?(root: string, files: string[]): string[] | Promise<string[]>;
}
