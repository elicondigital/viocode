import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type ViocodeApp } from "../src/app.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];

async function app(): Promise<ViocodeApp> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-pr2-"));
  tempDirs.push(dataDir);
  const created = createApp({ repoRoot, syncAgents: true, streamDelayMs: 0, webRoot: null, dataDir });
  apps.push(created);
  return created;
}

afterEach(async () => {
  for (const created of apps) created.close();
  apps.length = 0;
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function seedRoom(api: ViocodeApp["app"]) {
  const project = await json<{ id: string }>(
    await api.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Chat Board" }),
    }),
  );
  const room = await json<{ id: string }>(
    await api.request("/api/rooms", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Launch" }),
    }),
  );
  return { project, room };
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe("roadmap PR 2", () => {
  it("creates threaded replies, lists roots with reply counts, and lists thread replies", async () => {
    const { app: api } = await app();
    const { room } = await seedRoom(api);
    const parent = await json<{ id: string; replyCount: number }>(
      await api.request(`/api/rooms/${room.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "Root message" }),
      }),
    );
    const reply = await json<{ id: string; parentMessageId: string | null }>(
      await api.request(`/api/rooms/${room.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "First reply", parentMessageId: parent.id }),
      }),
    );
    expect(reply.parentMessageId).toBe(parent.id);

    await api.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Second reply", parentMessageId: parent.id }),
    });

    const roots = await json<Array<{ id: string; body: string; replyCount: number }>>(
      await api.request(`/api/rooms/${room.id}/messages`),
    );
    expect(roots.map((item) => item.body)).toEqual(["Root message"]);
    expect(roots[0]?.replyCount).toBe(2);

    const thread = await json<{ parent: { id: string }; replies: Array<{ body: string }> }>(
      await api.request(`/api/messages/${parent.id}/thread`),
    );
    expect(thread.parent.id).toBe(parent.id);
    expect(thread.replies.map((item) => item.body)).toEqual(["First reply", "Second reply"]);
  });

  it("toggles emoji reactions on a message", async () => {
    const { app: api } = await app();
    const { room } = await seedRoom(api);
    const message = await json<{ id: string }>(
      await api.request(`/api/rooms/${room.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "React to this" }),
      }),
    );

    const added = await json<{ reactions: Array<{ emoji: string; count: number; reacted: boolean }> }>(
      await api.request(`/api/messages/${message.id}/reactions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ emoji: "🚀" }),
      }),
    );
    expect(added.reactions).toEqual([{ emoji: "🚀", count: 1, reacted: true }]);

    const listed = await json<Array<{ reactions: Array<{ emoji: string; count: number; reacted: boolean }> }>>(
      await api.request(`/api/rooms/${room.id}/messages`),
    );
    expect(listed[0]?.reactions).toEqual([{ emoji: "🚀", count: 1, reacted: true }]);

    const removed = await json<{ reactions: Array<{ emoji: string; count: number }> }>(
      await api.request(`/api/messages/${message.id}/reactions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ emoji: "🚀" }),
      }),
    );
    expect(removed.reactions).toEqual([]);
  });

  it("saves, lists, and unsaves messages for the current user and organization", async () => {
    const { app: api } = await app();
    const { room } = await seedRoom(api);
    const message = await json<{ id: string }>(
      await api.request(`/api/rooms/${room.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "Keep this" }),
      }),
    );

    const saved = await json<{ messageId: string; roomName: string; body: string }>(
      await api.request(`/api/messages/${message.id}/save`, { method: "POST" }),
    );
    expect(saved.messageId).toBe(message.id);
    expect(saved.roomName).toBe("Launch");
    expect(saved.body).toBe("Keep this");

    const listed = await json<Array<{ messageId: string }>>(await api.request("/api/saved-messages"));
    expect(listed.map((item) => item.messageId)).toContain(message.id);

    const roots = await json<Array<{ saved: boolean }>>(await api.request(`/api/rooms/${room.id}/messages`));
    expect(roots[0]?.saved).toBe(true);

    const removed = await api.request(`/api/messages/${message.id}/save`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    const after = await json<Array<{ messageId: string }>>(await api.request("/api/saved-messages"));
    expect(after.map((item) => item.messageId)).not.toContain(message.id);
  });

  it("uploads an image and a video, attaches them to a message, and serves range requests", async () => {
    const { app: api } = await app();
    const { room } = await seedRoom(api);

    const imageForm = new FormData();
    imageForm.set("roomId", room.id);
    imageForm.set("file", new File([PNG], "shot.png", { type: "image/png" }));
    const imageUpload = await api.request("/api/uploads", { method: "POST", body: imageForm });
    expect(imageUpload.status).toBe(201);
    const image = await json<{ id: string; mimeType: string; url: string }>(imageUpload);
    expect(image.mimeType).toBe("image/png");

    const videoBytes = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from("ftypisom"),
      Buffer.from("fake-mp4-bytes-for-range-test"),
    ]);
    const videoForm = new FormData();
    videoForm.set("roomId", room.id);
    videoForm.set("file", new File([videoBytes], "clip.mp4", { type: "video/mp4" }));
    const videoUpload = await api.request("/api/uploads", { method: "POST", body: videoForm });
    expect(videoUpload.status).toBe(201);
    const video = await json<{ id: string; mimeType: string }>(videoUpload);
    expect(video.mimeType).toBe("video/mp4");

    const posted = await json<{ attachments: Array<{ id: string; filename: string }> }>(
      await api.request(`/api/rooms/${room.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "See attached", attachmentIds: [image.id, video.id] }),
      }),
    );
    expect(posted.attachments.map((item) => item.filename).sort()).toEqual(["clip.mp4", "shot.png"]);

    const fetched = await api.request(`/api/uploads/${image.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await fetched.arrayBuffer()).equals(PNG)).toBe(true);

    const ranged = await api.request(`/api/uploads/${video.id}`, { headers: { range: "bytes=4-7" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe(`bytes 4-7/${videoBytes.byteLength}`);
    expect(Buffer.from(await ranged.arrayBuffer()).toString()).toBe("ftyp");

    const rejected = new FormData();
    rejected.set("roomId", room.id);
    rejected.set("file", new File([Buffer.from("nope")], "notes.txt", { type: "text/plain" }));
    const denied = await api.request("/api/uploads", { method: "POST", body: rejected });
    expect(denied.status).toBe(400);
  });
});
