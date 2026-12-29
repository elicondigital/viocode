import { ensureLocalUser } from "./auth.js";
import type { Store } from "./store.js";

export async function seedIfEmpty(store: Store, repoRoot: string | null, hosted = false): Promise<void> {
  if (hosted) return;
  const local = await ensureLocalUser(store);
  const personal = await store.ensurePersonalOrganization(local);
  await store.backfillOrganization(personal.id);
  if ((await store.listProjects(personal.id)).length > 0) {
    for (const project of await store.listProjects(personal.id)) {
      await store.addProjectMember(project.id, local.id, "owner");
    }
    return;
  }
  const project = await store.createProject(
    {
      name: "Viocode",
      slug: "viocode",
      description: "Local workspace for the Viocode factory.",
      repoRoot,
      issueTracker: "native",
    },
    personal.id,
  );
  await store.addProjectMember(project.id, local.id, "owner");

  await store.createAgent(
    {
      name: "Mock",
      handle: "mock",
      provider: "mock",
      instructions: "You are the built-in Viocode mock agent. Keep replies short and never touch secrets.",
    },
    personal.id,
  );
  await store.createAgent(
    {
      name: "Claude",
      handle: "claude",
      provider: "cli-claude",
      instructions: "You are a careful coding agent. Follow guardrails.yaml and keep diffs small.",
    },
    personal.id,
  );
  await store.createAgent(
    {
      name: "Codex",
      handle: "codex",
      provider: "cli-codex",
      instructions: "You are a coding agent running through the Codex CLI.",
    },
    personal.id,
  );
  await store.createAgent(
    {
      name: "OpenCode",
      handle: "opencode",
      provider: "cli-opencode",
      instructions: "You are a coding agent running through the OpenCode CLI.",
    },
    personal.id,
  );

  const factory = await store.createCard({
    projectId: project.id,
    title: "Guardrail path and budget evaluator",
    body: "Deny secrets, budget the run, and hold push until a person approves.",
    spec: "Deny secret paths, budget each run, and hold push until a person approves.",
    plan: "1. Evaluate guardrails.yaml\n2. Record events\n3. Wait for approval before push",
    status: "review",
  });
  await store.addMessage({
    roomId: factory.roomId,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: "Card room is open. Mention @mock to stream a local agent and record guardrail events.",
  });

  await store.createCard({
    projectId: project.id,
    title: "Room primitive for cards, channels, and DMs",
    body: "One timeline model. Promote a standalone room into a card without losing messages.",
    status: "in_progress",
  });
  await store.createCard({
    projectId: project.id,
    title: "GitHub and Bitbucket diff providers",
    body: "Review-first diffs through one GitProvider, including Bitbucket Server.",
    status: "backlog",
  });
  await store.createCard({
    projectId: project.id,
    title: "Optional Jira sync boundary",
    body: "The board stays native. Jira is an adapter, not a requirement.",
    status: "done",
  });

  const channel = await store.createRoom({
    projectId: project.id,
    kind: "channel",
    title: "Engineering",
  });
  await store.addMessage({
    roomId: channel.id,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: "Standalone channel. Turn it into a card when the thread should land on the board.",
  });

  const mock = await store.getAgentByHandle("mock", personal.id);
  if (mock) {
    const dm = await store.openDirectMessage(personal.id, local.id, { peerKind: "agent", peerId: mock.id });
    await store.addMessage({
      roomId: dm.id,
      authorType: "system",
      authorId: "viocode",
      authorName: "Viocode",
      body: "Private direct message with Mock. Every message you send here goes to this agent.",
    });
  }
}
