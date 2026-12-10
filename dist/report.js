"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatRegression = formatRegression;
exports.formatRegressions = formatRegressions;
exports.formatNotices = formatNotices;
function formatRegression(r) {
    return [
        `- File: ${r.file}`,
        `  Control: ${r.controlId} (${r.kind})`,
        `  What changed: ${r.summary}`,
        `  How to restore: ${r.restore}`,
    ].join("\n");
}
function formatRegressions(rs, intro) {
    return [
        `pawl: ${intro}`,
        "pawl keeps a record of the security protections this app already had. These ones got weaker or went missing:",
        "",
        ...rs.map(formatRegression),
        "",
        "Restore the protection (preferred). Only accept the change if the user confirms it is intended.",
    ].join("\n");
}
/** New routes that skip the auth check their neighbours have. Advice, never a block. */
function formatNotices(ns, final) {
    return [
        "pawl: new route without an auth check.",
        "These routes are new and do not check who is calling, while the routes around them do. That is usually a forgotten login check:",
        "",
        ...ns.map((n) => [`- File: ${n.file}`, `  Route: ${n.controlId}`, `  What pawl saw: ${n.summary}`, `  What to do: ${n.restore}`].join("\n")),
        "",
        final
            ? "Add the check if the route should be private. If it is meant to be public, tell the user that plainly in your reply. pawl will not ask about these routes again."
            : "Add the check now if the route should be private. If it is meant to be public, carry on and mention it to the user when you finish.",
    ].join("\n");
}
