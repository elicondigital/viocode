export { openDatabase, openConfiguredDatabase, openPostgresHandle, openSqliteHandle, type ViocodeDatabase, type DatabaseHandle } from "./client.js";
export { migrate } from "./migrate.js";
export { migratePostgres, POSTGRES_MIGRATE_SQL } from "./migrate.postgres.js";
export { SCHEMA_MIGRATION_IDS } from "./schema-migrations.js";
export {
  agentDmPairKey,
  decideLegacyDm,
  userDmPairKey,
  type LegacyDmDecision,
} from "./private-dms.js";
export { postgresSchema } from "./schema.postgres.js";
export {
  sqliteSchema,
  organizations,
  organizationMembers,
  projects,
  projectGroups,
  boardColumns,
  cards,
  rooms,
  messages,
  agentRuns,
  guardrailEvents,
  providerConfigs,
  agents,
  agentEnvVars,
  agentMemories,
  projectAgentRoles,
  reviewComments,
  appSettings,
  users,
  sessions,
  projectMembers,
  projectGitIntegrations,
  projectJiraConfigs,
  approvalRequests,
  messageReactions,
  savedMessages,
  messageAttachments,
  userProjectPaths,
  userRoomPaths,
} from "./schema.js";
