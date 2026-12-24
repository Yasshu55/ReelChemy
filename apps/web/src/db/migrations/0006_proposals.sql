CREATE TABLE "edit_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"base_version_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"status" text DEFAULT 'planning' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"plan_json" jsonb,
	"decisions_json" jsonb DEFAULT '{"changes":[]}'::jsonb NOT NULL,
	"request_ids" uuid[] DEFAULT '{}' NOT NULL,
	"model_used" text NOT NULL,
	"prompt_version" text NOT NULL,
	"error_code" text,
	"result_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "edit_proposals_projectId_requestId_unique" UNIQUE("project_id","request_id"),
	CONSTRAINT "edit_proposals_status_check" CHECK ("edit_proposals"."status" in ('planning', 'ready', 'failed', 'approved', 'dismissed'))
);
--> statement-breakpoint
ALTER TABLE "edit_proposals" ADD CONSTRAINT "edit_proposals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_proposals" ADD CONSTRAINT "edit_proposals_owner_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."projects"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_proposals" ADD CONSTRAINT "edit_proposals_base_fk" FOREIGN KEY ("project_id","base_version_id") REFERENCES "public"."edl_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_proposals" ADD CONSTRAINT "edit_proposals_result_fk" FOREIGN KEY ("project_id","result_version_id") REFERENCES "public"."edl_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "edit_proposals_open" ON "edit_proposals" USING btree ("project_id") WHERE "edit_proposals"."status" in ('planning', 'ready');--> statement-breakpoint
-- Suggested edits, SPEC.md §6.7. Each function locks the project row first, so
-- parallel requests see each other.

-- Notes a plan before the model is asked, so that a reload finds it and a crash
-- cannot pay twice. Outcomes: recorded, duplicate (this request already made
-- one), open (another one waits for the user), stale (the project is no longer
-- at the expected version), missing (not a ready project of this user).
CREATE FUNCTION open_proposal(
  p_id uuid,
  p_user uuid,
  p_project uuid,
  p_request uuid,
  p_expected uuid,
  p_deadline timestamptz,
  p_model text,
  p_prompt_version text
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_head uuid;
BEGIN
  SELECT p.current_edl_version_id INTO v_head FROM projects p
    WHERE p.id = p_project AND p.user_id = p_user AND p.status = 'ready'
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  PERFORM 1 FROM edit_proposals e
    WHERE e.project_id = p_project AND e.request_id = p_request;
  IF FOUND THEN
    RETURN 'duplicate';
  ELSIF v_head IS DISTINCT FROM p_expected THEN
    RETURN 'stale';
  END IF;

  -- Neither can be approved any more.
  UPDATE edit_proposals e
    SET status = 'failed', error_code = 'plan_deadline', updated_at = now()
    WHERE e.project_id = p_project AND e.status = 'planning' AND e.deadline <= now();
  UPDATE edit_proposals e
    SET status = 'dismissed', updated_at = now()
    WHERE e.project_id = p_project AND e.status = 'ready'
      AND e.base_version_id IS DISTINCT FROM v_head;
  PERFORM 1 FROM edit_proposals e
    WHERE e.project_id = p_project AND e.status IN ('planning', 'ready');
  IF FOUND THEN
    RETURN 'open';
  END IF;

  INSERT INTO edit_proposals
      (id, project_id, user_id, request_id, base_version_id, deadline,
       model_used, prompt_version)
    VALUES
      (p_id, p_project, p_user, p_request, p_expected, p_deadline, p_model,
       p_prompt_version);
  RETURN 'recorded';
END;
$$;
--> statement-breakpoint
-- Saves the accepted part of a plan as one new version and closes the plan.
-- Outcomes: those of append_version, and changed (the plan is not the one the
-- user saw, or it is closed).
CREATE FUNCTION approve_proposal(
  p_id uuid,
  p_user uuid,
  p_project uuid,
  p_request uuid,
  p_expected uuid,
  p_revision integer,
  p_accepted jsonb,
  p_patch jsonb,
  p_edl jsonb
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_proposal edit_proposals%ROWTYPE;
  v_outcome text;
BEGIN
  PERFORM 1 FROM projects p
    WHERE p.id = p_project AND p.user_id = p_user AND p.status = 'ready'
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  SELECT e.* INTO v_proposal FROM edit_proposals e
    WHERE e.id = p_id AND e.project_id = p_project AND e.user_id = p_user
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  PERFORM 1 FROM edl_versions v
    WHERE v.id = v_proposal.result_version_id AND v.request_id = p_request;
  IF FOUND THEN
    RETURN 'duplicate';
  ELSIF v_proposal.status <> 'ready' OR v_proposal.revision <> p_revision THEN
    RETURN 'changed';
  ELSIF v_proposal.base_version_id IS DISTINCT FROM p_expected THEN
    RETURN 'stale';
  END IF;

  v_outcome := append_version(p_user, p_project, p_request, p_expected,
    'ai_director', p_patch, p_edl, NULL, v_proposal.model_used);
  -- Another change already used this request, so it is not this approval.
  IF v_outcome = 'duplicate' THEN
    RETURN 'changed';
  ELSIF v_outcome <> 'recorded' THEN
    RETURN v_outcome;
  END IF;
  UPDATE edit_proposals e
    SET status = 'approved',
        decisions_json = e.decisions_json || jsonb_build_object('accepted', p_accepted),
        result_version_id = (SELECT v.id FROM edl_versions v
          WHERE v.project_id = p_project AND v.request_id = p_request),
        updated_at = now()
    WHERE e.id = p_id;
  RETURN 'recorded';
END;
$$;
