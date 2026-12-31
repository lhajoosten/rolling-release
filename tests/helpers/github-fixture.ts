export const githubRepositoryName = "acme/widget";
export const githubBase = "a".repeat(40);
export const githubHead = "b".repeat(40);
export const githubLanding = "c".repeat(40);
export const githubTree = "d".repeat(40);

export function githubCommit(
  sha: string,
  tree: string,
  parents: readonly string[],
  subject = "feat(export): add CSV export",
): Record<string, unknown> {
  return {
    sha,
    parents: parents.map((parent) => ({ sha: parent })),
    commit: {
      tree: { sha: tree },
      message: subject,
      author: { name: "Fixture", email: "fixture@example.invalid" },
    },
  };
}

export function githubRepository(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    full_name: githubRepositoryName,
    private: false,
    default_branch: "main",
    archived: false,
    permissions: { admin: true },
    ...overrides,
  };
}

export function githubPull(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 41,
    commits: 1,
    state: "closed",
    merged_at: "2026-12-31T00:00:00Z",
    draft: false,
    user: { login: "alice" },
    title: "custom squash title",
    body: "body",
    base: { ref: "main", sha: githubBase, repo: { full_name: githubRepositoryName } },
    head: { ref: "feature-export", sha: githubHead, repo: { full_name: githubRepositoryName } },
    merge_commit_sha: githubLanding,
    allowed_merge_methods: ["squash"],
    ...overrides,
  };
}

export function githubRelease(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 7,
    tag_name: "v1.2.3",
    name: "v1.2.3",
    body: "notes",
    target_commitish: githubBase,
    draft: false,
    prerelease: false,
    ...overrides,
  };
}

export function githubFetch(
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return async (input, init) => {
    let raw: string;
    if (typeof input === "string") raw = input;
    else if (input instanceof URL) raw = input.href;
    else raw = input.url;
    return handler(new URL(raw), init);
  };
}
