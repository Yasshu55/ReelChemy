// How the editor reads a project in the browser.
import type { ProjectView } from "./project-view";

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** ProjectView after its trip through JSON. */
export type Project = Omit<
  ProjectView,
  "createdAt" | "mediaExpiresAt" | "media" | "versions" | "latestRender"
> & {
  media: { masterUrl: string; audioUrl: string; expiresAt: string } | null;
  versions: (Omit<ProjectView["versions"][number], "createdAt"> & {
    createdAt: string;
  })[];
  latestRender: Omit<NonNullable<ProjectView["latestRender"]>, "createdAt"> | null;
};
export type Media = NonNullable<Project["media"]>;
export type ProjectAsset = Project["assets"][number];

export type ReadProblem =
  | "signed_out"
  | "not_found"
  | "media_expired"
  | "not_ready"
  | "failed";

export type ReadResult =
  | { ok: true; project: Project; current: NonNullable<Project["current"]>; media: Media }
  | { ok: false; problem: ReadProblem };

const PROBLEMS: Partial<Record<number, ReadProblem>> = {
  401: "signed_out",
  404: "not_found",
  410: "media_expired",
};

/** Reads a project that can be edited. Also signs its media URLs anew. */
export async function readProject(
  apiFetch: ApiFetch,
  id: string,
): Promise<ReadResult> {
  try {
    const response = await apiFetch(`/api/projects/${id}`);
    if (!response.ok) {
      return { ok: false, problem: PROBLEMS[response.status] ?? "failed" };
    }
    const project = (await response.json()) as Project;
    const { current, media } = project;
    if (!current || !media) return { ok: false, problem: "not_ready" };
    return { ok: true, project, current, media };
  } catch {
    return { ok: false, problem: "failed" };
  }
}
