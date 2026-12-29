import { z } from "zod";
import { AGENT_PROVIDERS } from "./agent.js";
import { GIT_PROVIDERS, ISSUE_TRACKERS, MEMORY_SCOPES, MEMORY_TIERS, PROVIDER_KINDS, ROOM_KINDS } from "./models.js";

export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  description: z.string().trim().max(2000).optional(),
  repoRoot: z.string().trim().min(1).max(500).nullable().optional(),
  gitProvider: z.enum(GIT_PROVIDERS).nullable().optional(),
  gitRemote: z.string().trim().max(500).nullable().optional(),
  issueTracker: z.enum(ISSUE_TRACKERS).optional(),
  groupId: z.string().trim().min(1).nullable().optional(),
});

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    repoRoot: z.string().trim().min(1).max(1000).nullable().optional(),
    gitProvider: z.enum(GIT_PROVIDERS).nullable().optional(),
    gitRemote: z.string().trim().max(500).nullable().optional(),
    issueTracker: z.enum(ISSUE_TRACKERS).optional(),
    groupId: z.string().trim().min(1).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const createProjectGroupSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const updateProjectGroupSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const attachRepoSchema = z.object({
  repoPath: z.string().trim().min(1).max(1000),
});

export const createCardSchema = z.object({
  projectId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(20_000).optional(),
  spec: z.string().max(50_000).optional(),
  plan: z.string().max(50_000).optional(),
  status: z.string().trim().min(1).max(64).optional(),
});

export const updateCardSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    body: z.string().max(20_000).optional(),
    spec: z.string().max(50_000).optional(),
    plan: z.string().max(50_000).optional(),
    status: z.string().trim().min(1).max(64).optional(),
    externalKey: z.string().trim().min(1).max(64).nullable().optional(),
    pullRequestUrl: z.string().trim().url().nullable().optional(),
    pullRequestNumber: z.number().int().positive().nullable().optional(),
    pullRequestStatus: z.string().trim().max(40).nullable().optional(),
    externalTracker: z.enum(ISSUE_TRACKERS).nullable().optional(),
    externalUrl: z.string().trim().max(500).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const createRoomSchema = z.object({
  projectId: z.string().trim().min(1),
  kind: z.enum(["channel"] as const),
  title: z.string().trim().min(1).max(200),
  workingDir: z.string().trim().max(1000).nullable().optional(),
});

export const createDmSchema = z.object({
  peerKind: z.enum(["user", "agent"] as const),
  peerId: z.string().trim().min(1).max(80),
});

export const updateRoomSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    workingDir: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const promoteRoomSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  status: z.string().trim().min(1).max(64).optional(),
});

export const createMessageSchema = z
  .object({
    body: z.string().max(8000).optional().default(""),
    parentMessageId: z.string().trim().min(1).nullable().optional(),
    attachmentIds: z.array(z.string().trim().min(1)).max(12).optional(),
  })
  .refine((value) => value.body.trim().length > 0 || (value.attachmentIds?.length ?? 0) > 0, {
    message: "Message body or an attachment is required.",
  });

export const toggleReactionSchema = z.object({
  emoji: z.string().trim().min(1).max(16),
});

export const roomKindSchema = z.enum(ROOM_KINDS);

const handleSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^@?[A-Za-z][A-Za-z0-9_-]{0,63}$/, "Handle must start with a letter.");

export const createAgentSchema = z.object({
  name: z.string().trim().min(1).max(120),
  handle: handleSchema,
  provider: z.enum(AGENT_PROVIDERS),
  model: z.string().trim().max(120).nullable().optional(),
  instructions: z.string().max(20_000).optional(),
});

export const updateAgentSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    handle: handleSchema.optional(),
    provider: z.enum(AGENT_PROVIDERS).optional(),
    model: z.string().trim().max(120).nullable().optional(),
    instructions: z.string().max(20_000).optional(),
    avatarUrl: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const setAgentAvatarSchema = z.object({
  avatarUrl: z.string().trim().min(1).max(2000),
});

export const upsertEnvVarSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Environment variable names must be identifiers."),
  value: z.string().min(1).max(8000),
});

export const upsertProviderSchema = z.object({
  kind: z.enum(PROVIDER_KINDS),
  label: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  secret: z.string().max(8000).nullable().optional(),
  baseUrl: z.string().trim().max(500).nullable().optional(),
  model: z.string().trim().max(120).nullable().optional(),
});

