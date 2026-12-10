import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compare } from "../src/compare";
import { listFiles } from "../src/files";
import { expandFiles } from "../src/inventory";
import { factsForFile, flaskRoutes } from "../src/inventory/flaskRoutes";

const fx = (...p: string[]) => join(__dirname, "fixtures", ...p);
const scan = (root: string) => flaskRoutes.scan(root, listFiles(root));
const guardMap = (controls: { id: string; kind: string }[]) =>
  Object.fromEntries(controls.map((c) => [c.id, c.kind === "route-auth" ? (c as { guards: string[] }).guards : []]));

describe("flask route inventory", () => {
  it("learns guards from decorators, blueprint hooks, inline checks and project-defined decorators", async () => {
    const { controls, unparsed } = await scan(fx("flask-patterns"));
    expect(unparsed).toEqual([]);
    expect(guardMap(controls)).toEqual({
      "app.py#GET /": [],
      "app.py#GET /dashboard": ["login_required"],
      // @login_required sits above @app.route, so Flask never applies it
      "app.py#GET /oops": [],
      "app.py#GET /api/items": ["jwt_required"],
      "app.py#POST /api/items": ["jwt_required"],
      // jwt_required(optional=True) identifies a caller but lets anonymous ones through
      "app.py#GET /api/maybe": [],
      "app.py#GET /settings": ["inline:401"],
      // blueprint before_request that redirects to login, then the project's own admin_required (it aborts 403)
      "views/users.py#GET /": ["before_request:require_login"],
      "views/users.py#DELETE /<int:uid>": ["before_request:require_login", "admin_required"],
      "views/public.py#GET /ping": [],
      // api_key_required is defined in this project and never refuses anyone, so it is not a guard
      "views/public.py#GET /internal": [],
    });
  });

  it("flags a dropped before_request and a dropped decorator, with an exact message", async () => {
    const before = await scan(fx("flask-guard-removed", "before"));
    const after = await scan(fx("flask-guard-removed", "after"));
    expect(compare(before.controls, after.controls).map((r) => [r.controlId, r.summary])).toEqual([
      ["views/users.py#GET /", "views/users.py#GET / no longer runs the auth check before_request:require_login before its handler."],
      [
        "views/users.py#DELETE /<int:uid>",
        "views/users.py#DELETE /<int:uid> no longer runs the auth check before_request:require_login, admin_required before its handler.",
      ],
    ]);
  });

  it("does not flag renaming the view, switching to @app.get, or adding other decorators", async () => {
    const before = await scan(fx("flask-guard-moved", "before"));
    const after = await scan(fx("flask-guard-moved", "after"));
    expect(guardMap(after.controls)).toEqual({ "app.py#GET /a": ["login_required"] });
    expect(compare(before.controls, after.controls)).toEqual([]);
  });

  it("flags a decorator moved above @route, where it silently stops working", () => {
    const mk = (src: string) => {
      const f = factsForFile("app.py", `from flask import Flask\napp = Flask(__name__)\n${src}`);
      if ("error" in f) throw new Error("should parse");
      return f.routes[0]?.decorators;
    };
    expect(mk('@app.route("/x")\n@login_required\ndef x():\n    pass\n')).toEqual(["login_required"]);
    expect(mk('@login_required\n@app.route("/x")\ndef x():\n    pass\n')).toEqual([]);
  });

  it("counts a before_request hook only when it turns away callers who are not signed in", () => {
    const scope = (body: string) => {
      const src = `from flask import Flask, redirect, abort\nfrom flask_login import current_user, logout_user\napp = Flask(__name__)\n@app.before_request\ndef hook():\n${body}\n@app.route("/x")\ndef x():\n    pass\n`;
      const f = factsForFile("app.py", src);
      if ("error" in f) throw new Error("should parse");
      return f.scope.map((s) => s.label);
    };
    // A forced logout or ban check for signed-in users lets anonymous callers straight through.
    expect(scope("    if current_user.is_authenticated:\n        if current_user.must_logout:\n            logout_user()\n            return redirect(url_for('auth.login'))\n")).toEqual([]);
    expect(scope("    if current_user.is_authenticated and current_user.banned:\n        abort(403)\n")).toEqual([]);
    // These do refuse anonymous callers.
    expect(scope("    if not current_user.is_authenticated:\n        return redirect(url_for('auth.login'))\n")).toEqual(["before_request:hook"]);
    expect(scope("    if current_user.is_authenticated:\n        return\n    abort(401)\n")).toEqual(["before_request:hook"]);
  });

  it("says how to put back a check that is not a named decorator", () => {
    const route = (guards: string[]) => ({ id: "a.py#GET /x", kind: "route-auth" as const, file: "a.py", lang: "py" as const, framework: "flask", guards });
    const [inline] = compare([route(["inline:401"])], [route([])]);
    expect(inline?.restore).toBe('Put back the check at the top of the handler that returned 401 when the caller was not allowed. If this is intended, run: /pawl:accept a.py#GET /x "<reason>"');
    const [hook] = compare([route(["before_request:require_login"])], [route([])]);
    expect(hook?.restore).toBe('Restore the before_request hook require_login and its registration on the app or blueprint. If this is intended, run: /pawl:accept a.py#GET /x "<reason>"');
  });

  it("re-reads every Flask file when one changes, so a decorator edit is caught", async () => {
    expect(await expandFiles(fx("flask-guard-removed", "before"), ["auth.py"])).toContain("views/users.py");
  });

  it("reports a syntax error as unparsed, never as safe", () => {
    expect(factsForFile("x.py", "from flask import Flask\n@app.route('/x'\ndef f():\n    pass\n")).toHaveProperty("error");
  });
});
