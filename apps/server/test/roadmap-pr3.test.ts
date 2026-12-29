import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAdapter, AgentRunInput } from "@viocode/core";
import { createApp, type ViocodeApp } from "../src/app.js";
import { createRegistry } from "../src/agents/registry.js";
import { parseMemoryDirectives, stripMemoryDirectives } from "../src/memory-directives.js";
import { currentRequestText } from "../src/room-history.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];

async function app(registry?: ReturnType<typeof createRegistry>): Promise<ViocodeApp> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-pr3-"));
  tempDirs.push(dataDir);
  const created = createApp({
    repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot: null,
    dataDir,
    registry,
  });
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

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function recordingAdapter(output: string | ((input: AgentRunInput) => string), seen: AgentRunInput[]): AgentAdapter {
  return {
    id: "mock",
    label: "Mock",
    available: async () => true,
    async run(input) {
      seen.push(input);
      return { status: "succeeded", output: typeof output === "function" ? output(input) : output };
    },
  };
}

describe("roadmap PR 3", () => {
  it("uploads an agent avatar and returns avatarUrl", async () => {
    const created = await app();
    const agent = await json<{ id: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
      }),
    );
    const form = new FormData();
    form.set("file", new File([PNG], "cody.png", { type: "image/png" }));
    const uploaded = await json<{ avatarUrl: string | null }>(
      await created.app.request(`/api/agent-profiles/${agent.id}/avatar`, { method: "POST", body: form }),
    );
    expect(uploaded.avatarUrl).toContain(`/api/agent-profiles/${agent.id}/avatar`);

    const fetched = await created.app.request(`/api/agent-profiles/${agent.id}/avatar`);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/png");

    const byUrl = await json<{ avatarUrl: string | null }>(
      await created.app.request(`/api/agent-profiles/${agent.id}/avatar`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ avatarUrl: "https://cdn.example/cody.png" }),
      }),
    );
    expect(byUrl.avatarUrl).toBe("https://cdn.example/cody.png");

    const cleared = await json<{ avatarUrl: string | null }>(
      await created.app.request(`/api/agent-profiles/${agent.id}/avatar`, { method: "DELETE" }),
    );
    expect(cleared.avatarUrl).toBeNull();
  });

  it("stores consciousness, lookup, and collective memories and injects all three into the agent prompt", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter("Ready.", seen));
    const created = await app(registry);

    const agent = await json<{ id: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock", instructions: "Stay concise." }),
      }),
    );
    await created.app.request(`/api/agent-profiles/${agent.id}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Cody always writes TypeScript.", tier: "consciousness" }),
    });
    await created.app.request(`/api/agent-profiles/${agent.id}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "The billing lock lives in Postgres.", tier: "memory" }),
    });
    await created.app.request("/api/collective-consciousness", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Staging nginx listens on port 8080." }),
    });

    const listedCore = await json<Array<{ text: string; tier: string }>>(
      await created.app.request(`/api/agent-profiles/${agent.id}/memories?tier=consciousness`),
    );
    expect(listedCore.map((item) => item.text)).toContain("Cody always writes TypeScript.");
    const searched = await json<Array<{ text: string }>>(
      await created.app.request(`/api/agent-profiles/${agent.id}/memories/search`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "billing lock postgres", tier: "memory" }),
      }),
    );
    expect(searched[0]?.text).toContain("billing lock");
    const collective = await json<Array<{ text: string; contributorName: string | null }>>(
      await created.app.request("/api/collective-consciousness?q=staging%20nginx"),
    );
    expect(collective[0]?.text).toContain("Staging nginx");
    expect(collective[0]?.contributorName).toBeTruthy();

    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Memory Board" }),
      }),
    );
    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Memory" }),
      }),
    );
    await created.app.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@cody check the billing lock and staging nginx" }),
    });
    const prompt = seen[0]?.instructions ?? "";
    expect(prompt).toContain("Cody always writes TypeScript.");
    expect(prompt).toContain("The billing lock lives in Postgres.");
    expect(prompt).toContain("Staging nginx listens on port 8080.");
    expect(prompt).toContain("[[MEMORY:CONSCIOUSNESS]]");
  });

  it("parses memory directives, stores each layer, and strips raw tags from the chat message", async () => {
    const parsed = parseMemoryDirectives(
      "Done.\n[[MEMORY:CONSCIOUSNESS]] Prefers small diffs.\n[[MEMORY:STORE]] Uses advisory locks.\n[[MEMORY:COLLECTIVE]] Deploy freeze on Fridays.",
    );
    expect(parsed).toHaveLength(3);
    expect(stripMemoryDirectives("Hello\n[[MEMORY:STORE]] Uses advisory locks.", parsed.slice(1, 2))).toContain("Saved to Memories");
    expect(stripMemoryDirectives("Hello\n[[MEMORY:STORE]] Uses advisory locks.", parsed.slice(1, 2))).not.toContain("[[MEMORY:");

    const registry = createRegistry();
    registry.set(
      "mock",
      recordingAdapter(
        "Shipped.\n[[MEMORY:CONSCIOUSNESS]] Cody owns the API.\n[[MEMORY:STORE]] Cache TTL is 30s.\n[[MEMORY:COLLECTIVE]] Production region is eu-central-1.",
        [],
      ),
    );
    const created = await app(registry);
    const agent = await json<{ id: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
      }),
    );
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Directive Board" }),
      }),
    );
    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Directives" }),
      }),
    );
    await created.app.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@cody remember the deploy facts" }),
    });
    const messages = await json<Array<{ authorType: string; body: string }>>(
      await created.app.request(`/api/rooms/${room.id}/messages`),
    );
    const reply = messages.find((message) => message.authorType === "agent");
    expect(reply?.body).toContain("Shipped.");
    expect(reply?.body).toContain("Saved to Consciousness");
    expect(reply?.body).toContain("Saved to Memories");
    expect(reply?.body).toContain("Saved to Collective Consciousness");
    expect(reply?.body).not.toContain("[[MEMORY:");

    const core = await json<Array<{ text: string }>>(
      await created.app.request(`/api/agent-profiles/${agent.id}/memories?tier=consciousness`),
    );
    expect(core.some((item) => item.text === "Cody owns the API.")).toBe(true);
    const lookup = await json<Array<{ text: string }>>(
      await created.app.request(`/api/agent-profiles/${agent.id}/memories?tier=memory`),
    );
    expect(lookup.some((item) => item.text === "Cache TTL is 30s.")).toBe(true);
    const shared = await json<Array<{ text: string; contributorName: string | null }>>(
      await created.app.request("/api/collective-consciousness"),
    );
    expect(shared.some((item) => item.text === "Production region is eu-central-1.")).toBe(true);
    expect(shared.find((item) => item.text === "Production region is eu-central-1.")?.contributorName).toBe("Cody");
  });

  it("assigns project roles, injects the roster, and delegates @mentions with a hop cap", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set(
      "mock",
      recordingAdapter((input) => {
        const current = currentRequestText(input.prompt);
        if (current.includes("@cody") && !current.includes("HANDOFF")) {
          return "HANDOFF @devops please check nginx.";
        }
        if (current.includes("HANDOFF") && !current.includes("SECOND")) {
          return "SECOND @reviewer please look.";
        }
        if (current.includes("SECOND") && !current.includes("THIRD")) {
          return "THIRD @sysadmin please confirm.";
        }
        if (current.includes("THIRD") && !current.includes("FOURTH")) {
          return "FOURTH @coder please wrap up.";
        }
        if (current.includes("FOURTH")) return "FIFTH should not run.";
        return `ACK ${current}`;
      }, seen),
    );
    const created = await app(registry);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Roles Board" }),
      }),
    );
    const handles = [
      { name: "Cody", handle: "cody", role: "Coder" },
      { name: "Devops", handle: "devops", role: "DevOps" },
      { name: "Reviewer", handle: "reviewer", role: "Reviewer" },
      { name: "Sysadmin", handle: "sysadmin", role: "Sysadmin" },
      { name: "Closer", handle: "coder", role: "Architect" },
    ];
    const agents: Array<{ id: string; handle: string }> = [];
    for (const item of handles) {
      const agent = await json<{ id: string; handle: string }>(
        await created.app.request("/api/agent-profiles", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: item.name, handle: item.handle, provider: "mock" }),
        }),
      );
      agents.push(agent);
      const saved = await json<{ role: string }>(
        await created.app.request(`/api/projects/${project.id}/agent-roles/${agent.id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ role: item.role, responsibilities: `${item.role} duties` }),
        }),
      );
      expect(saved.role).toBe(item.role);
    }
    const roster = await json<Array<{ agentHandle: string; role: string }>>(
      await created.app.request(`/api/projects/${project.id}/agent-roles`),
    );
    expect(roster).toHaveLength(5);

    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Handoff" }),
      }),
    );
    const parent = await json<{ id: string }>(
      await created.app.request(`/api/rooms/${room.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "Need a staging check" }),
      }),
    );
    await created.app.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@cody start the handoff", parentMessageId: parent.id }),
    });

    expect(seen[0]?.instructions).toContain("Project roster:");
    expect(seen[0]?.instructions).toContain("@devops");
    expect(seen[0]?.instructions).toContain("DevOps");

    const thread = await json<{ replies: Array<{ authorName: string; body: string; parentMessageId: string | null }> }>(
      await created.app.request(`/api/messages/${parent.id}/thread`),
    );
    const authors = thread.replies.filter((item) => item.authorName !== "You").map((item) => item.authorName);
    expect(authors).toContain("Cody");
    expect(authors).toContain("Devops");
    expect(authors).toContain("Reviewer");
    expect(authors).toContain("Sysadmin");
    expect(authors).not.toContain("Closer");
    expect(thread.replies.every((item) => item.parentMessageId === parent.id || item.authorName === "You")).toBe(true);

    await created.app.request(`/api/projects/${project.id}/agent-roles/${agents[0]!.id}`, { method: "DELETE" });
    const afterDelete = await json<Array<{ agentHandle: string }>>(
      await created.app.request(`/api/projects/${project.id}/agent-roles`),
    );
    expect(afterDelete.map((item) => item.agentHandle)).not.toContain("cody");
  });
});
