import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Per-project settings in `.pawl/config.json`, committed with the baseline so a team shares them.
 * Only the user changes them (/pawl:config); Claude is kept out of `.pawl/` like everything else there.
 */
export interface PawlConfig {
  /**
   * At session start, take in protections that are new or stronger since pawl last looked
   * (a teammate's routes, a policy added by hand). Never lowers anything. On by default.
   */
  refreshOnStart: boolean;
}

export const DEFAULTS: PawlConfig = { refreshOnStart: true };

/** Setting names as the user types them, mapped to their keys. */
export const SETTINGS: Record<string, keyof PawlConfig> = { "refresh-on-start": "refreshOnStart" };

const configPath = (root: string) => join(root, ".pawl", "config.json");

/** The settings, with defaults for anything missing. An unreadable file means defaults, never a crash. */
export function readConfig(root: string): PawlConfig {
  try {
    const raw = JSON.parse(readFileSync(configPath(root), "utf8")) as Partial<PawlConfig>;
    return { refreshOnStart: typeof raw.refreshOnStart === "boolean" ? raw.refreshOnStart : DEFAULTS.refreshOnStart };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writeConfig(root: string, config: PawlConfig): void {
  const path = configPath(root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(config, null, 2) + "\n");
  renameSync(`${path}.tmp`, path);
}
