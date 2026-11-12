-- 0056 M15 package A: more AI actions (UC-262, 263, 386, 253, 269, 383). Additive. The AI still only DRAFTS: a price-list revision DRAFT in M04, a transfer DRAFT in M05 and a requisition DRAFT in M06,
-- each created after a person's approval that is bound to the exact payload, and a different person still publishes / approves it in the owning module.

-- 1. A recommendation can now be of four kinds; an approval policy can be set for four actions. The CHECK constraints from 0055 are looked up by their text and re-created wider.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'ai.recommendation'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%inventory.reorder%' LOOP
    EXECUTE format('ALTER TABLE ai.recommendation DROP CONSTRAINT %I', c);
  END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'ai.approval_policy'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%procurement.requisition.draft%' LOOP
    EXECUTE format('ALTER TABLE ai.approval_policy DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE ai.recommendation ADD CONSTRAINT recommendation_kind_check
  CHECK (kind IN ('inventory.reorder','pricing.revision','expiry.discount','inventory.transfer'));
ALTER TABLE ai.approval_policy ADD CONSTRAINT approval_policy_action_check
  CHECK (action IN ('procurement.requisition.draft','catalogue.price_revision.draft','catalogue.discount.draft','inventory.transfer.draft'));

-- 2. Approval by two people (UC-383): a policy may ask for a second approver always, or above a size (quantity for stock actions, percent for price actions). A T3 action always needs two.
ALTER TABLE ai.approval_policy
  ADD COLUMN require_second_approver boolean NOT NULL DEFAULT false,
  ADD COLUMN second_approver_above numeric(18,6) CHECK (second_approver_above IS NULL OR second_approver_above > 0);

-- The first approver of a two-person approval. Insert-only. It is keyed by the payload hash, so an edited payload starts again with nobody approved.
CREATE TABLE ai.approval_cosign (
  tenant_id         uuid NOT NULL REFERENCES platform.tenant(id),
  recommendation_id uuid NOT NULL,
  payload_hash      text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  actor_id          uuid NOT NULL,
  approved_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, recommendation_id, payload_hash, actor_id),
  FOREIGN KEY (tenant_id, recommendation_id) REFERENCES ai.recommendation (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.approval_cosign');
GRANT SELECT, INSERT ON ai.approval_cosign TO agro_app;
CREATE TRIGGER approval_cosign_immutable BEFORE UPDATE OR DELETE ON ai.approval_cosign FOR EACH ROW EXECUTE FUNCTION shared.deny_mutation();

-- 3. A designated approver per branch and tier (UC-269, 383): when a branch has people designated for a tier, only they may approve that tier there; otherwise T2 needs ai.recommendation.decide
-- and T3 needs the owner permission ai.governance.manage.
CREATE TABLE ai.designated_approver (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  branch_id  uuid NOT NULL,
  tier       text NOT NULL CHECK (tier IN ('T2','T3')),
  user_id    uuid NOT NULL,
  set_by     uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, branch_id, tier, user_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES org.branch (tenant_id, id)
);
SELECT shared.apply_tenant_rls('ai.designated_approver');
GRANT SELECT, INSERT, DELETE ON ai.designated_approver TO agro_app;

-- 4. Franchise settings for the actions: the budget a basket of reorder recommendations must stay within (UC-253) and the transfer cost per unit used while there is no distance data (UC-386).
CREATE TABLE ai.action_setting (
  tenant_id              uuid PRIMARY KEY REFERENCES platform.tenant(id),
  reorder_budget         numeric(19,4) CHECK (reorder_budget IS NULL OR reorder_budget > 0),
  transfer_cost_per_unit numeric(19,4) CHECK (transfer_cost_per_unit IS NULL OR transfer_cost_per_unit >= 0),
  version                integer NOT NULL DEFAULT 1,
  updated_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
SELECT shared.apply_tenant_rls('ai.action_setting');
GRANT SELECT, INSERT, UPDATE ON ai.action_setting TO agro_app;

-- 5. The daily reorder proposals (UC-253 scheduled runs): one claim per branch and day, so a pass that runs every few minutes proposes once. A failed run gives its claim back (DELETE).
CREATE TABLE ai.proposal_run (
  tenant_id  uuid NOT NULL REFERENCES platform.tenant(id),
  branch_id  uuid NOT NULL,
  run_on     date NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}',
  started_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, branch_id, run_on)
);
SELECT shared.apply_tenant_rls('ai.proposal_run');
GRANT SELECT, INSERT, UPDATE, DELETE ON ai.proposal_run TO agro_app;
