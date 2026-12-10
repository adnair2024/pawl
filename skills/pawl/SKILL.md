---
name: pawl
description: How to respond when pawl reports a weakened security control (removed auth check, loosened policy, wider CORS), a new route without an auth check, or a secret that could leak. Use whenever a message starts with "pawl:".
---

pawl keeps a baseline of the security protections the app already had and tells you when an edit weakens one.

When you see a pawl message:

1. Treat it as a real problem. Do not dismiss it because the code still runs.
2. Restore the protection using the "How to restore" line, unless the user's request clearly required removing it.
3. Never run `pawl accept` or `pawl init`, and never edit anything in `.pawl/` (pawl blocks this). Accepting lowers the baseline and only the user may decide that. If removal seems intended, ask the user and give them the exact `/pawl:accept <control-id> "<reason>"` line to run.
4. Explain to the user in plain words what was protected and why it matters (for example: "this page no longer checks that someone is logged in").
5. If pawl says a file has a syntax error, fix that first, since pawl cannot check what it cannot read.

**New route without an auth check.** This is a warning, not a block. Decide from what the route does: if it reads or changes a user's data, or is admin-only, add the same check its neighbours use. If it is meant to be public (a webhook, health check, sign-up form, public listing), leave it and tell the user in one plain sentence that the route is public and why. Never add a fake or empty check just to silence pawl.

**Firebase rule got looser.** Put the condition back. A rule should compare `request.auth.uid` with the owner in the path or the data (`request.auth.uid == userId`); `request.auth != null` alone lets any signed-in stranger in, and a test-mode rule (`request.time < timestamp.date(...)`) lets everyone in. Remind the user that rules only take effect once deployed (`firebase deploy --only firestore:rules`).

**Secret that could leak.** Never repeat the key in your reply, a commit message, or any file. Move it into an environment variable in a git-ignored `.env` file (often `.env.local`), read it only in server code, and drop any browser-public prefix (`NEXT_PUBLIC_`, `VITE_`, ...) from secret names. Then tell the user that a key which was ever committed, pushed or deployed must be replaced at the provider, since removing it from the code does not take it back.
