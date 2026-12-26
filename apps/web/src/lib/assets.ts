import { type EdlV1, usedAssets } from "@reelchemy/edl";
import { z } from "zod";
import {
  type Asset,
  claimAsset,
  createAsset,
  findAsset,
  findAssetAttempt,
  findReadyAssets,
  finishAsset,
  hideAsset,
  listAssets,
} from "../db/assets";
import {
  IMAGE_TYPES,
  type ImageTicket,
  isMusicType,
  MAX_DESCRIPTION_LENGTH,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_MUSIC,
  MAX_MUSIC_BYTES,
  MUSIC_TYPES,
} from "./asset-rules";
import { requireAuth } from "./auth";
import { HttpError, readJson } from "./http";
import { type IngestContext, parseProjectId, readUpload, URL_MARGIN_SECONDS } from "./ingest";
import { requireOrigin } from "./origin";
import { presign, presignUpload } from "./r2";
import { takeToken } from "./rate-limit";
import type { AuthContext } from "./refresh";
import { readWorkerEvent } from "./webhook";
import { DispatchError, dispatchJob } from "./worker";

/** Uploads, and separately attempts to process one, per user in ten minutes. */
const MAX_REQUESTS = 40;
/** A picture takes seconds. This also covers a slow start of a cloud worker. */
export const ASSET_DEADLINE_SECONDS = 180;

const shared = { requestId: z.uuid(), description: z.string().trim().min(1).max(MAX_DESCRIPTION_LENGTH) };
const CreateSchema = z.discriminatedUnion("contentType", [
  z.strictObject({
    ...shared,
    contentType: z.enum(IMAGE_TYPES),
    contentLength: z.int().min(1).max(MAX_IMAGE_BYTES),
  }),
  z.strictObject({
    ...shared,
    contentType: z.enum(MUSIC_TYPES),
    contentLength: z.int().min(1).max(MAX_MUSIC_BYTES),
    /** Without this yes no music is taken. The time is stored with the file. */
    rightsConfirmed: z.literal(true),
  }),
]);

const ENDINGS: Record<Asset["contentType"], string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
};

/** A "graphic" is a see-through film that a model drew. */
type AssetKind = "picture" | "clip" | "music" | "graphic";
export const kindOf = (type: Asset["contentType"]): AssetKind => (isMusicType(type) ? "music" : type === "video/mp4" ? "clip" : type === "video/webm" ? "graphic" : "picture");
/** What the worker makes. All music gets one form. */
const madeType = (type: Asset["contentType"]) => (isMusicType(type) ? "audio/mp4" : type);

/** Must match pictureKey in the worker's asset.ts. A test compares them. */
export function pictureKey(projectId: string, jobId: string, type: Asset["contentType"]): string {
  const name = { picture: `picture.${ENDINGS[type]}`, clip: "clip.mp4", music: "music.m4a", graphic: "graphic.webm" }[kindOf(type)];
  return `derived/${projectId}/${jobId}/${name}`;
}

/** Before the video is processed there is no date yet, and nothing has expired. */
const isExpired = ({ mediaExpiresAt }: { mediaExpiresAt: Date | null }) =>
  mediaExpiresAt !== null && mediaExpiresAt.getTime() <= Date.now();

const noStore = { headers: { "cache-control": "no-store" } };

/** Makes room for a picture or music and signs its upload. Repeating it signs anew. */
export async function addAsset(
  request: Request,
  projectId: string,
  { env, db }: AuthContext,
): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const id = parseProjectId(projectId);
  const { requestId, contentType, contentLength, description } = await readJson(request, CreateSchema);
  const isMusic = isMusicType(contentType);
  await takeToken(db, `asset-upload:${userId}`, MAX_REQUESTS);

  const assetId = crypto.randomUUID();
  const rawKey = `raw/${userId}/${id}/${assetId}.${ENDINGS[contentType]}`;
  const outcome = await createAsset(
    db,
    { id: assetId, userId, projectId: id, requestId, description, contentType, rawKey, bytes: contentLength, rightsConfirmed: isMusic },
    isMusic ? MAX_MUSIC : MAX_IMAGES,
  );
  if (outcome === "missing") throw new HttpError(404, "not_found");
  if (outcome === "full") throw new HttpError(409, isMusic ? "too_much_music" : "too_many_images");
  const asset = await findAsset(db, userId, id, { requestId });
  if (!asset) throw new HttpError(404, "not_found");
  if (isExpired(asset)) throw new HttpError(410, "media_expired");
  const isSame =
    asset.status === "uploading" &&
    asset.contentType === contentType &&
    asset.expectedBytes === contentLength;
  if (!isSame) throw new HttpError(409, "already_requested");

  const uploadUrl = await presignUpload(env, { key: asset.rawKey, contentType, contentLength });
  const ticket: ImageTicket = { assetId: asset.id, uploadUrl };
  // The URL grants access by itself, so it must not be cached or logged.
  return Response.json(ticket, noStore);
}

