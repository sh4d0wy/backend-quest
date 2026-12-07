import { readFile } from "node:fs/promises";
import path from "node:path";

// Serves content/assets/** (chapter images). Only this directory: content/exercises/*/solution.js must never be reachable.
const ROOT = path.resolve(process.cwd(), "../content/assets");
const TYPES: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" };

export async function GET(_req: Request, ctx: RouteContext<"/content-assets/[...path]">) {
  const { path: parts } = await ctx.params;
  const file = path.resolve(ROOT, ...parts);
  const type = TYPES[path.extname(file).toLowerCase()];
  if (!type || !file.startsWith(ROOT + path.sep)) return new Response("Not found", { status: 404 });
  try {
    return new Response(await readFile(file), {
      headers: {
        "Content-Type": type,
        // An SVG opened directly is a same-origin document; forbid scripts in it.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
