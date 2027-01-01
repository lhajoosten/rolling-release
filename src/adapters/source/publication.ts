import { runGit } from "../git.ts";
import { isVerifiedGitHubSquashMessage } from "../../domain/release/publication.ts";
import { createReleaseGitPort } from "../release-git.ts";
import {
  createSourceAppPublicationAuthorityPort,
  type SourceAppProposalOptions,
} from "./app-proposal.ts";
import type {
  ReleasePublicationAuthorityPort,
  ReleasePublicationGitPort,
  ReleasePublicationPort,
} from "../../ports/publication.ts";

/** Hosted tag/release writes remain disabled until their native guarantees are qualified. */
export function createSourcePublicationPort(): ReleasePublicationPort {
  return {
    capabilities: {
      createTag: false,
      publishRelease: false,
      immutableTags: false,
      consistentReads: false,
      humanMerge: false,
    },
    observeTag: async () => ({
      state: "unknown",
      detail: "Hosted publication is not qualified.",
    }),
    observeRelease: async () => ({
      state: "unknown",
      detail: "Hosted publication is not qualified.",
    }),
    createTag: async () => ({
      status: "denied",
      detail: "Hosted publication is not qualified.",
    }),
    publishRelease: async () => ({
      status: "denied",
      detail: "Hosted publication is not qualified.",
    }),
  };
}

export function createSourcePublicationAuthorityPort(
  options?: SourceAppProposalOptions,
): ReleasePublicationAuthorityPort {
  if (options !== undefined) return createSourceAppPublicationAuthorityPort(options);
  return {
    readProtectedHead: async () => null,
    check: async () => false,
  };
}

export function createSourcePublicationGitPort(
  root: string,
  repository: string,
): ReleasePublicationGitPort {
  const git = createReleaseGitPort(root);
  return {
    readCommit: async (sha, landing) => {
      const commit = await git.readCommit(sha);
      if (commit === null) return null;
      if (landing?.provider !== "github") return { ...commit, repository };
      const raw = await runGit(root, ["show", "-s", "--format=format:%B", sha], {
        requireUtf8: true,
      });
      if (
        !raw.ok ||
        sha !== landing.sha ||
        commit.subject !== raw.stdout.split("\n")[0] ||
        raw.stdout.replace(/\n$/u, "") !== landing.github.squashMessage.replace(/\n$/u, "") ||
        !isVerifiedGitHubSquashMessage(
          raw.stdout,
          landing.subject,
          landing.github.pullRequestNumber,
        )
      )
        return null;
      return { ...commit, repository, subject: landing.subject };
    },
    isAncestor: (ancestor, descendant) => git.isAncestor(ancestor, descendant),
  };
}
