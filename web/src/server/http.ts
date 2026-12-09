import { connection } from "next/server";
import { SLUG } from "./content";

export class ApiError extends Error {
  constructor(public status: number, public code: "bad_request" | "not_found" | "locked" | "judge_unavailable" | "leetcode_unavailable", message: string) {
    super(message);
  }
}

export const notFound = (what: string) => new ApiError(404, "not_found", `${what} not found`);

export type SlugCtx = { params: Promise<{ slug: string }> };

export async function slugParam(ctx: SlugCtx, what: string) {
  const { slug } = await ctx.params;
  if (!SLUG.test(slug)) throw notFound(what);
  return slug;
}

/** Wraps a route handler: returns its value as JSON, and every error in the contract's error shape. */
export function route<C>(fn: (req: Request, ctx: C) => Promise<unknown>) {
  return async (req: Request, ctx: C) => {
    await connection(); // always request-time (these read the DB and content files); outside the try so Next's prerender bailout isn't caught
    try {
      return Response.json(await fn(req, ctx));
    } catch (e) {
      if (e instanceof ApiError) return Response.json({ error: { code: e.code, message: e.message } }, { status: e.status });
      console.error(e);
      return Response.json({ error: { code: "internal", message: "Internal server error" } }, { status: 500 });
    }
  };
}
