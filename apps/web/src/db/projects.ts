import { and, desc, eq } from "drizzle-orm";
import type { Db } from "./client";
import { projects } from "./schema";

// Every query here filters by the owner. Keep it that way.

interface NewUpload {
  userId: string;
  title: string;
  extension: string;
  expectedBytes: number;
}

export async function createUploadProject(
  db: Db,
  { userId, title, extension, expectedBytes }: NewUpload,
): Promise<{ id: string; rawVideoKey: string }> {
  const id = crypto.randomUUID();
  const rawVideoKey = `raw/${userId}/${id}.${extension}`;
  await db
    .insert(projects)
    .values({ id, userId, title, rawVideoKey, expectedBytes });
  return { id, rawVideoKey };
}

/** Finds a project that is still waiting for its file. */
export async function findUploadProject(db: Db, userId: string, id: string) {
  const [project] = await db
    .select({
      id: projects.id,
      rawVideoKey: projects.rawVideoKey,
      expectedBytes: projects.expectedBytes,
    })
    .from(projects)
    .where(
      and(
        eq(projects.id, id),
        eq(projects.userId, userId),
        eq(projects.status, "uploading"),
      ),
    );
  return project ?? null;
}

export function listProjects(db: Db, userId: string) {
  return db
    .select({
      id: projects.id,
      title: projects.title,
      status: projects.status,
      createdAt: projects.createdAt,
    })
    .from(projects)
    .where(eq(projects.userId, userId))
    .orderBy(desc(projects.createdAt))
    .limit(50);
}
