import type { Store } from "./store.js";

export function seedIfEmpty(store: Store, repoRoot: string | null): void {
  if (store.listProjects().length > 0) return;
  const project = store.createProject({
    name: "Viocode",
    slug: "viocode",
    description: "Local workspace for the Viocode scaffold.",
    repoRoot,
    issueTracker: "native",
  });

  const factory = store.createCard({
    projectId: project.id,
    title: "Guardrail path and budget evaluator",
    body: "Deny secrets, budget the run, and hold push until a person approves.",
    status: "review",
  });
  store.addMessage({
    roomId: factory.roomId,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: "Card room is open. Mention @mock to stream a local agent and record guardrail events.",
  });

  store.createCard({
    projectId: project.id,
    title: "Room primitive for cards, channels, and DMs",
    body: "One timeline model. Promote a standalone room into a card without losing messages.",
    status: "in_progress",
  });
  store.createCard({
    projectId: project.id,
    title: "GitHub and Bitbucket diff providers",
    body: "Review-first diffs through one GitProvider, including Bitbucket Server.",
    status: "backlog",
  });
  store.createCard({
    projectId: project.id,
    title: "Optional Jira sync boundary",
    body: "The board stays native. Jira is an adapter, not a requirement.",
    status: "done",
  });

  const channel = store.createRoom({
    projectId: project.id,
    kind: "channel",
    title: "Engineering",
  });
  store.addMessage({
    roomId: channel.id,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: "Standalone channel. Turn it into a card when the thread should land on the board.",
  });

  const dm = store.createRoom({
    projectId: project.id,
    kind: "dm",
    title: "Mock",
  });
  store.addMessage({
    roomId: dm.id,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: "Direct room. Mention @mock, @claude, @codex, or @opencode.",
  });
}