/** Fails an attempt that ran out of time. Anyone reading the project may. */
async function failIfOverdue(
  db: AuthContext["db"],
  { status, jobId, deadline }: Pick<Asset, "status" | "jobId" | "deadline">,
): Promise<boolean> {
  if (status !== "processing" || !jobId || !deadline || deadline.getTime() > Date.now()) return false;
  await finishAsset(db, jobId, ASSET_DEADLINE_SECONDS * 1000, { errorCode: "asset_deadline" });
  return true;
}

const accepted = (status: Asset["status"]) => Response.json({ status }, { status: 202, ...noStore });

/** Checks an uploaded picture or music, and starts the job that makes it usable. */
export async function processAsset(
  request: Request,
  projectId: string,
  assetId: string,
  { env, db, send = fetch }: IngestContext,
): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const [project, id] = [parseProjectId(projectId), parseProjectId(assetId)];
  await takeToken(db, `asset:${userId}`, MAX_REQUESTS);

  const asset = await findAsset(db, userId, project, { id });
  if (!asset || asset.hiddenAt) throw new HttpError(404, "not_found");
  const overdue = await failIfOverdue(db, asset);
  // A second click is not an error. The first one's job goes on.
  if (asset.status === "ready" || (asset.status === "processing" && !overdue)) return accepted(asset.status);
  if (asset.origin !== "upload") throw new HttpError(409, "stock_failed");
  if (isExpired(asset)) throw new HttpError(410, "media_expired");

  const { rawKey, expectedBytes, contentType } = asset;
  const { etag } = await readUpload(env, rawKey, expectedBytes, send);
  const jobId = crypto.randomUUID();
  const started = Date.now();
  const deadline = new Date(started + ASSET_DEADLINE_SECONDS * 1000);
  const claimed = await claimAsset(db, { userId, projectId: project, id }, { jobId, deadline, etag });
  if (!claimed) return accepted("processing");

  const expiresInSeconds = ASSET_DEADLINE_SECONDS + URL_MARGIN_SECONDS;
  const [url, outputUrl] = await Promise.all([
    presign(env, { method: "GET", key: rawKey, expiresInSeconds, headers: { "if-match": etag } }),
    presign(env, {
      method: "PUT",
      key: pictureKey(project, jobId, contentType),
      expiresInSeconds,
      headers: { "content-type": madeType(contentType), "if-none-match": "*" },
    }),
  ]);
  try {
    await dispatchJob(
      env,
      {
        kind: "asset",
        jobId,
        deadline,
        input: {
          projectId: project,
          assetId: id,
          contentType,
          source: { url, etag, bytes: expectedBytes },
          outputUrl,
        },
      },
      send,
    );
  } catch (error) {
    if (!(error instanceof DispatchError)) throw error;
    await finishAsset(db, jobId, Date.now() - started, { errorCode: `asset_${error.code}` });
    throw new HttpError(502, error.code);
  }
  return accepted("processing");
}

const latencyMs = z.int().nonnegative().max(2_147_483_647);
const side = z.int().positive().max(8_192);
/** AssetEvent in the worker's asset.ts. */
const EventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("failed"),
    jobId: z.uuid(),
    latencyMs,
    errorCode: z.string().regex(/^[a-z_]{1,64}$/),
  }),
  z.object({
    type: z.literal("succeeded"),
    jobId: z.uuid(),
    latencyMs,
    normalizedKey: z.string(),
    bytes: z.int().positive().max(2_147_483_647),
    /** Music has none. */
    width: side.nullable(),
    height: side.nullable(),
    durationMs: z.int().positive().max(300_000).nullable(),
  }),
]);

