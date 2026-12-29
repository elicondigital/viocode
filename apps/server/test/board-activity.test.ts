import { afterEach, describe, expect, it } from "vitest";
import path from "node:path";
import { createApp, type ViocodeApp } from "../src/app.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];

function app(): ViocodeApp {
  const created = createApp({ repoRoot, syncAgents: true, streamDelayMs: 0, webRoot: null, materializeWorktrees: false });
  apps.push(created);
  return created;
}

afterEach(() => {
  for (const created of apps) created.close();
  apps.length = 0;
});

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe("board activity and pagination", () => {
  it("orders card rooms by latest message, run, or card change", async () => {
    const created = app();
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Activity" }),
      }),
    );
    const older = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Older card" }),
      }),
    );
    const newer = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Newer card" }),
      }),
    );

    let rooms = await json<Array<{ id: string; title: string }>>(
      await created.app.request(`/api/rooms?projectId=${project.id}&kind=card`),
    );
    expect(rooms.map((room) => room.title)).toEqual(["Newer card", "Older card"]);

    await created.app.request(`/api/rooms/${older.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Checking in on the older card." }),
    });
    rooms = await json(await created.app.request(`/api/rooms?projectId=${project.id}&kind=card`));
    expect(rooms.map((room) => room.title)).toEqual(["Older card", "Newer card"]);

    await created.app.request(`/api/cards/${newer.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec: "Updated spec" }),
    });
    rooms = await json(await created.app.request(`/api/rooms?projectId=${project.id}&kind=card`));
    expect(rooms.map((room) => room.title)).toEqual(["Newer card", "Older card"]);

    const run = await created.store.createAgentRun({
      roomId: older.roomId,
      cardId: older.id,
      adapterId: "mock",
      prompt: "work",
    });
    await created.store.updateAgentRun(run.id, { status: "succeeded", output: "done" });
    rooms = await json(await created.app.request(`/api/rooms?projectId=${project.id}&kind=card`));
    expect(rooms.map((room) => room.title)).toEqual(["Older card", "Newer card"]);
  });

  it("pages each column, keeps true totals, and searches every card", async () => {
    const created = app();
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Pages" }),
      }),
    );
    for (let index = 0; index < 25; index += 1) {
      await created.store.createCard({
        projectId: project.id,
        title: index === 0 ? "Hidden needle" : `Backlog ${index}`,
        status: "backlog",
      });
    }
    await created.store.createCard({ projectId: project.id, title: "Doing work", status: "in_progress" });

    const full = await json<{ columns: Array<{ id: string; cards: Array<{ title: string }>; total: number }> }>(
      await created.app.request(`/api/projects/${project.id}/board`),
    );
    expect(full.columns.find((column) => column.id === "backlog")?.cards).toHaveLength(25);
    expect(full.columns.find((column) => column.id === "backlog")?.total).toBe(25);

    const page = await json<{
      columns: Array<{ id: string; cards: Array<{ id: string; title: string }>; total: number; hasMore: boolean }>;
    }>(await created.app.request(`/api/projects/${project.id}/board?limit=20`));
    const backlog = page.columns.find((column) => column.id === "backlog");
    expect(backlog?.cards).toHaveLength(20);
    expect(backlog?.total).toBe(25);
    expect(backlog?.hasMore).toBe(true);
    expect(page.columns.find((column) => column.id === "in_progress")?.cards).toHaveLength(1);

    const more = await json<{
      columns: Array<{ id: string; cards: Array<{ title: string }>; total: number; hasMore: boolean }>;
    }>(await created.app.request(`/api/projects/${project.id}/board?limit=20&offset=20&status=backlog`));
    expect(more.columns.find((column) => column.id === "backlog")?.cards).toHaveLength(5);
    expect(more.columns.find((column) => column.id === "backlog")?.hasMore).toBe(false);

    const filtered = await json<{
      columns: Array<{ id: string; cards: Array<{ title: string }>; total: number }>;
    }>(await created.app.request(`/api/projects/${project.id}/board?limit=20&q=needle`));
    expect(filtered.columns.find((column) => column.id === "backlog")?.total).toBe(1);
    expect(filtered.columns.find((column) => column.id === "backlog")?.cards.map((card) => card.title)).toEqual(["Hidden needle"]);
  });

  it("orders cards in a column by latest activity", async () => {
    const created = app();
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Order" }),
      }),
    );
    const first = await created.store.createCard({ projectId: project.id, title: "First", status: "backlog" });
    await created.store.createCard({ projectId: project.id, title: "Second", status: "backlog" });
    await created.store.addMessage({
      roomId: first.roomId,
      authorType: "human",
      authorId: "local",
      authorName: "Local",
      body: "bump first",
    });
    const board = await json<{ columns: Array<{ id: string; cards: Array<{ title: string }> }> }>(
      await created.app.request(`/api/projects/${project.id}/board?limit=20`),
    );
    expect(board.columns.find((column) => column.id === "backlog")?.cards.map((card) => card.title)).toEqual(["First", "Second"]);
  });
});
