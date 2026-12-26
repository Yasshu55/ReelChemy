import type { Plan, Seen } from "@reelchemy/editorial";
import type {
  CaptionStyle,
  CutoutPart,
  EdlPatchResponse,
  EdlV1,
  Silence,
  ReferenceMeasures,
  Stretch,
  Style,
  StyleBeat,
  Transcript,
} from "@reelchemy/edl";
import type { EditChecks } from "../lib/check";
import type { ExportChecks } from "../lib/render-checks";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// SPEC.md §5. After an edit here, run `pnpm --filter @reelchemy/web db:generate`
// and commit the new migration. Never change a migration that has been applied.

const id = () => uuid().primaryKey().defaultRandom();
const timestamptz = () => timestamp({ withTimezone: true });
const createdAt = () => timestamptz().notNull().defaultNow();
const userId = () =>
  uuid()
    .notNull()
    .references(() => users.id);

/** Limits a text column to a fixed list of values. */
const oneOf = (name: string, column: AnyPgColumn, values: readonly string[]) =>
  check(
    name,
    sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`,
  );

const PROJECT_STATUSES = ["uploading", "ingesting", "ready", "failed"] as const;
const STT_PROVIDERS = ["deepgram", "sarvam", "whisper"] as const;
const STT_MODES = [
  "default",
  "transcribe",
  "codemix",
  "translit",
  "verbatim",
] as const;
const EDL_SOURCES = ["initial_auto", "manual_ui", "ai_prompt", "ai_director"] as const;
const RENDER_STATUSES = ["queued", "rendering", "completed", "failed"] as const;
/** "transcription" is a part of the ingest with the same attempt, so their times must not be added. */
const PIPELINE_STAGES = ["ingest", "transcription", "ai_patch", "render", "ai_plan", "asset", "stills", "keyframes", "reference", "graphic"] as const;
const ASSET_STATUSES = ["uploading", "processing", "ready", "failed"] as const;
const CUTOUT_STATUSES = ["processing", "ready", "failed"] as const;
const ASSET_TYPES = ["image/png", "image/jpeg", "video/mp4", "video/webm", "audio/mpeg", "audio/mp4", "audio/wav"] as const;
const ASSET_ORIGINS = ["upload", "stock", "generated"] as const;
export const RUN_MODES = ["full", "captions"] as const;
export const RUN_PACES = ["gentle", "tight"] as const;
/** "auto" takes the format that is nearest to the shape of the upload. */
export const RUN_FORMATS = ["auto", "vertical", "horizontal"] as const;
/** In this order. A captions run goes from "waiting" to "export". */
const RUN_STEPS = ["waiting", "style", "pictures", "storyboard", "planning", "clips", "graphics", "checking", "saving", "export", "rendering", "failed"] as const;
const USER_STYLE_STATUSES = ["uploading", "processing", "ready", "failed"] as const;
const PROPOSAL_STATUSES = ["planning", "ready", "failed", "approved", "dismissed"] as const;
const PIPELINE_STATUSES = ["success", "error"] as const;
const CREDIT_REASONS = [
  "signup_bonus",
  "purchase",
  "render_debit",
  "render_refund",
] as const;

export const users = pgTable("users", {
  id: id(),
  email: text().notNull().unique(),
  name: text(),
  role: text().notNull().default("user"),
  passwordHash: text(),
  googleSub: text().unique(),
  createdAt: createdAt(),
});

export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: id(),
    userId: userId(),
    familyId: uuid().notNull(),
    /** SHA-256 of the opaque token. The token itself is never stored. */
    tokenHash: text().notNull().unique(),
    expiresAt: timestamptz().notNull(),
    revokedAt: timestamptz(),
    consumedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId), index().on(t.familyId)],
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    userId: userId(),
    title: text().notNull(),
    status: text({ enum: PROJECT_STATUSES }).notNull().default("uploading"),
    rawVideoKey: text().notNull(),
    expectedBytes: bigint({ mode: "number" }).notNull(),
    // Measured or produced during ingest, so null until then.
    rawDurationMs: integer(),
    rawSizeBytes: bigint({ mode: "number" }),
    rawEtag: text(),
    playbackKey: text(),
    audioKey: text(),
    mediaExpiresAt: timestamptz(),
    ingestJobId: uuid().unique(),
    ingestDeadline: timestamptz(),
    providerJobId: text(),
    /** Private vendor evidence. Never return it to a browser. */
    transcriptRawJson: jsonb().$type<unknown>(),
    normalizedTranscriptJson: jsonb().$type<Transcript>(),
    silencesJson: jsonb().$type<Silence[]>(),
    currentEdlVersionId: uuid(),
    redoIds: uuid().array().notNull().default([]),
    /** Recent undo and redo requests, so a repeated one changes nothing. */
    historyRequestIds: uuid().array().notNull().default([]),
    sttProvider: text({ enum: STT_PROVIDERS }).notNull().default("deepgram"),
    sttMode: text({ enum: STT_MODES }).notNull().default("default"),
    errorMessage: text(),
    createdAt: createdAt(),
    updatedAt: timestamptz()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index().on(t.userId),
    unique().on(t.id, t.userId),
    // The head must be one of this project's own versions.
    foreignKey({
      name: "projects_head_fk",
      columns: [t.id, t.currentEdlVersionId],
      foreignColumns: [edlVersions.projectId, edlVersions.id],
    }),
    oneOf("projects_status_check", t.status, PROJECT_STATUSES),
    oneOf("projects_stt_provider_check", t.sttProvider, STT_PROVIDERS),
    oneOf("projects_stt_mode_check", t.sttMode, STT_MODES),
  ],
);

/** Immutable history. Undo and redo move the project head between rows. */
export const edlVersions = pgTable(
  "edl_versions",
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references((): AnyPgColumn => projects.id),
    versionNumber: integer().notNull(),
    parentVersionId: uuid(),
    requestId: uuid().notNull(),
    source: text({ enum: EDL_SOURCES }).notNull(),
    promptText: text(),
    patchJson: jsonb().$type<EdlPatchResponse>(),
    edlJson: jsonb().$type<EdlV1>().notNull(),
    modelUsed: text(),
    createdAt: createdAt(),
  },
  (t) => [
    // These also serve lookups by project.
    unique().on(t.projectId, t.id),
    unique().on(t.projectId, t.versionNumber),
    unique().on(t.projectId, t.requestId),
    foreignKey({
      name: "edl_versions_parent_fk",
      columns: [t.projectId, t.parentVersionId],
      foreignColumns: [t.projectId, t.id],
    }),
    oneOf("edl_versions_source_check", t.source, EDL_SOURCES),
  ],
);

export const renderJobs = pgTable(
  "render_jobs",
  {
    id: id(),
    projectId: uuid().notNull(),
    userId: userId(),
    edlVersionId: uuid().notNull(),
    requestId: uuid().notNull(),
    deadline: timestamptz().notNull(),
    status: text({ enum: RENDER_STATUSES }).notNull().default("queued"),
    progressPct: integer().notNull().default(0),
    outputVideoKey: text(),
    outputSizeBytes: bigint({ mode: "number" }),
    renderDurationMs: integer(),
    errorMessage: text(),
    /** What the worker measured in the finished file. */
    checks: jsonb().$type<ExportChecks>(),
    createdAt: createdAt(),
    completedAt: timestamptz(),
  },
  (t) => [
    unique().on(t.projectId, t.requestId),
    foreignKey({
      name: "render_jobs_owner_fk",
      columns: [t.projectId, t.userId],
      foreignColumns: [projects.id, projects.userId],
    }),
    foreignKey({
      name: "render_jobs_version_fk",
      columns: [t.projectId, t.edlVersionId],
      foreignColumns: [edlVersions.projectId, edlVersions.id],
    }),
    oneOf("render_jobs_status_check", t.status, RENDER_STATUSES),
    check("render_jobs_progress_check", sql`${t.progressPct} between 0 and 100`),
  ],
);

/** Pictures and clips of a project. A ready one never changes, so edits can name it. */
export const projectAssets = pgTable(
  "project_assets",
  {
    id: id(),
    projectId: uuid().notNull(),
    userId: userId(),
    requestId: uuid().notNull(),
    status: text({ enum: ASSET_STATUSES }).notNull().default("uploading"),
    /** What the picture shows, in the words of the user. */
    description: text().notNull(),
    contentType: text({ enum: ASSET_TYPES }).notNull(),
    /** "stock" comes from a public library, and never proves a claim. "generated" is a film that a model drew for one scene. */
    origin: text({ enum: ASSET_ORIGINS }).notNull().default("upload"),
    /** The key of the upload, or the public address of a stock file. */
    rawKey: text().notNull(),
    expectedBytes: integer().notNull(),
    /** Who made a stock file, and where it can be found. */
    credit: text(),
    sourceUrl: text(),
    /** Set when it is processed. Of a generated film it is the timing that it was drawn for. */
    rawEtag: text(),
    jobId: uuid().unique(),
    deadline: timestamptz(),
    attempts: integer().notNull().default(0),
    normalizedKey: text(),
    normalizedBytes: integer(),
    width: integer(),
    height: integer(),
    /** Only for clips. */
    durationMs: integer(),
    /** What a model saw in it. Null until one has looked. */
    seenJson: jsonb().$type<Seen>(),
    errorCode: text(),
    /** When the user confirmed the right to use this music. Pictures do not need it. */
    rightsConfirmedAt: timestamptz(),
    /** The user removed it. Saved edits that use it still can. */
    hiddenAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.projectId, t.requestId),
    foreignKey({
      name: "project_assets_owner_fk",
      columns: [t.projectId, t.userId],
      foreignColumns: [projects.id, projects.userId],
    }),
    oneOf("project_assets_status_check", t.status, ASSET_STATUSES),
    oneOf("project_assets_type_check", t.contentType, ASSET_TYPES),
    oneOf("project_assets_origin_check", t.origin, ASSET_ORIGINS),
    check("project_assets_rights_check", sql`${t.contentType} not like 'audio/%' or ${t.rightsConfirmedAt} is not null`),
  ],
);

/** Videos that show only where the people are, for words behind them (SPEC.md §7.7). */
export const cutouts = pgTable(
  "cutouts",
  {
    /** Also the ID of its job. */
    id: id(),
    projectId: uuid().notNull(),
    userId: userId(),
    status: text({ enum: CUTOUT_STATUSES }).notNull().default("processing"),
    /** What was asked for, in frames of the source. */
    stretches: jsonb().$type<Stretch[]>().notNull(),
    /** What the video holds. Null until it is ready. */
    parts: jsonb().$type<CutoutPart[]>(),
    outputKey: text(),
    deadline: timestamptz().notNull(),
    latencyMs: integer(),
    errorCode: text(),
    createdAt: createdAt(),
  },
  (t) => [
    // One at a time for a project, however many tabs ask.
    uniqueIndex("cutouts_running_unique").on(t.projectId).where(sql`${t.status} = 'processing'`),
    index("cutouts_project_index").on(t.projectId),
    foreignKey({
      name: "cutouts_owner_fk",
      columns: [t.projectId, t.userId],
      foreignColumns: [projects.id, projects.userId],
    }),
    oneOf("cutouts_status_check", t.status, CUTOUT_STATUSES),
    check("cutouts_ready_check", sql`(${t.status} = 'ready') = (${t.parts} is not null and ${t.outputKey} is not null)`),
  ],
);

/** What a user wants in every video of a style, as asked for in the chat. */
export const styleRules = pgTable(
  "style_rules",
  {
    id: id(),
    userId: userId(),
    /** The ID of a folder or of a private style. A rule outlives a folder that is taken away. */
    styleId: text().notNull(),
    rule: text().notNull(),
    /** The look of the captions that came with it. */
    captions: jsonb().$type<Partial<Pick<CaptionStyle, "preset" | "textColor" | "highlightColor" | "uppercase">>>(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.userId, t.styleId, t.rule)],
);

/**
 * What Wikimedia Commons answered, for a day. Shared by all users, because it
 * holds nothing about anybody. An expired row is written over, never deleted.
 */
export const stockSearches = pgTable("stock_searches", {
  /** A hash of the search. */
  key: text().primaryKey(),
  answer: jsonb().notNull(),
  expiresAt: timestamptz().notNull(),
});

/** Private styles, each made from a reference video of the user (SPEC.md §6.10). */
export const userStyles = pgTable(
  "user_styles",
  {
    id: id(),
    userId: userId(),
    /** With whose raw footage it was uploaded. What it costs is recorded there. */
    projectId: uuid(),
    status: text({ enum: USER_STYLE_STATUSES }).notNull().default("uploading"),
    /** When the user confirmed the right to use the video. Nothing is taken without it. */
    rightsConfirmedAt: timestamptz().notNull(),
    rawKey: text().notNull(),
    expectedBytes: integer().notNull(),
    // Set when it is processed.
    rawEtag: text(),
    jobId: uuid().unique(),
    /** Of the worker, and then of the model that writes the style. */
    deadline: timestamptz(),
    measuresJson: jsonb().$type<ReferenceMeasures>(),
    // Set once it is ready.
    name: text(),
    styleJson: jsonb().$type<Style>(),
    /** What the AI reads: the rules, the measured numbers and the beats. */
    guide: text(),
    beatsJson: jsonb().$type<StyleBeat[]>(),
    /** Under a prefix that does not expire. */
    stillKeys: text().array().notNull().default(sql`'{}'::text[]`),
    errorCode: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.userId),
    foreignKey({
      name: "user_styles_project_fk",
      columns: [t.projectId, t.userId],
      foreignColumns: [projects.id, projects.userId],
    }),
    oneOf("user_styles_status_check", t.status, USER_STYLE_STATUSES),
    check("user_styles_ready_check", sql`${t.status} <> 'ready' or (${t.name} is not null and ${t.styleJson} is not null and ${t.guide} is not null)`),
  ],
);

/** The way of one project from upload to MP4 without a click. */
export const editRuns = pgTable(
  "edit_runs",
  {
    /** Also the request ID of its proposal, version and export. */
    id: id(),
    projectId: uuid().notNull().unique(),
    userId: userId(),
    mode: text({ enum: RUN_MODES }).notNull(),
    /** An ID from the model settings. It can be gone later, so nothing here checks it. */
    model: text().notNull(),
    pace: text({ enum: RUN_PACES }).notNull(),
    format: text({ enum: RUN_FORMATS }).notNull().default("auto"),
    /** The folder in styles/, or a private style. It can be gone later, so nothing here checks it. */
    style: text().notNull().default("paper"),
    /** A style that is still being made from a reference video. If that fails, `style` stays. */
    referenceStyleId: uuid().references(() => userStyles.id, { onDelete: "set null" }),
    /** Whether clips from public libraries may be shown. */
    footage: boolean().notNull(),
    wish: text(),
    /** Runs with the same tag stand side by side in the report. */
    tag: text(),
    step: text({ enum: RUN_STEPS }).notNull().default("waiting"),
    /** One process at a time works on a run. After this another may take over. */
    leaseUntil: timestamptz(),
    attempts: integer().notNull().default(0),
    /** Why the video has captions only, although more was asked for. */
    note: text(),
    /** What the last look at the edit found. Null if there was none. */
    checks: jsonb().$type<EditChecks>(),
    errorCode: text(),
    proposalId: uuid(),
    renderJobId: uuid(),
    createdAt: createdAt(),
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "edit_runs_owner_fk",
      columns: [t.projectId, t.userId],
      foreignColumns: [projects.id, projects.userId],
    }),
    oneOf("edit_runs_mode_check", t.mode, RUN_MODES),
    oneOf("edit_runs_pace_check", t.pace, RUN_PACES),
    oneOf("edit_runs_format_check", t.format, RUN_FORMATS),
    oneOf("edit_runs_step_check", t.step, RUN_STEPS),
  ],
);

/** What the user decided about a plan. Kept to learn which ideas are liked. */
export interface Decisions {
  /** Ideas that were changed before the approval, in order. */
  changes: { groupId: string; change: string }[];
  /** Set by the approval. */
  accepted?: string[];
}

/** What the AI suggested. Only the edit made from it is ever drawn. */
export const editProposals = pgTable(
  "edit_proposals",
  {
    id: id(),
    projectId: uuid().notNull(),
    userId: userId(),
    baseVersionId: uuid().notNull(),
    requestId: uuid().notNull(),
    status: text({ enum: PROPOSAL_STATUSES }).notNull().default("planning"),
    /** Goes up with every change of the plan. */
    revision: integer().notNull().default(1),
    /** A plan that is still in the making after this has failed. */
    deadline: timestamptz().notNull(),
    planJson: jsonb().$type<Plan>(),
    decisionsJson: jsonb().$type<Decisions>().notNull().default({ changes: [] }),
    /** Recent changes, so a repeated one changes nothing. */
    requestIds: uuid().array().notNull().default([]),
    modelUsed: text().notNull(),
    promptVersion: text().notNull(),
    errorCode: text(),
    resultVersionId: uuid(),
    createdAt: createdAt(),
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.projectId, t.requestId),
    // At most one at a time is waiting for the user.
    uniqueIndex("edit_proposals_open").on(t.projectId).where(sql`${t.status} in ('planning', 'ready')`),
    foreignKey({
      name: "edit_proposals_owner_fk",
      columns: [t.projectId, t.userId],
      foreignColumns: [projects.id, projects.userId],
    }),
    foreignKey({
      name: "edit_proposals_base_fk",
      columns: [t.projectId, t.baseVersionId],
      foreignColumns: [edlVersions.projectId, edlVersions.id],
    }),
    foreignKey({
      name: "edit_proposals_result_fk",
      columns: [t.projectId, t.resultVersionId],
      foreignColumns: [edlVersions.projectId, edlVersions.id],
    }),
    oneOf("edit_proposals_status_check", t.status, PROPOSAL_STATUSES),
  ],
);

/** One terminal row per stage and attempt. Unknown counts and costs are null. */
export const pipelineRuns = pgTable(
  "pipeline_runs",
  {
    id: id(),
    projectId: uuid().notNull(),
    userId: userId(),
    stage: text({ enum: PIPELINE_STAGES }).notNull(),
    attemptId: uuid().notNull(),
    provider: text().notNull(),
    model: text(),
    promptVersion: text(),
    /** Any ID that the automatic edit had, for what it did itself. Null for what the user asked for by hand. */
    runId: uuid(),
    /** What a call to a model was for. Null for other work, and for rows from before 2026-12-26, which hold several calls. */
    step: text(),
    effort: text(),
    latencyMs: integer().notNull(),
    /** All input together, the sum of the four below. */
    inputTokens: integer(),
    uncachedInputTokens: integer(),
    /** Written to a cache for 5 minutes, and for an hour. */
    cacheWriteTokens: integer(),
    cacheWriteHourTokens: integer(),
    cacheReadTokens: integer(),
    /** With the thinking tokens. */
    outputTokens: integer(),
    thinkingTokens: integer(),
    /** Pictures that the model was shown. */
    images: integer(),
    schemaValidFirstPass: boolean(),
    /** By the price table of llm/prices.ts. Null if it does not know. */
    estimatedCostUsd: numeric({ precision: 10, scale: 6 }),
    /** What Claude Code itself says. */
    reportedCostUsd: numeric({ precision: 10, scale: 6 }),
    retryCount: integer().notNull().default(0),
    errorCode: text(),
    status: text({ enum: PIPELINE_STATUSES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.stage, t.attemptId),
    index().on(t.projectId),
    foreignKey({
      name: "pipeline_runs_owner_fk",
      columns: [t.projectId, t.userId],
      foreignColumns: [projects.id, projects.userId],
    }),
    oneOf("pipeline_runs_stage_check", t.stage, PIPELINE_STAGES),
    oneOf("pipeline_runs_status_check", t.status, PIPELINE_STATUSES),
  ],
);

/** Inactive through Layer 4. Nothing writes to it before Layer 5. */
export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: id(),
    userId: userId(),
    delta: integer().notNull(),
    reason: text({ enum: CREDIT_REASONS }).notNull(),
    /** Idempotency key for webhooks and render jobs. */
    referenceId: text().notNull().unique(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.userId),
    oneOf("credit_ledger_reason_check", t.reason, CREDIT_REASONS),
  ],
);

export const authAttempts = pgTable("auth_attempts", {
  stateHash: text().primaryKey(),
  expiresAt: timestamptz().notNull(),
});

export const rateLimits = pgTable(
  "rate_limits",
  {
    bucket: text().notNull(),
    windowStart: timestamptz().notNull(),
    count: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.bucket, t.windowStart] })],
);
