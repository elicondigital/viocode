import { describe, expect, it } from "vitest";
import { parseBitbucketServerDiff, parseUnifiedDiff } from "../src/diff.js";

const unified = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,3 @@
 export function main() {
-  return "todo";
+  return "ready";
 }
diff --git a/src/new.ts b/src/new.ts
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,1 @@
+export const created = true;
diff --git a/src/old.ts b/src/old.ts
--- a/src/old.ts
+++ /dev/null
@@ -1 +0,0 @@
-export const removed = true;
`;

describe("parseUnifiedDiff", () => {
  it("splits files, statuses, and hunk lines", () => {
    const files = parseUnifiedDiff(unified);
    expect(files.map((file) => [file.path, file.status, file.additions, file.deletions])).toEqual([
      ["src/app.ts", "modified", 1, 1],
      ["src/new.ts", "added", 1, 0],
      ["src/old.ts", "deleted", 0, 1],
    ]);
    expect(files[0]?.hunks[0]?.lines.map((line) => line.kind)).toEqual(["context", "del", "add", "context"]);
  });

  it("parses a bare hunk patch", () => {
    const files = parseUnifiedDiff("@@ -1 +1 @@\n-old\n+new\n");
    expect(files).toHaveLength(1);
    expect(files[0]?.additions).toBe(1);
    expect(files[0]?.deletions).toBe(1);
  });
});

describe("parseBitbucketServerDiff", () => {
  it("maps JSON hunks from Bitbucket Server", () => {
    const files = parseBitbucketServerDiff({
      diffs: [
        {
          source: { toString: "src/app.ts" },
          destination: { toString: "src/app.ts" },
          hunks: [
            {
              sourceLine: 1,
              sourceSpan: 2,
              destinationLine: 1,
              destinationSpan: 2,
              segments: [
                { type: "CONTEXT", lines: [{ line: "keep" }] },
                { type: "REMOVED", lines: [{ line: "old" }] },
                { type: "ADDED", lines: [{ line: "new" }] },
              ],
            },
          ],
        },
      ],
    });
    expect(files[0]).toMatchObject({ path: "src/app.ts", status: "modified", additions: 1, deletions: 1 });
  });
});
