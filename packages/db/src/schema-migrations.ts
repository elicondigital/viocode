/** Ordered schema steps. Each id is recorded in schema_migrations after it succeeds. */
export const SCHEMA_MIGRATION_IDS = [
  "001_create_tables",
  "002_add_columns",
  "003_backfill",
  "004_indexes_and_constraints",
  "005_session_organization",
  "006_repair_memberships",
  "007_user_local_paths",
  "008_private_dms",
  "009_org_admins",
  "010_project_groups",
  "011_approval_push_binding",
  "012_agent_run_identity",
  "013_last_activity",
  "014_card_review_ready",
] as const;

export type SchemaMigrationId = (typeof SCHEMA_MIGRATION_IDS)[number];
