import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { assertUploadMagic, fileResponse, resolveUploadType, sanitizeFilename } from "./uploads.js";

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export function avatarsDir(dataDir: string): string {
  return path.join(dataDir, "uploads", "avatars");
}

export function avatarFilePath(dataDir: string, agentId: string): string {
  return path.join(avatarsDir(dataDir), agentId);
}

export function avatarMetaPath(dataDir: string, agentId: string): string {
  return path.join(avatarsDir(dataDir), `${agentId}.json`);
}

export function publicAvatarPath(agentId: string, version?: string | number): string {
  const stamp = version ? `?v=${encodeURIComponent(String(version))}` : "";
  return `/api/agent-profiles/${agentId}/avatar${stamp}`;
}

export function isExternalAvatarUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

export function isAllowedAvatarUrl(value: string, hosted = false): boolean {
  const trimmed = value.trim();
  if (isExternalAvatarUrl(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.username || parsed.password) return false;
      if (hosted && parsed.protocol !== "https:") return false;
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }
  return trimmed.startsWith("/api/agent-profiles/") || trimmed.startsWith("/api/uploads/");
}

export async function storeAvatarFile(options: {
  dataDir: string;
  agentId: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
}): Promise<{ mimeType: string; filename: string }> {
  if (options.bytes.byteLength === 0) throw new Error("The uploaded file is empty.");
  if (options.bytes.byteLength > MAX_AVATAR_BYTES) throw new Error("Profile pictures must be 5MB or smaller.");
  const filename = sanitizeFilename(options.filename);
  const resolved = resolveUploadType(filename, options.mimeType);
  if (!resolved.mimeType.startsWith("image/")) throw new Error("Profile pictures must be png, jpg, jpeg, webp, or gif.");
  assertUploadMagic(options.bytes, resolved.mimeType);
  mkdirSync(avatarsDir(options.dataDir), { recursive: true });
  await writeFile(avatarFilePath(options.dataDir, options.agentId), options.bytes);
  await writeFile(
    avatarMetaPath(options.dataDir, options.agentId),
    JSON.stringify({ mimeType: resolved.mimeType, filename }),
  );
  return { mimeType: resolved.mimeType, filename };
}

export function readAvatarMeta(dataDir: string, agentId: string): { mimeType: string; filename: string } | null {
  const metaPath = avatarMetaPath(dataDir, agentId);
  if (!existsSync(metaPath) || !existsSync(avatarFilePath(dataDir, agentId))) return null;
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as { mimeType?: string; filename?: string };
    return {
      mimeType: parsed.mimeType || "image/png",
      filename: parsed.filename || "avatar",
    };
  } catch {
    return { mimeType: "image/png", filename: "avatar" };
  }
}

export function avatarFileResponse(options: {
  dataDir: string;
  agentId: string;
  rangeHeader?: string;
}): Response {
  const meta = readAvatarMeta(options.dataDir, options.agentId);
  if (!meta) {
    return new Response(JSON.stringify({ error: { code: "not_found", message: "Avatar not found." } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }
  return fileResponse({
    storagePath: avatarFilePath(options.dataDir, options.agentId),
    mimeType: meta.mimeType,
    filename: meta.filename,
    rangeHeader: options.rangeHeader,
  });
}
