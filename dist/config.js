"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SETTINGS = exports.DEFAULTS = void 0;
exports.readConfig = readConfig;
exports.writeConfig = writeConfig;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
exports.DEFAULTS = { refreshOnStart: true };
/** Setting names as the user types them, mapped to their keys. */
exports.SETTINGS = { "refresh-on-start": "refreshOnStart" };
const configPath = (root) => (0, node_path_1.join)(root, ".pawl", "config.json");
/** The settings, with defaults for anything missing. An unreadable file means defaults, never a crash. */
function readConfig(root) {
    try {
        const raw = JSON.parse((0, node_fs_1.readFileSync)(configPath(root), "utf8"));
        return { refreshOnStart: typeof raw.refreshOnStart === "boolean" ? raw.refreshOnStart : exports.DEFAULTS.refreshOnStart };
    }
    catch {
        return { ...exports.DEFAULTS };
    }
}
function writeConfig(root, config) {
    const path = configPath(root);
    (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(path), { recursive: true });
    (0, node_fs_1.writeFileSync)(`${path}.tmp`, JSON.stringify(config, null, 2) + "\n");
    (0, node_fs_1.renameSync)(`${path}.tmp`, path);
}
