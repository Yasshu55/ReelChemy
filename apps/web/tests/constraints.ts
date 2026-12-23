import { describe, expect, it } from "vitest";

/** Runs the statements as one transaction, or rejects and keeps nothing. */
export type RunTransaction = (statements: string[]) => Promise<unknown>;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [alice, bob] = [uuid(1), uuid(2)];
const [projectA, projectB] = [uuid(11), uuid(12)];
const [a1, a2, b1] = [uuid(21), uuid(22), uuid(23)];
const [req1, req2, req3] = [uuid(31), uuid(32), uuid(33)];
const attempt = uuid(41);

const user = (id: string) =>
  `insert into users (id, email) values ('${id}', '${id}@constraint.test')`;
const project = (id: string, owner: string) =>
  `insert into projects (id, user_id, title, raw_video_key, expected_bytes)
   values ('${id}', '${owner}', 't', 'raw/${owner}/${id}.mp4', 1)`;
const version = (
  id: string,
  projectId: string,
  number: number,
  requestId: string,
  parent: string | null = null,
) =>
  `insert into edl_versions
     (id, project_id, version_number, request_id, parent_version_id, source, edl_json)
   values ('${id}', '${projectId}', ${number}, '${requestId}',
           ${parent ? `'${parent}'` : "null"}, 'manual_ui', '{}')`;
const setHead = (projectId: string, versionId: string) =>
  `update projects set current_edl_version_id = '${versionId}' where id = '${projectId}'`;
const render = (
  owner: string,
  versionId: string,
  requestId = req1,
  progress = 0,
) =>
  `insert into render_jobs
     (project_id, user_id, edl_version_id, request_id, deadline, progress_pct)
   values ('${projectA}', '${owner}', '${versionId}', '${requestId}', now(), ${progress})`;
const pipelineRun = (owner: string, stage = "ingest") =>
  `insert into pipeline_runs
     (project_id, user_id, stage, attempt_id, provider, latency_ms, status)
   values ('${projectA}', '${owner}', '${stage}', '${attempt}', 'p', 1, 'success')`;
const credit = (owner: string) =>
  `insert into credit_ledger (user_id, delta, reason, reference_id)
   values ('${owner}', 1, 'signup_bonus', 'constraint-test')`;

/** Two owners with one project each. A has versions 1 and 2, B has version 1. */
const base = [
  user(alice),
  user(bob),
  project(projectA, alice),
  project(projectB, bob),
  version(a1, projectA, 1, req1),
  version(a2, projectA, 2, req2, a1),
  version(b1, projectB, 1, req1),
];

const UNIQUE = "23505";
const FOREIGN_KEY = "23503";
const CHECK = "23514";

export function describeConstraints(run: RunTransaction) {
  describe("constraints", { timeout: 30_000 }, () => {
    it("accepts a valid project, history, export and telemetry", async () => {
      // The last statement fails on purpose, so this test keeps no rows. It is
      // reached only if every statement before it was accepted.
      const statements = [
        ...base,
        setHead(projectA, a2),
        render(alice, a1),
        render(alice, a2, req2, 100),
        pipelineRun(alice),
        pipelineRun(alice, "render"),
        credit(alice),
        "select 1 / 0",
      ];
      await expect(run(statements)).rejects.toMatchObject({ code: "22012" });
    });

    it.each<[string, string[], string, string]>([
      [
        "a duplicate version number",
        [version(uuid(24), projectA, 2, req3)],
        UNIQUE,
        "edl_versions_projectId_versionNumber_unique",
      ],
      [
        "a replayed edit request",
        [version(uuid(24), projectA, 3, req2)],
        UNIQUE,
        "edl_versions_projectId_requestId_unique",
      ],
      [
        "a head from another project",
        [setHead(projectA, b1)],
        FOREIGN_KEY,
        "projects_head_fk",
      ],
      [
        "a parent from another project",
        [version(uuid(24), projectA, 3, req3, b1)],
        FOREIGN_KEY,
        "edl_versions_parent_fk",
      ],
      [
        "an export of another project's version",
        [render(alice, b1)],
        FOREIGN_KEY,
        "render_jobs_version_fk",
      ],
      [
        "an export by someone other than the owner",
        [render(bob, a1)],
        FOREIGN_KEY,
        "render_jobs_owner_fk",
      ],
      [
        "telemetry for someone other than the owner",
        [pipelineRun(bob)],
        FOREIGN_KEY,
        "pipeline_runs_owner_fk",
      ],
      [
        "a replayed export request",
        [render(alice, a1), render(alice, a2)],
        UNIQUE,
        "render_jobs_projectId_requestId_unique",
      ],
      [
        "a second terminal run for one attempt",
        [pipelineRun(alice), pipelineRun(alice)],
        UNIQUE,
        "pipeline_runs_stage_attemptId_unique",
      ],
      [
        "a replayed credit",
        [credit(alice), credit(bob)],
        UNIQUE,
        "credit_ledger_referenceId_unique",
      ],
      [
        "an unknown status",
        [`update projects set status = 'done' where id = '${projectA}'`],
        CHECK,
        "projects_status_check",
      ],
      [
        "progress over 100",
        [render(alice, a1, req1, 101)],
        CHECK,
        "render_jobs_progress_check",
      ],
    ])("rejects %s", async (_name, statements, code, constraint) => {
      await expect(run([...base, ...statements])).rejects.toMatchObject({
        code,
        constraint,
      });
    });
  });
}
