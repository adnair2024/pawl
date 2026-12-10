import { describe, expect, it } from "vitest";
import { compare } from "../src/compare";
import { accessOf, inventoryRtdbFile, inventoryRulesFile } from "../src/inventory/firebaseRules";
import type { Control } from "../src/types";

type Rule = Extract<Control, { kind: "firebase-rule" }>;

const firestore = (body: string) => `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
${body}
  }
}
`;
const rules = (file: string, src: string) => inventoryRulesFile(file, src);
const byPath = (src: string) => Object.fromEntries((rules("firestore.rules", src).controls as Rule[]).map((c) => [c.path, c.access]));

describe("Firebase rules language", () => {
  it("reads nested matches, functions and every operation's access level", () => {
    const src = firestore(`
    function isSignedIn() { return request.auth != null; }
    function isOwner(uid) {
      let me = request.auth.uid;
      return isSignedIn() && me == uid; // a { brace in a comment
    }
    match /users/{userId} {
      allow read: if isSignedIn();
      allow create, update: if isOwner(userId);
      allow delete: if false;
      match /private/{doc} {
        allow read, write: if isOwner(userId) && resource.data.note != "}";
      }
    }
    /* match /ignored/{x} { allow read; } */
    match /posts/{postId} {
      allow read;
      allow write: if request.auth.uid == resource.data.author || request.auth.token.admin == true;
    }`);
    expect(byPath(src)).toEqual({
      "/users/{userId}": { get: "signed-in", list: "signed-in", create: "restricted", update: "restricted", delete: "closed" },
      "/users/{userId}/private/{doc}": { get: "restricted", list: "restricted", create: "restricted", update: "restricted", delete: "restricted" },
      "/posts/{postId}": { get: "open", list: "open", create: "restricted", update: "restricted", delete: "restricted" },
    });
  });

  it("treats test mode and a literal true as open, and joins conditions the way Firebase does", () => {
    const fns = new Map<string, string>();
    expect(accessOf("request.time < timestamp.date(2026, 1, 1)", fns)).toBe("open");
    expect(accessOf("now < 1767225600000", fns)).toBe("open");
    expect(accessOf("true", fns)).toBe("open");
    expect(accessOf("(request.auth != null)", fns)).toBe("signed-in");
    expect(accessOf("request.auth != null || true", fns)).toBe("open");
    expect(accessOf("request.auth != null && request.auth.uid == userId", fns)).toBe("restricted");
    expect(accessOf("request.auth.uid == userId || request.auth != null", fns)).toBe("signed-in");
    expect(accessOf("false && true", fns)).toBe("closed");
  });

  it("merges repeated blocks for one path (allow statements are OR'ed), and reads Storage rules", () => {
    const src = firestore("match /a/{id} { allow read: if false; }\n match /a/{id} { allow read: if true; }");
    expect(byPath(src)["/a/{id}"]).toEqual({ get: "open", list: "open" });
    const storage = rules("storage.rules", "service firebase.storage {\n match /b/{bucket}/o {\n match /{allPaths=**} { allow read, write: if request.auth != null; }\n }\n}\n");
    expect(storage.controls).toEqual([
      expect.objectContaining({ id: "storage.rules#/{allPaths=**}", service: "storage", path: "/{allPaths=**}" }),
    ]);
  });

  it("reports a file it cannot read instead of treating it as safe", () => {
    const r = rules("firestore.rules", firestore("match /a/{id} { allow read: if true;"));
    expect(r.controls).toEqual([]);
    expect(r.unparsed[0]?.reason).toContain("could not read the Firebase rules");
  });

  it("reads Realtime Database rules from JSON, with comments", () => {
    const src = `{
      // the default from "start in test mode"
      "rules": {
        ".read": "now < 1767225600000",
        "users": { "$uid": { ".read": "auth != null", ".write": "auth != null && auth.uid === $uid" } },
        "public": { ".read": true, ".write": false }
      }
    }`;
    const r = inventoryRtdbFile("database.rules.json", src).controls as Rule[];
    expect(Object.fromEntries(r.map((c) => [c.path, c.access]))).toEqual({
      "/": { get: "open", list: "open" },
      "/users/$uid": { get: "signed-in", list: "signed-in", create: "restricted", update: "restricted", delete: "restricted" },
      "/public": { get: "open", list: "open", create: "closed", update: "closed", delete: "closed" },
    });
  });
});

describe("comparing Firebase rules", () => {
  const rule = (path: string, access: Rule["access"]): Rule => ({ kind: "firebase-rule", id: `firestore.rules#${path}`, file: "firestore.rules", service: "firestore", path, access });
  const owner = rule("/users/{userId}", { get: "restricted", list: "restricted", create: "restricted", update: "restricted", delete: "restricted" });

  it("flags a rule that got looser, naming who can now get in", () => {
    const open = rule("/users/{userId}", { ...owner.access, get: "open", list: "open" });
    expect(compare([owner], [open])).toEqual([
      expect.objectContaining({
        controlId: "firestore.rules#/users/{userId}",
        summary: "The Firestore rule for /users/{userId} now lets anyone on the internet read it; before, only the right users could.",
      }),
    ]);
    const signedIn = rule("/users/{userId}", { ...owner.access, update: "signed-in" });
    expect(compare([owner], [signedIn])[0]?.summary).toBe(
      "The Firestore rule for /users/{userId} now lets any signed-in user (and anyone can sign up) update it; before, only the right users could.",
    );
  });

  it("does not flag a tighter rule, a removed block (Firebase denies by default), or a new owner-only block", () => {
    expect(compare([rule("/a", { get: "open" })], [rule("/a", { get: "restricted" })])).toEqual([]);
    expect(compare([owner], [])).toEqual([]);
    expect(compare([owner], [owner, rule("/notes/{id}", { get: "restricted" })])).toEqual([]);
  });

  it("flags a new block that is open to everyone, like a test-mode catch-all", () => {
    const all = rule("/{document=**}", { get: "open", list: "open", create: "open", update: "open", delete: "open" });
    expect(compare([owner], [owner, all])[0]?.summary).toBe(
      "New Firestore rule for /{document=**} in firestore.rules lets anyone on the internet read and write it, no sign-in needed.",
    );
  });

  it("treats an operation the old rule did not allow at all as closed", () => {
    expect(compare([rule("/a", { get: "restricted" })], [rule("/a", { get: "restricted", delete: "signed-in" })])[0]?.summary).toContain("delete it; before, nobody could");
  });
});
