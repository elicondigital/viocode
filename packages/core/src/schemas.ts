import { z } from "zod";
import { AGENT_PROVIDERS } from "./agent.js";
import { CARD_STATUSES, GIT_PROVIDERS, ISSUE_TRACKERS, MEMORY_SCOPES, PROVIDER_KINDS, ROOM_KINDS } from "./models.js";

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
});

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    repoRoot: z.string().trim().min(1).max(1000).nullable().optional(),
    gitProvider: z.enum(GIT_PROVIDERS).nullable().optional(),
    gitRemote: z.string().trim().max(500).nullable().optional(),
    issueTracker: z.enum(ISSUE_TRACKERS).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const attachRepoSchema = z.object({
  repoPath: z.string().trim().min(1).max(1000),
});

export const createCardSchema = z.object({
  projectId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(20_000).optional(),
  status: z.enum(CARD_STATUSES).optional(),
});

export const updateCardSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    body: z.string().max(20_000).optional(),
    status: z.enum(CARD_STATUSES).optional(),
    externalKey: z.string().trim().min(1).max(64).nullable().optional(),
    pullRequestUrl: z.string().trim().url().nullable().optional(),
    pullRequestNumber: z.number().int().positive().nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

export const createRoomSchema = z.object({
  projectId: z.string().trim().min(1),
  kind: z.enum(["channel", "dm"] as const),
  title: z.string().trim().min(1).max(200),
});

export const promoteRoomSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  status: z.enum(CARD_STATUSES).optional(),
});

export const createMessageSchema = z.object({
  body: z.string().trim().min(1).max(8000),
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
  })
  .refine((value) => Object.keys(value).length > 0, { message: "No changes" });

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
  projectId: z.string().trim().min(1).nullable().optional(),
  sourceRoomId: z.string().trim().min(1).nullable().optional(),
  sourceCardId: z.string().trim().min(1).nullable().optional(),
});

export const searchMemorySchema = z.object({
  query: z.string().trim().min(1).max(2000),
  limit: z.number().int().positive().max(50).optional(),
  projectId: z.string().trim().min(1).optional(),
});

export const createReviewCommentSchema = z.object({
  filePath: z.string().trim().min(1).max(500),
  line: z.number().int().positive(),
  side: z.enum(["old", "new"]).optional(),
  body: z.string().trim().min(1).max(4000),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type AttachRepoInput = z.infer<typeof attachRepoSchema>;
export type CreateCardInput = z.infer<typeof createCardSchema>;
export type UpdateCardInput = z.infer<typeof updateCardSchema>;
export type CreateRoomInput = z.infer<typeof createRoomSchema>;
export type PromoteRoomInput = z.infer<typeof promoteRoomSchema>;
export type CreateMessageInput = z.infer<typeof createMessageSchema>;
export type CreateAgentInput = z.infer<typeof createAgentSchema>;
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;
export type UpsertEnvVarInput = z.infer<typeof upsertEnvVarSchema>;
export type UpsertProviderInput = z.infer<typeof upsertProviderSchema>;
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
export type CreateMemoryInput = z.infer<typeof createMemorySchema>;
export type SearchMemoryInput = z.infer<typeof searchMemorySchema>;
export type CreateReviewCommentInput = z.infer<typeof createReviewCommentSchema>;
