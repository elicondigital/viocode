import { z } from "zod";
import { CARD_STATUSES, GIT_PROVIDERS, ISSUE_TRACKERS, ROOM_KINDS } from "./models.js";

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

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type CreateCardInput = z.infer<typeof createCardSchema>;
export type UpdateCardInput = z.infer<typeof updateCardSchema>;
export type CreateRoomInput = z.infer<typeof createRoomSchema>;
export type PromoteRoomInput = z.infer<typeof promoteRoomSchema>;
export type CreateMessageInput = z.infer<typeof createMessageSchema>;
