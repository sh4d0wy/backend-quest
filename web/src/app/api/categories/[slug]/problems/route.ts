import { eq } from "drizzle-orm";
import { db } from "@/db";
import { categories } from "@/db/schema";
import { notFound, route, slugParam, type SlugCtx } from "@/server/http";
import { courseChapters, problemsOf } from "@/server/queries";

// The category's Problem book: every problem of its chapters, locked chapters included.
export const GET = route(async (_req, ctx: SlugCtx, userId) => {
  const slug = await slugParam(ctx, "Category");
  const [cat] = await db.select().from(categories).where(eq(categories.slug, slug));
  if (!cat) throw notFound("Category");
  const chs = (await courseChapters(userId)).filter((r) => r.category === slug);
  const probs = await problemsOf(userId, chs.map((r) => r.id));
  return {
    category: { slug: cat.slug, title: cat.title, subject: cat.subject },
    chapters: chs
      .map((r) => ({ slug: r.slug, title: r.title, available: r.available, locked: r.locked, problems: probs.filter((p) => p.chapterId === r.id).map((p) => p.problem) }))
      .filter((c) => c.problems.length),
  };
});
