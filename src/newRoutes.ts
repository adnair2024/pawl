import { routeOf } from "./routePath";
import type { Control, Regression } from "./types";

type Route = Extract<Control, { kind: "route-auth" }>;
type Middleware = Extract<Control, { kind: "middleware" }>;

/** Frameworks whose route ids carry the URL path: `file#METHOD /path`. */
const PATH_IN_ID = new Set(["express", "fastapi", "flask"]);

/**
 * Where a route lives, outermost first: its file path, then (when the framework declares paths in
 * code) its URL path. Two routes are neighbours at depth k when the first k parts match.
 */
export function placeOf(r: Route): string[] {
  const parts = r.file.split("/");
  if (!PATH_IN_ID.has(r.framework)) return parts;
  const path = r.id.slice(r.file.length + 1).split(" ")[1] ?? "";
  return [...parts, ...path.split("/").filter(Boolean)];
}

const isRoute = (c: Control): c is Route => c.kind === "route-auth" && c.framework !== "django-settings";
const isMiddleware = (c: Control): c is Middleware => c.kind === "middleware";

/** The check that protects `r`: its own guard, or a Next.js middleware that checks auth on its URL. */
function protection(r: Route, middleware: Middleware[]): string | null {
  if (r.guards[0]) return r.guards[0];
  if (r.framework !== "next-route") return null;
  const { route } = routeOf(r.file);
  const mw = middleware.find((m) => m.guards.length > 0 && m.covered.includes(route));
  return mw ? `${mw.guards[0]} in ${mw.file}` : null;
}

const sameStart = (a: string[], b: string[], k: number): boolean => a.length >= k && b.length >= k && a.slice(0, k).every((x, i) => x === b[i]);

/**
 * New routes with no auth check whose established neighbours all have one. The ratchet cannot see
 * these (nothing was lost), but a new admin endpoint that forgot the login check is the most common
 * way a prompted change opens an app up. A warning, not a block: some new routes are meant to be
 * public (webhooks, health checks, sign-up).
 *
 * Neighbours are the baseline's routes, so a batch of new routes is judged against what was
 * already there. The nearest group wins: same file (or same URL path), then the enclosing folder or
 * URL prefix, widening to the whole project. One unprotected neighbour in that group means the
 * area already has public routes, and nothing is said.
 */
export function unprotectedNewRoutes(baseline: Control[], current: Control[], scope?: Set<string>): Regression[] {
  const known = new Set(baseline.map((c) => c.id));
  const nowMiddleware = current.filter(isMiddleware);
  const middleware = nowMiddleware.length ? nowMiddleware : baseline.filter(isMiddleware);
  const now = new Map(current.map((c) => [c.id, c]));
  // Judge established routes as they are now where we can see them (a full scan), else as recorded.
  const established = baseline.filter(isRoute).map((r) => {
    const x = now.get(r.id);
    return x && isRoute(x) ? x : r;
  });

  const out: Regression[] = [];
  for (const c of current) {
    if (!isRoute(c) || known.has(c.id) || (scope && !scope.has(c.file))) continue;
    if (protection(c, middleware)) continue;
    const place = placeOf(c);
    for (let k = place.length; k >= 0; k--) {
      const group = established.filter((r) => r.framework === c.framework && sameStart(placeOf(r), place, k));
      if (group.length === 0) continue;
      const guarded = group.map((r) => ({ r, by: protection(r, middleware) }));
      if (guarded.every((g) => g.by)) out.push(warning(c, guarded as { r: Route; by: string }[], place.slice(0, k)));
      break;
    }
  }
  return out;
}

/** The neighbourhood in words: "in app/api/admin/route.ts", "in server.js under /admin", "under app/api/". */
function describeArea(c: Route, area: string[]): string {
  const fileParts = c.file.split("/");
  if (area.length === 0) return "in this project";
  if (area.length < fileParts.length) return `under ${area.join("/")}/`;
  const url = area.slice(fileParts.length);
  return url.length ? `in ${c.file} under /${url.join("/")}` : `in ${c.file}`;
}

function warning(c: Route, group: { r: Route; by: string }[], area: string[]): Regression {
  const where = describeArea(c, area);
  const example = group[0] as { r: Route; by: string };
  const others =
    group.length === 1 ? `the other route ${where} checks` : group.length === 2 ? `both other routes ${where} check` : `all ${group.length} other routes ${where} check`;
  return {
    controlId: c.id,
    file: c.file,
    kind: "route-auth",
    summary: `New route ${c.id} does not check who is calling, but ${others} (for example ${example.r.id} uses ${example.by}).`,
    restore: `If only signed-in users (or admins) should reach it, add the same check (${example.by.split(" in ")[0]}) the way its neighbours do. If it is meant to be public, for example a webhook, health check or sign-up form, say so to the user.`,
  };
}