/** Hears from the worker. A repeated ending is fine and changes nothing. */
export async function receiveAssetEvent(request: Request, { env, db }: AuthContext): Promise<Response> {
  const event = await readWorkerEvent(request, env, EventSchema);
  const { jobId } = event;
  const stale = () => new HttpError(409, "stale_attempt");
  if (event.type === "succeeded") {
    const asset = await findAssetAttempt(db, jobId);
    if (!asset) throw stale();
    const kind = kindOf(asset.contentType);
    const hasSize = event.width !== null && event.height !== null;
    const isComplete = kind === "music" ? !hasSize && event.durationMs !== null : hasSize;
    if (!isComplete || event.normalizedKey !== pictureKey(asset.projectId, jobId, asset.contentType)) {
      throw new HttpError(400, "invalid_event");
    }
  }
  const outcome = await finishAsset(db, jobId, event.latencyMs, event);
  if (outcome === "stale") throw stale();
  return Response.json({ outcome });
}

export async function removeAsset(
  request: Request,
  projectId: string,
  assetId: string,
  { env, db }: AuthContext,
): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const outcome = await hideAsset(db, userId, parseProjectId(projectId), parseProjectId(assetId));
  if (outcome === "missing") throw new HttpError(404, "not_found");
  if (outcome === "in_use") throw new HttpError(409, "asset_in_use");
  return Response.json({ removed: true }, noStore);
}

export type AssetView = Pick<
  Asset,
  "id" | "description" | "status" | "errorCode" | "width" | "height" | "durationMs" | "origin" | "credit" | "sourceUrl"
> & {
  kind: AssetKind;
  /** The user removed it, but an earlier version may show it. */
  isRemoved: boolean;
  /** Signed anew on every read. Only once it is ready. */
  url: string | null;
};

/** The pictures, clips and music of a project. Also how a stuck one gets noticed. */
export async function readAssets(
  { env, db }: AuthContext,
  userId: string,
  projectId: string,
  expiresInSeconds: number,
): Promise<AssetView[]> {
  let assets = await listAssets(db, userId, projectId);
  const overdue = await Promise.all(assets.map((asset) => failIfOverdue(db, asset)));
  if (overdue.includes(true)) assets = await listAssets(db, userId, projectId);
  return Promise.all(
    assets.map(async ({ id, contentType, description, status, errorCode, width, height, durationMs, origin, credit, sourceUrl, hiddenAt, normalizedKey }) => ({
      id,
      kind: kindOf(contentType),
      description,
      status,
      errorCode,
      width,
      height,
      durationMs,
      origin,
      credit,
      sourceUrl,
      isRemoved: hiddenAt !== null,
      url:
        status === "ready" && normalizedKey
          ? await presign(env, { method: "GET", key: normalizedKey, expiresInSeconds })
          : null,
    })),
  );
}

/** What the worker needs to draw the pictures of this edit, and to play its music. */
export async function assetManifest(
  { env, db }: AuthContext,
  { userId, projectId, edl }: { userId: string; projectId: string; edl: EdlV1 },
  expiresInSeconds: number,
): Promise<{ ok: true; assets: Record<string, unknown>[] } | { ok: false; sceneId: string | null }> {
  const used = usedAssets(edl);
  const ready = await findReadyAssets(db, userId, projectId, used.map(({ assetId }) => assetId));
  const isMusic = new Map(ready.map(({ id, contentType }) => [id, isMusicType(contentType)]));
  // Only the music belongs to no scene.
  const missing = used.find(({ assetId, sceneId }) => isMusic.get(assetId) !== (sceneId === null));
  if (missing) return { ok: false, sceneId: missing.sceneId };
  const assets = await Promise.all(
    ready.map(async ({ id, contentType, normalizedKey, normalizedBytes, width, height, durationMs, credit }) => ({
      assetId: id,
      contentType: madeType(contentType),
      bytes: normalizedBytes,
      ...(isMusicType(contentType) ? {} : { width, height, durationMs, ...(credit ? { credit } : {}) }),
      url: await presign(env, { method: "GET", key: normalizedKey ?? "", expiresInSeconds }),
    })),
  );
  return { ok: true, assets };
}
