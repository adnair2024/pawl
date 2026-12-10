"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.routeOf = routeOf;
/** URL path for a Next.js app/ page or route file, with a concrete sample for dynamic segments. */
function routeOf(file) {
    const dir = file.replace(/^(src\/)?app\//, "").split("/").slice(0, -1);
    const shown = [];
    const sample = [];
    for (const seg of dir) {
        if (/^\(.*\)$/.test(seg) || seg.startsWith("@"))
            continue; // route groups and parallel slots are not in the URL
        shown.push(seg);
        sample.push(/^\[\[\.\.\./.test(seg) ? "" : /^\[\.\.\./.test(seg) ? "x/y" : /^\[.*\]$/.test(seg) ? "x" : seg);
    }
    return { route: `/${shown.join("/")}`, sample: `/${sample.filter(Boolean).join("/")}` };
}
