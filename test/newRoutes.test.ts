import { describe, expect, it } from "vitest";
import { placeOf, unprotectedNewRoutes } from "../src/newRoutes";
import type { Control } from "../src/types";

type Route = Extract<Control, { kind: "route-auth" }>;

const next = (file: string, method: string, guards: string[] = []): Route => ({
  kind: "route-auth", id: `${file}#${method}`, file, lang: "ts", framework: "next-route", guards,
});
const express = (file: string, route: string, guards: string[] = []): Route => ({
  kind: "route-auth", id: `${file}#${route}`, file, lang: "js", framework: "express", guards,
});
const fastapi = (file: string, route: string, guards: string[] = []): Route => ({
  kind: "route-auth", id: `${file}#${route}`, file, lang: "py", framework: "fastapi", guards,
});

describe("placeOf", () => {
  it("uses the file path, plus the URL path for frameworks that declare it in code", () => {
    expect(placeOf(next("app/api/admin/route.ts", "GET"))).toEqual(["app", "api", "admin", "route.ts"]);
    expect(placeOf(express("server.js", "GET /admin/:id/export"))).toEqual(["server.js", "admin", ":id", "export"]);
    expect(placeOf(express("server.js", "GET /admin #2"))).toEqual(["server.js", "admin"]);
  });
});

describe("unprotectedNewRoutes", () => {
  const admin = next("app/api/admin/route.ts", "DELETE", ["requireAdmin"]);
  const posts = next("app/api/posts/route.ts", "POST", ["auth"]);

  it("warns about a new Next.js route with no auth check under guarded neighbours, in plain words", () => {
    const fresh = next("app/api/admin/users/route.ts", "POST");
    const r = unprotectedNewRoutes([admin, posts], [admin, posts, fresh]);
    expect(r).toEqual([
      {
        controlId: "app/api/admin/users/route.ts#POST",
        file: "app/api/admin/users/route.ts",
        kind: "route-auth",
        summary:
          "New route app/api/admin/users/route.ts#POST does not check who is calling, but the other route under app/api/admin/ checks (for example app/api/admin/route.ts#DELETE uses requireAdmin).",
        restore:
          "If only signed-in users (or admins) should reach it, add the same check (requireAdmin) the way its neighbours do. If it is meant to be public, for example a webhook, health check or sign-up form, say so to the user.",
      },
    ]);
  });

  it("warns about a new unguarded method next to a guarded one in the same file", () => {
    const get = next("app/api/posts/route.ts", "GET");
    const r = unprotectedNewRoutes([posts], [posts, get]);
    expect(r).toHaveLength(1);
    expect(r[0]?.summary).toContain("the other route in app/api/posts/route.ts checks");
  });

  it("stays quiet when the nearest neighbours already include a public route", () => {
    const health = next("app/api/health/route.ts", "GET");
    const webhook = next("app/api/stripe-webhook/route.ts", "POST");
    expect(unprotectedNewRoutes([health, posts], [health, posts, webhook])).toEqual([]);
  });

  it("stays quiet when the new route has its own check, or is already in the baseline", () => {
    const guarded = next("app/api/admin/users/route.ts", "POST", ["requireAdmin"]);
    expect(unprotectedNewRoutes([admin], [admin, guarded])).toEqual([]);
    const known = next("app/api/admin/stats/route.ts", "GET");
    expect(unprotectedNewRoutes([admin, known], [admin, known])).toEqual([]);
  });

  it("counts a Next.js middleware that checks auth on the route's URL as protection", () => {
    const mw: Control = {
      kind: "middleware", id: "middleware.ts#middleware", file: "middleware.ts", lang: "ts",
      guards: ["auth"], matcher: ["/api/admin/:path*"], covered: ["/api/admin", "/api/admin/users"], routes: ["/api/admin", "/api/admin/users"],
    };
    const fresh = next("app/api/admin/users/route.ts", "POST");
    expect(unprotectedNewRoutes([admin, mw], [admin, mw, fresh])).toEqual([]);

    // Neighbours protected only by middleware still count, so a new route outside the matcher is flagged.
    const viaMw = next("app/api/admin/route.ts", "GET");
    const outside = next("app/api/admin/users/route.ts", "PUT");
    const narrow = { ...mw, covered: ["/api/admin"] };
    const r = unprotectedNewRoutes([viaMw, narrow], [viaMw, narrow, outside]);
    expect(r).toHaveLength(1);
    expect(r[0]?.summary).toContain("uses auth in middleware.ts");
  });

  it("groups Express routes by file and URL prefix", () => {
    const a = express("server.js", "GET /admin/users", ["requireAdmin"]);
    const b = express("server.js", "GET /public/info");
    const exportRoute = express("server.js", "POST /admin/export");
    const r = unprotectedNewRoutes([a, b], [a, b, exportRoute]);
    expect(r).toHaveLength(1);
    expect(r[0]?.summary).toContain("the other route in server.js under /admin checks");
    const other = express("server.js", "GET /public/other");
    expect(unprotectedNewRoutes([a, b], [a, b, other])).toEqual([]);
  });

  it("judges a brand-new file against the whole project when every route there is guarded", () => {
    const a = fastapi("app/users.py", "GET /users/me", ["get_current_user"]);
    const fresh = fastapi("app/billing.py", "POST /billing/refund");
    const r = unprotectedNewRoutes([a], [a, fresh]);
    expect(r[0]?.summary).toContain("the other route under app/ checks");
    // A different framework's routes are not neighbours.
    expect(unprotectedNewRoutes([admin], [admin, fresh])).toEqual([]);
  });

  it("only looks at files in scope", () => {
    const fresh = next("app/api/admin/users/route.ts", "POST");
    expect(unprotectedNewRoutes([admin], [admin, fresh], new Set(["app/api/other/route.ts"]))).toEqual([]);
  });
});
