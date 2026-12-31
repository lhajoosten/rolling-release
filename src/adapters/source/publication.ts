import { createReleaseGitPort } from "../release-git.ts";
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

export function createSourcePublicationAuthorityPort(): ReleasePublicationAuthorityPort {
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
    readCommit: async (sha) => {
      const commit = await git.readCommit(sha);
      return commit === null ? null : { ...commit, repository };
    },
    isAncestor: (ancestor, descendant) => git.isAncestor(ancestor, descendant),
  };
}
