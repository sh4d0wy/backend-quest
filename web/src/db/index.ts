import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set (copy .env.example to .env in the repo root)");

// Reuse one pool across dev hot reloads instead of opening a new one per reload.
const g = globalThis as unknown as { pg?: ReturnType<typeof postgres> };
const client = (g.pg ??= postgres(process.env.DATABASE_URL));

export const db = drizzle(client, { schema, casing: "snake_case" });
