import { z } from "zod";
import { createUploadProject, findUploadProject } from "../db/projects";
import { requireAuth } from "./auth";
import { HttpError, readJson } from "./http";
import { STT_PROVIDERS } from "./env";
import { requireOrigin } from "./origin";
import { presignUpload } from "./r2";
import { takeToken } from "./rate-limit";
import type { AuthContext } from "./refresh";
import { listSpeech } from "./speech";
import {
  MAX_FILE_BYTES,
  type UploadTicket,
  videoContentType,
  videoExtension,
} from "./upload-rules";

const RequestSchema = z.strictObject({
  filename: z.string().min(1).max(255),
  contentLength: z.int().min(1).max(MAX_FILE_BYTES),
  /** Set when retrying, to sign a new URL for the same project. */
  projectId: z.uuid().optional(),
  /** Who writes down the speech. Counts for a new project only, which then keeps it. */
  sttProvider: z.enum(STT_PROVIDERS).optional(),
});

function titleFrom(filename: string): string {
  const name = filename
    .replace(/\.[^.]*$/, "")
    .replace(/\p{C}/gu, "")
    .trim();
  return [...name].slice(0, 120).join("") || "Untitled";
}

export async function presignVideoUpload(
  request: Request,
  { env, db }: AuthContext,
): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const body = await readJson(request, RequestSchema);
  const { filename, contentLength: expectedBytes } = body;
  const extension = videoExtension(filename);
  if (!extension) throw new HttpError(400, "unsupported_type");
  const speech = listSpeech(env);
  const sttProvider = body.sttProvider ?? speech[0]!.id;
  if (!speech.some(({ id }) => id === sttProvider)) throw new HttpError(400, "speech_not_configured");
  await takeToken(db, `upload:${userId}`, 30);

  let project: { id: string; rawVideoKey: string };
  if (body.projectId) {
    const found = await findUploadProject(db, userId, body.projectId);
    // The same answer for every mismatch says nothing about other users' IDs.
    if (
      !found?.rawVideoKey.endsWith(`.${extension}`) ||
      found.expectedBytes !== expectedBytes
    ) {
      throw new HttpError(404, "upload_not_found");
    }
    project = found;
  } else {
    const title = titleFrom(filename);
    project = await createUploadProject(db, {
      userId,
      title,
      extension,
      expectedBytes,
      sttProvider,
    });
  }

  const contentType = videoContentType(extension);
  const ticket: UploadTicket = {
    projectId: project.id,
    uploadUrl: await presignUpload(env, {
      key: project.rawVideoKey,
      contentType,
      contentLength: expectedBytes,
    }),
    contentType,
  };
  // The URL grants access by itself, so it must not be cached or logged.
  return Response.json(ticket, { headers: { "cache-control": "no-store" } });
}