export const updateSettingsSchema = z
  .object({
    controlPlaneUrl: z.string().trim().min(1).max(500).optional(),
    embeddingProvider: z.enum(["hash", "openai", "ollama"]).optional(),
    embeddingModel: z.string().trim().max(120).nullable().optional(),
    ollamaBaseUrl: z.string().trim().max(500).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const createMemorySchema = z.object({
  text: z.string().trim().min(1).max(8000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  metadata: z.record(z.unknown()).optional(),
  scope: z.enum(MEMORY_SCOPES).optional(),
  tier: z.enum(MEMORY_TIERS).optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  sourceRoomId: z.string().trim().min(1).nullable().optional(),
  sourceCardId: z.string().trim().min(1).nullable().optional(),
});

export const updateMemorySchema = z
  .object({
    text: z.string().trim().min(1).max(8000).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    metadata: z.record(z.unknown()).optional(),
    tier: z.enum(MEMORY_TIERS).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const searchMemorySchema = z.object({
  query: z.string().trim().min(1).max(2000),
  limit: z.number().int().positive().max(50).optional(),
  projectId: z.string().trim().min(1).optional(),
  tier: z.enum(MEMORY_TIERS).optional(),
});

export const upsertProjectAgentRoleSchema = z.object({
  role: z.string().trim().min(1).max(80),
  responsibilities: z.string().trim().max(2000).optional(),
});

export const createReviewCommentSchema = z.object({
  filePath: z.string().trim().min(1).max(500),
  line: z.number().int().positive(),
  side: z.enum(["old", "new"]).optional(),
  body: z.string().trim().min(1).max(4000),
});

export const registerSchema = z.object({
  email: z.string().trim().email().max(200),
  password: z.string().min(8).max(200),
  displayName: z.string().trim().min(1).max(80),
  handle: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
    .optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(200),
});

export const updateProfileSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    handle: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, "Handle must start with a letter.")
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const updateOrganizationMemberSchema = z.object({
  role: z.enum(["admin", "member"]),
});

export const createTokenSchema = z.object({
  label: z.string().trim().max(80).optional(),
});

export const upsertGitIntegrationSchema = z.object({
  provider: z.enum(GIT_PROVIDERS),
  baseUrl: z.string().trim().max(500).nullable().optional(),
  owner: z.string().trim().min(1).max(200),
  repo: z.string().trim().min(1).max(200),
  defaultBaseBranch: z.string().trim().min(1).max(200).optional(),
  username: z.string().trim().max(200).nullable().optional(),
  token: z.string().max(8000).nullable().optional(),
});

export const upsertJiraConfigSchema = z.object({
  enabled: z.boolean().optional(),
  baseUrl: z.string().trim().max(500).optional(),
  authMode: z.enum(["basic", "bearer"]).optional(),
  email: z.string().trim().max(200).nullable().optional(),
  token: z.string().max(8000).nullable().optional(),
  projectKey: z.string().trim().max(40).optional(),
  jqlFilter: z.string().trim().max(1000).nullable().optional(),
  syncDirection: z.enum(["pull", "push", "bidirectional"]).optional(),
  statusMapping: z.record(z.string()).optional(),
  syncIntervalSeconds: z.number().int().min(0).max(86_400).optional(),
});

export const approvalDecisionSchema = z.object({
  detail: z.string().trim().max(2000).optional(),
  manual: z.boolean().optional(),
});

export const jiraPushCommentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

export const joinOrganizationSchema = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().min(1).max(80),
});

export const activateOrganizationSchema = z.object({
  organizationId: z.string().trim().min(1),
});

export const workflowColumnSchema = z.object({
  id: z.string().trim().min(1).optional(),
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/, "Column keys must be lowercase identifiers."),
  label: z.string().trim().min(1).max(80),
  color: z.string().trim().max(40).nullable().optional(),
});

export const updateWorkflowSchema = z.object({
  columns: z.array(workflowColumnSchema).min(1).max(20),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type CreateProjectGroupInput = z.infer<typeof createProjectGroupSchema>;
export type UpdateProjectGroupInput = z.infer<typeof updateProjectGroupSchema>;
export type AttachRepoInput = z.infer<typeof attachRepoSchema>;
export type CreateCardInput = z.infer<typeof createCardSchema>;
export type UpdateCardInput = z.infer<typeof updateCardSchema>;
export type CreateRoomInput = z.infer<typeof createRoomSchema>;
export type CreateDmInput = z.infer<typeof createDmSchema>;
export type UpdateRoomInput = z.infer<typeof updateRoomSchema>;
export type PromoteRoomInput = z.infer<typeof promoteRoomSchema>;
export type CreateMessageInput = z.infer<typeof createMessageSchema>;
export type ToggleReactionInput = z.infer<typeof toggleReactionSchema>;
export type CreateAgentInput = z.infer<typeof createAgentSchema>;
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;
export type UpsertEnvVarInput = z.infer<typeof upsertEnvVarSchema>;
export type UpsertProviderInput = z.infer<typeof upsertProviderSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
export type CreateMemoryInput = z.infer<typeof createMemorySchema>;
export type UpdateMemoryInput = z.infer<typeof updateMemorySchema>;
export type SearchMemoryInput = z.infer<typeof searchMemorySchema>;
export type SetAgentAvatarInput = z.infer<typeof setAgentAvatarSchema>;
export type UpsertProjectAgentRoleInput = z.infer<typeof upsertProjectAgentRoleSchema>;
export type CreateReviewCommentInput = z.infer<typeof createReviewCommentSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type UpdateOrganizationMemberInput = z.infer<typeof updateOrganizationMemberSchema>;
export type CreateTokenInput = z.infer<typeof createTokenSchema>;
export type UpsertGitIntegrationInput = z.infer<typeof upsertGitIntegrationSchema>;
export type UpsertJiraConfigInput = z.infer<typeof upsertJiraConfigSchema>;
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionSchema>;
export type JiraPushCommentInput = z.infer<typeof jiraPushCommentSchema>;
export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>;
export type JoinOrganizationInput = z.infer<typeof joinOrganizationSchema>;
export type ActivateOrganizationInput = z.infer<typeof activateOrganizationSchema>;
export type WorkflowColumnInput = z.infer<typeof workflowColumnSchema>;
export type UpdateWorkflowInput = z.infer<typeof updateWorkflowSchema>;
