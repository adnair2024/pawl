import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** The CLI tests run the built dist/cli.js, so compile it once, before any test file starts. */
export default function setup(): void {
  const root = join(__dirname, "..");
  execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc")], { cwd: root, stdio: "inherit" });
}
