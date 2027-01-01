# Open a protected Source draft

Use this opt-in job for one isolated proposal on a Source repository with a protected `main`. A manual run can open a draft as `tanstack-source` or verify the same draft. It never moves a ref. The preview ref is separate from the release stream recorded in the manifest and cannot be used as release authorization. An operator must stage the reviewed object first. The standalone controller is separate from the released CLI and grants no release authority.

## Prepare the reviewed inputs

1. From a trusted clean checkout, run the [local proposal flow](./m4-proposal-lifecycle.md) for the intended Source repository and save the complete successful `propose --json` output outside the checkout. Independently verify the proposal against Git history. Review the generated files, version and PR text. Record `sha256sum preview.json` over the exact output bytes, including the final newline. The manifest digest alone does not cover the displayed text.
2. In an isolated repository, stage the exact proposal commit on `rr-preview/next` with the reviewed tree and the current `main` as its only parent. Stop if the branch is occupied by another proposal or staging conflicts with protection. Never reset a branch or relax a rule. Before running the job, both refs need exact PR-only rules with at least one approval, stale approval dismissal and an up-to-date requirement.
3. On a separately protected `rr-preview/controller` branch, review and land the trusted files below through a PR. Never load scripts, a workflow or a checksum from the proposal branch. Treat the controller's review as a trust boundary.

| File in the controller checkout | Input                                                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `scripts/source-draft.ts`       | Copy the standalone script at this path from the same reviewed Rolling Release revision as the workflow.                     |
| `.source/preview.json`          | The exact reviewed output. Check that the file contains only data suitable for the repository.                               |
| `.source/workflows/rr-draft.ts` | Copy `examples/integrations/source-draft.ts`. Replace the owner/repository and SHA-256 placeholders with reviewed constants. |

## Run and verify

Use a protected Source runner with Node 26 and Git. Check the controller checkout with `src ci plan --json`, then run `src ci start rr-draft --ref rr-preview/controller`. Source provides checkout read access, repository metadata, the job-scoped token and the forge endpoint. Grant only `pulls: create` for writes. Do not supply a user token. Keep the manual trigger, protected context, serial concurrency group and fixed ref.

Compare the returned draft number, base, head and tree to the reviewed evidence. Repeating the job must return the same number. On a lost response it reads back the draft without issuing a second POST. If the outcome remains unknown, inspect the forge before a manual retry. A partial list, prior closed draft on this branch, competing PR, foreign author, edited text, queued merge, changed head or stale base stops the job. Resolve the discrepancy by independent review. The controller never edits or replaces a draft.

Creation is separate from approval. A base change during creation can leave a stale draft. Require the independent reviewer to check the actual diff, head and base again before any normal protected merge. This controller does not refresh proposals, verify post-merge publication, enforce tag immutability or provide a GitHub or Azure Repos writer.
