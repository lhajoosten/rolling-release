import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { ReleasePublicationInput } from "../../src/domain/release/publication.ts";

const baseline = "a".repeat(40);
const source = "b".repeat(40);
const proposalHead = "c".repeat(40);
const tree = "d".repeat(40);
const landing = "e".repeat(40);

export function publicationInput(): ReleasePublicationInput {
  return {
    proposal: {
      schema: 1,
      id: `sha256:${"1".repeat(64)}`,
      repository: "acme/widget",
      stream: "release/next",
      baseline: {
        kind: "stable-tag",
        reference: "v1.2.3",
        commitSha: baseline,
        version: "1.2.3",
      },
      source,
      producer: source,
      configDigest: `sha256:${"2".repeat(64)}`,
      planDigest: `sha256:${"3".repeat(64)}`,
      version: "1.3.0",
      head: proposalHead,
      tree,
      objectFormat: "sha1",
      state: "open",
      title: "chore(release): v1.3.0",
      body: "[v1.3.0] - [2026-12-30]\n---\n## Summary\nDeterministic.\n",
      files: [],
      inputs: [],
      treeEntries: [],
      manifestDigest: `sha256:${"4".repeat(64)}`,
    },
    landing: {
      provider: "azure-devops",
      repository: "acme/widget",
      base: "main",
      head: proposalHead,
      sha: landing,
      tree,
      parents: [source, proposalHead],
      subject: "chore(release): v1.3.0",
      body: null,
      mergeMethod: "merge",
      previousMain: source,
      merger: "maintainer",
      author: "alice",
      gitAuthor: { name: "Alice Example", email: "alice@example.invalid" },
      humanMerge: true,
      requiredChecks: ["lint"],
      checks: ["lint"],
      requiredApprovals: 1,
      approvals: [{ sha: proposalHead, actor: "reviewer" }],
      dismissedApprovals: false,
    },
    expectedReleaseId: "release-1",
  };
}

export async function writePublicationInput(root: string): Promise<string> {
  const path = join(root, "publication-input.json");
  await writeFile(path, `${JSON.stringify(publicationInput(), null, 2)}\n`, "utf8");
  return path;
}
