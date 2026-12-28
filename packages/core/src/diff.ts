import { z } from "zod";

export interface ReviewLine {
  kind: "context" | "add" | "del";
  text: string;
}

export interface ReviewHunk {
  header: string;
  lines: ReviewLine[];
}

export interface ReviewFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  hunks: ReviewHunk[];
}

interface FileDraft {
  path: string;
  oldPath: string | null;
  hunks: ReviewHunk[];
}

function countLines(file: ReviewFile): ReviewFile {
  let additions = 0;
  let deletions = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") additions += 1;
      if (line.kind === "del") deletions += 1;
    }
  }
  return { ...file, additions, deletions };
}

function statusFor(draft: FileDraft): ReviewFile["status"] {
  if (draft.oldPath === "/dev/null") return "added";
  if (draft.path === "/dev/null") return "deleted";
  if (draft.oldPath && draft.oldPath !== draft.path && draft.oldPath !== "/dev/null") return "renamed";
  return "modified";
}

function displayPath(draft: FileDraft): string {
  if (draft.path === "/dev/null") return draft.oldPath && draft.oldPath !== "/dev/null" ? draft.oldPath : "deleted";
  return draft.path;
}

export function parseUnifiedDiff(diff: string): ReviewFile[] {
  const drafts: FileDraft[] = [];
  let current: FileDraft | null = null;
  let hunk: ReviewHunk | null = null;

  const pushCurrent = () => {
    if (!current || current.path === "unknown") return;
    drafts.push(current);
  };

  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      pushCurrent();
      const match = /diff --git a\/(.+) b\/(.+)$/.exec(line);
      current = {
        path: match?.[2] ?? "unknown",
        oldPath: match?.[1] ?? null,
        hunks: [],
      };
      hunk = null;
      continue;
    }
    if (line.startsWith("@@")) {
      if (!current) current = { path: "patch", oldPath: null, hunks: [] };
      hunk = { header: line, lines: [] };
      current.hunks.push(hunk);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("--- ")) {
      const value = line.slice(4).trim();
      current.oldPath = value.startsWith("a/") ? value.slice(2) : value;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const value = line.slice(4).trim();
      current.path = value.startsWith("b/") ? value.slice(2) : value;
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith("+")) hunk.lines.push({ kind: "add", text: line.slice(1) });
    else if (line.startsWith("-")) hunk.lines.push({ kind: "del", text: line.slice(1) });
    else if (line.startsWith("\\")) continue;
    else hunk.lines.push({ kind: "context", text: line.startsWith(" ") ? line.slice(1) : line });
  }
  pushCurrent();

  return drafts.map((draft) =>
    countLines({
      path: displayPath(draft),
      status: statusFor(draft),
      additions: 0,
      deletions: 0,
      hunks: draft.hunks,
    }),
  );
}

const serverSegmentSchema = z.object({
  type: z.string(),
  lines: z.array(z.object({ line: z.string() })).default([]),
});

const serverHunkSchema = z.object({
  sourceLine: z.number().optional(),
  sourceSpan: z.number().optional(),
  destinationLine: z.number().optional(),
  destinationSpan: z.number().optional(),
  segments: z.array(serverSegmentSchema).default([]),
});

const serverDiffSchema = z.object({
  diffs: z.array(
    z.object({
      source: z.object({ toString: z.string().optional() }).nullable().optional(),
      destination: z.object({ toString: z.string().optional() }).nullable().optional(),
      hunks: z.array(serverHunkSchema).default([]),
    }),
  ),
});

function segmentKind(type: string): ReviewLine["kind"] {
  const key = type.toUpperCase();
  if (key === "ADDED") return "add";
  if (key === "REMOVED") return "del";
  return "context";
}

export function parseBitbucketServerDiff(payload: unknown): ReviewFile[] {
  const parsed = serverDiffSchema.parse(payload);
  return parsed.diffs.map((diff) => {
    const destination = diff.destination?.toString;
    const source = diff.source?.toString;
    const path = destination || source || "unknown";
    const status: ReviewFile["status"] = !source ? "added" : !destination ? "deleted" : source !== destination ? "renamed" : "modified";
    const hunks = diff.hunks.map((hunk) => ({
      header: `@@ -${hunk.sourceLine ?? 0},${hunk.sourceSpan ?? 0} +${hunk.destinationLine ?? 0},${hunk.destinationSpan ?? 0} @@`,
      lines: hunk.segments.flatMap((segment) =>
        segment.lines.map((line) => ({ kind: segmentKind(segment.type), text: line.line })),
      ),
    }));
    return countLines({ path, status, additions: 0, deletions: 0, hunks });
  });
}

export function previewDiff(card: { title: string; branchName: string }): ReviewFile[] {
  return [
    {
      path: "src/app.ts",
      status: "modified",
      additions: 2,
      deletions: 1,
      hunks: [
        {
          header: `@@ -1,4 +1,5 @@ ${card.branchName}`,
          lines: [
            { kind: "context", text: "export function main() {" },
            { kind: "del", text: '  return "todo";' },
            { kind: "add", text: `  const title = ${JSON.stringify(card.title)};` },
            { kind: "add", text: '  return "ready for review";' },
            { kind: "context", text: "}" },
          ],
        },
      ],
    },
  ];
}
