import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compare } from "../src/compare";
import { listFiles } from "../src/files";
import { expandFiles, scanFiles } from "../src/inventory";
import { factsForFile, fastapiRoutes } from "../src/inventory/fastapiRoutes";

const fx = (...p: string[]) => join(__dirname, "fixtures", ...p);
const scan = (root: string) => fastapiRoutes.scan(root, listFiles(root));
const guardMap = (controls: { id: string; kind: string }[]) =>
  Object.fromEntries(controls.map((c) => [c.id, c.kind === "route-auth" ? (c as { guards: string[] }).guards : []]));

describe("fastapi route inventory", () => {
  it("learns guards from include_router, router dependencies, decorators, parameters and inline checks", async () => {
    const { controls, unparsed } = await scan(fx("fastapi-patterns"));
    expect(unparsed).toEqual([]);
    expect(guardMap(controls)).toEqual({
      "app/main.py#GET /health": [],
      // add_api_route with dependencies=[...]
      "app/main.py#POST /export": ["get_current_user"],
      // same function name as the real guard, but the one this file imports never refuses anyone
      "app/legacy.py#GET /legacy": [],
      // auto_error=False schemes identify a caller but never refuse one
      "app/routers/public.py#GET /feed": [],
      "app/routers/public.py#GET /ping": [],
      // included with dependencies=[Depends(get_current_user)]; get_db is data, not a guard
      "app/routers/users.py#GET /": ["get_current_user"],
      "app/routers/users.py#DELETE /{uid}": ["get_current_user", "require_admin"],
      // get_current_active_user only wraps get_current_user, learned through the chain
      "app/routers/users.py#GET /me": ["get_current_user", "get_current_active_user"],
      // APIRouter(dependencies=[...]) plus Annotated[..., Depends(...)] and an inline 401
      "app/routers/items.py#GET /": ["get_current_user"],
      "app/routers/items.py#GET /mine": ["get_current_user", "get_current_active_user"],
      "app/routers/items.py#POST /": ["get_current_user", "inline:401"],
    });
  });

  it("treats auth middleware as a guard on every route of the app", async () => {
    const { controls } = await scan(fx("fastapi-middleware"));
    expect(guardMap(controls)).toEqual({
      "app/main.py#GET /a": ["middleware:require_login"],
      "app/main.py#POST /b": ["middleware:require_login"],
    });
  });

  it("flags a guard dropped from include_router and one dropped from a route, with exact messages", async () => {
    const before = await scan(fx("fastapi-guard-removed", "before"));
    const after = await scan(fx("fastapi-guard-removed", "after"));
    expect(compare(before.controls, after.controls).map((r) => [r.controlId, r.summary])).toEqual([
      ["app/routers/users.py#GET /", "app/routers/users.py#GET / no longer runs the auth check get_current_user before its handler."],
      ["app/routers/users.py#DELETE /{uid}", "app/routers/users.py#DELETE /{uid} no longer runs the auth check get_current_user, require_admin before its handler."],
    ]);
  });

  it("tells the user to add the Depends back, not to call a function", async () => {
    const before = await scan(fx("fastapi-guard-removed", "before"));
    const after = await scan(fx("fastapi-guard-removed", "after"));
    expect(compare(before.controls, after.controls)[0]?.restore).toBe(
      'Add Depends(get_current_user) back to the route, its router, or the include_router call. If this is intended, run: /pawl:accept app/routers/users.py#GET / "<reason>"',
    );
  });

  it("does not flag moving dependencies between decorator, parameter, router and include", async () => {
    const before = await scan(fx("fastapi-guard-moved", "before"));
    const after = await scan(fx("fastapi-guard-moved", "after"));
    expect(guardMap(after.controls)).toEqual({
      "app/main.py#GET /a": ["get_current_user"],
      "app/main.py#DELETE /b": ["get_current_user", "require_admin"],
    });
    expect(compare(before.controls, after.controls)).toEqual([]);
  });

  it("stops counting a dependency as a guard when its own check is removed", async () => {
    const root = fx("fastapi-guard-moved", "before");
    const gutted = (await scan(root)).controls;
    const facts = factsForFile("app/deps.py", "from fastapi import Depends\ndef get_current_user():\n    return {}\n");
    if ("error" in facts) throw new Error("should parse");
    // same route files, but the definition no longer refuses anyone
    const mainFacts = factsForFile("app/main.py", 'from fastapi import FastAPI, Depends\napp = FastAPI()\n@app.get("/a", dependencies=[Depends(get_current_user)])\ndef a():\n    return 1\n');
    if ("error" in mainFacts) throw new Error("should parse");
    const { controlsFromFacts } = await import("../src/inventory/fastapiRoutes");
    const weak = controlsFromFacts([facts, mainFacts]);
    expect(guardMap(weak)).toEqual({ "app/main.py#GET /a": [] });
    expect(compare(gutted, weak).map((r) => r.controlId)).toContain("app/main.py#GET /a");
  });

  it("re-reads every FastAPI file when one changes, so a dependency edit is caught", async () => {
    const root = fx("fastapi-guard-removed", "after");
    const expanded = await expandFiles(root, ["app/deps.py"]);
    expect(expanded).toContain("app/routers/users.py");
    expect((await scanFiles(root, expanded)).controls.length).toBe(2);
  });

  it("follows Annotated aliases like CurrentUser = Annotated[User, Depends(get_current_user)]", async () => {
    const { controlsFromFacts } = await import("../src/inventory/fastapiRoutes");
    const facts = (file: string, source: string) => {
      const f = factsForFile(file, source);
      if ("error" in f) throw new Error(f.error);
      return f;
    };
    const deps = (guard: string) =>
      facts(
        "app/deps.py",
        `from typing import Annotated, TypeAlias
from fastapi import Depends, HTTPException
def get_db():
    yield 1
def get_current_user():
${guard}
    return {}
SessionDep = Annotated[object, Depends(get_db)]
CurrentUser = Annotated[object, Depends(get_current_user)]
AdminUser: TypeAlias = Annotated[object, Depends(get_current_user)]
`,
      );
    const routes = (signature: string) =>
      facts(
        "app/routes.py",
        `from fastapi import APIRouter
from app.deps import CurrentUser, SessionDep, AdminUser
from app import deps
router = APIRouter()
@router.get("/items")
def items(${signature}):
    return []
`,
      );
    const guarded = "    if True:\n        raise HTTPException(401)";
    expect(guardMap(controlsFromFacts([deps(guarded), routes("session: SessionDep, user: CurrentUser")]))).toEqual({ "app/routes.py#GET /items": ["get_current_user"] });
    expect(guardMap(controlsFromFacts([deps(guarded), routes("user: deps.AdminUser")]))).toEqual({ "app/routes.py#GET /items": ["get_current_user"] });
    // only data dependencies: still unprotected
    expect(guardMap(controlsFromFacts([deps(guarded), routes("session: SessionDep")]))).toEqual({ "app/routes.py#GET /items": [] });

    const before = controlsFromFacts([deps(guarded), routes("session: SessionDep, user: CurrentUser")]);
    // dropping the parameter, or gutting the dependency behind the alias, is a regression
    expect(compare(before, controlsFromFacts([deps(guarded), routes("session: SessionDep")])).map((r) => r.controlId)).toEqual(["app/routes.py#GET /items"]);
    expect(compare(before, controlsFromFacts([deps("    pass"), routes("session: SessionDep, user: CurrentUser")])).map((r) => r.controlId)).toEqual(["app/routes.py#GET /items"]);
    // switching between Depends(...) and the alias is not
    const plain = routes("user = Depends(deps.get_current_user)");
    expect(compare(before, controlsFromFacts([deps(guarded), plain]))).toEqual([]);
  });

  it("judges class-based dependencies and their instances by the class body, not the name", async () => {
    const { controlsFromFacts } = await import("../src/inventory/fastapiRoutes");
    const f = factsForFile(
      "app/main.py",
      `from typing import Annotated
from fastapi import FastAPI, Depends, HTTPException
from fastapi.security import OAuth2PasswordBearer
app = FastAPI()
reusable = OAuth2PasswordBearer(tokenUrl="token")
def get_current_user(token: str = Depends(reusable)):
    return token
CurrentUser = Annotated[dict, Depends(get_current_user)]
class AllowRoles:
    def __init__(self, roles):
        self.roles = roles
    def __call__(self, user: dict = Depends(get_current_user)):
        if user["role"] not in self.roles:
            raise HTTPException(status_code=403)
class OwnerOnly:
    def __call__(self, user: CurrentUser):
        return user
class Paginate:
    def __call__(self, page: int = 1):
        return page
allow_admin = AllowRoles(["admin"])
paging = Paginate()
@app.delete("/a")
def a(ok: bool = Depends(allow_admin)):
    return 1
@app.delete("/b", dependencies=[Depends(AllowRoles(["admin"]))])
def b():
    return 1
@app.get("/c")
def c(p: int = Depends(paging)):
    return 1
@app.get("/d")
def d(u: dict = Depends(OwnerOnly())):
    return 1
@app.get("/e")
def e(token: str = Depends(reusable)):
    return 1
`,
    );
    if ("error" in f) throw new Error(f.error);
    expect(guardMap(controlsFromFacts([f]))).toEqual({
      "app/main.py#DELETE /a": ["allow_admin"],
      "app/main.py#DELETE /b": ["AllowRoles"],
      "app/main.py#GET /c": [],
      // no check of its own, but its __call__ depends on the signed-in user through an alias
      "app/main.py#GET /d": ["OwnerOnly"],
      // an instance of a third-party bearer scheme refuses calls without a token
      "app/main.py#GET /e": ["reusable"],
    });
  });

  it("reports a syntax error as unparsed, never as safe", () => {
    expect(factsForFile("x.py", "from fastapi import FastAPI\ndef broken(:\n")).toHaveProperty("error");
  });
});
