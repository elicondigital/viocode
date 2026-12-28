import { describe, expect, it } from "vitest";
import { AdapterConfigError, BitbucketCloudProvider, BitbucketServerProvider, GithubProvider } from "../src/git-provider.js";
import { JiraIssueTracker, mapCardStatusToJira, mapJiraStatus } from "../src/issue-tracker.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("GithubProvider", () => {
  it("requests the pull request with a bearer token", async () => {
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
      return jsonResponse({
        number: 7,
        title: "Add rooms",
        html_url: "https://github.com/acme/app/pull/7",
        state: "open",
        merged_at: null,
        head: { ref: "viocode/rooms" },
        base: { ref: "main" },
      });
    };
    const provider = new GithubProvider(
      { owner: "acme", repo: "app", token: "gh_test", apiBaseUrl: "https://api.github.test" },
      fetchImpl,
    );
    const pull = await provider.getPullRequest(7);
    expect(pull).toMatchObject({ number: 7, sourceBranch: "viocode/rooms", state: "open" });
    expect(calls[0]).toEqual({
      url: "https://api.github.test/repos/acme/app/pulls/7",
      authorization: "Bearer gh_test",
    });
  });

  it("refuses to construct without a token", () => {
    expect(() => new GithubProvider({ owner: "acme", repo: "app", token: " " })).toThrow(AdapterConfigError);
  });
});

describe("Bitbucket providers", () => {
  it("builds a cloud pull request URL and basic auth when a username is set", async () => {
    let authorization = "";
    const fetchImpl: typeof fetch = async (_input, init) => {
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return jsonResponse({
        id: 4,
        title: "Review",
        state: "OPEN",
        links: { html: { href: "https://bitbucket.org/acme/app/pull-requests/4" } },
        source: { branch: { name: "feature" } },
        destination: { branch: { name: "main" } },
      });
    };
    const provider = new BitbucketCloudProvider(
      { workspace: "acme", repo: "app", token: "secret", username: "ada", apiBaseUrl: "https://api.bitbucket.test/2.0" },
      fetchImpl,
    );
    const pull = await provider.getPullRequest(4);
    expect(pull.url).toContain("pull-requests/4");
    expect(authorization).toBe(`Basic ${Buffer.from("ada:secret").toString("base64")}`);
    expect(provider.pullRequestUrl(4)).toBe("https://api.bitbucket.test/2.0/repositories/acme/app/pullrequests/4");
  });

  it("builds a Bitbucket Server REST URL", async () => {
    let seen = "";
    const fetchImpl: typeof fetch = async (input) => {
      seen = String(input);
      return jsonResponse({
        id: 9,
        title: "Server change",
        state: "OPEN",
        fromRef: { displayId: "feature" },
        toRef: { displayId: "main" },
        links: { self: [{ href: "https://git.example/projects/APP/repos/core/pull-requests/9" }] },
      });
    };
    const provider = new BitbucketServerProvider(
      { baseUrl: "https://git.example", projectKey: "APP", repo: "core", token: "bb" },
      fetchImpl,
    );
    const pull = await provider.getPullRequest(9);
    expect(seen).toBe("https://git.example/rest/api/1.0/projects/APP/repos/core/pull-requests/9");
    expect(pull.targetBranch).toBe("main");
  });
});

describe("Jira status mapping", () => {
  it("maps common workflow names both ways", () => {
    expect(mapJiraStatus("In Review")).toBe("review");
    expect(mapJiraStatus("Done")).toBe("done");
    expect(mapJiraStatus("Custom queue")).toBeNull();
    expect(mapCardStatusToJira("in_progress")).toBe("In Progress");
  });

  it("searches with basic auth", async () => {
    let authorization = "";
    let url = "";
    const fetchImpl: typeof fetch = async (input, init) => {
      url = String(input);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return jsonResponse({
        issues: [
          {
            id: "10001",
            key: "APP-1",
            fields: {
              summary: "Sync cards",
              description: null,
              status: { name: "In Progress" },
            },
          },
        ],
      });
    };
    const tracker = new JiraIssueTracker(
      { baseUrl: "https://acme.atlassian.net", email: "ada@acme.dev", apiToken: "token", projectKey: "APP" },
      fetchImpl,
    );
    const issues = await tracker.list();
    expect(url).toBe("https://acme.atlassian.net/rest/api/3/search");
    expect(authorization.startsWith("Basic ")).toBe(true);
    expect(issues[0]).toMatchObject({ key: "APP-1", status: "in_progress" });
  });
});
