import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { createId } from "@viocode/core";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const ALLOWED: Record<string, { mime: string; kind: "image" | "video" }> = {
  ".png": { mime: "image/png", kind: "image" },
  ".jpg": { mime: "image/jpeg", kind: "image" },
  ".jpeg": { mime: "image/jpeg", kind: "image" },
  ".webp": { mime: "image/webp", kind: "image" },
  ".gif": { mime: "image/gif", kind: "image" },
  ".mp4": { mime: "video/mp4", kind: "video" },
  ".webm": { mime: "video/webm", kind: "video" },
  ".mov": { mime: "video/quicktime", kind: "video" },
};

const MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
};

export interface StoredUpload {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
}

export function uploadsDir(dataDir: string): string {
  return path.join(dataDir, "uploads");
}

export function ensureUploadsDir(dataDir: string): string {
  const dir = uploadsDir(dataDir);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^\w.\- ()[\]]+/g, "_").trim();
  return base.slice(0, 180) || "upload";
}

export function resolveUploadType(filename: string, mimeType: string): { mimeType: string; extension: string } {
  const extension = path.extname(filename).toLowerCase();
  const byExt = ALLOWED[extension];
  const normalizedMime = mimeType.trim().toLowerCase();
  if (byExt && (!normalizedMime || normalizedMime === "application/octet-stream" || normalizedMime === byExt.mime)) {
    return { mimeType: byExt.mime, extension };
  }
  const extFromMime = MIME_TO_EXT[normalizedMime];
  if (extFromMime && ALLOWED[extFromMime] && (!extension || extension === extFromMime || (extension === ".jpeg" && extFromMime === ".jpg"))) {
    return { mimeType: ALLOWED[extFromMime]!.mime, extension: extension || extFromMime };
  }
  throw new Error("Only png, jpg, jpeg, webp, gif, mp4, webm, and mov files are allowed.");
}

export function sniffUploadMime(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6) {
    const gif = bytes.subarray(0, 6).toString("ascii");
    if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "video/webm";
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = bytes.subarray(8, 12).toString("ascii");
    if (brand.startsWith("qt")) return "video/quicktime";
    return "video/mp4";
  }
  return null;
}

export function assertUploadMagic(bytes: Buffer, mimeType: string): void {
  const sniffed = sniffUploadMime(bytes);
  if (!sniffed) throw new Error("The file contents do not match an allowed image or video type.");
  if (sniffed !== mimeType && !(mimeType === "video/mp4" && sniffed === "video/quicktime") && !(mimeType === "video/quicktime" && sniffed === "video/mp4")) {
    throw new Error("The file contents do not match the declared file type.");
  }
}

export async function storeUpload(options: {
  dataDir: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
}): Promise<StoredUpload> {
  if (options.bytes.byteLength === 0) throw new Error("The uploaded file is empty.");
  if (options.bytes.byteLength > MAX_UPLOAD_BYTES) throw new Error("Files must be 50MB or smaller.");
  const filename = sanitizeFilename(options.filename);
  const resolved = resolveUploadType(filename, options.mimeType);
  assertUploadMagic(options.bytes, resolved.mimeType);
  const id = createId("att");
  const dir = ensureUploadsDir(options.dataDir);
  const storagePath = path.join(dir, id);
  await writeFile(storagePath, options.bytes);
  return {
    id,
    filename,
    mimeType: resolved.mimeType,
    sizeBytes: options.bytes.byteLength,
    storagePath,
  };
}

export function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (!startRaw && !endRaw) return null;
  if (!startRaw) {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    const start = Math.max(size - suffix, 0);
    return { start, end: size - 1 };
  }
  const start = Number(startRaw);
  const end = endRaw ? Number(endRaw) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}

export function fileResponse(options: {
  storagePath: string;
  mimeType: string;
  filename: string;
  rangeHeader?: string;
}): Response {
  if (!existsSync(options.storagePath)) {
    return new Response(JSON.stringify({ error: { code: "not_found", message: "Attachment not found." } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }
  const size = statSync(options.storagePath).size;
  const range = parseByteRange(options.rangeHeader, size);
  const headers = new Headers({
    "content-type": options.mimeType,
    "accept-ranges": "bytes",
    "content-disposition": `inline; filename="${options.filename.replace(/"/g, "")}"`,
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  });
  if (options.rangeHeader && !range) {
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range) {
    headers.set("content-range", `bytes ${range.start}-${range.end}/${size}`);
    headers.set("content-length", String(range.end - range.start + 1));
    const stream = createReadStream(options.storagePath, { start: range.start, end: range.end });
    return new Response(Readable.toWeb(stream) as ReadableStream, { status: 206, headers });
  }
  headers.set("content-length", String(size));
  const stream = createReadStream(options.storagePath);
  return new Response(Readable.toWeb(stream) as ReadableStream, { status: 200, headers });
}
