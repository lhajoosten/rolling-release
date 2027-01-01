# Source self-release transition

Keep V1.3.3 on main and leave external workflow and runtime pins at the same released commit until #290 passes. The V2 main review is a draft. This checkpoint **does not provide hosted release parity**.

## What runs

The rolling-release workflow accepts protected main pushes and manual requests in this repository. It checks the event, branch, repository, checkout, remote head and push ancestry. The plan uses the checked-out V2 CLI and public Source reads in a disposable environment. The installer runs with a frozen lock and scripts disabled. No push permission, publication token, registry password or AI key is required. The manual upkeep-inventory workflow retains the V1 producer and permissions.

A verified no-release plan succeeds. Manual preview also accepts a complete releasable plan. An ordinary releasable landing stops at the proposal gate (#285). A push changing the review record requires separate verification (#286). The reserved retryLanding and imageCheck inputs fail explicitly (#286 and #287). Never substitute the V1 writer from a different checkout. Its protected self-consumer contract requires the executing producer to equal the checked-out revision.

Before main, restore actual draft creation, reviewed publication, image archive and retry behind the verified capabilities below. A read-only plan, passing scanner or local container is insufficient. Keep the current V1 workflow active until that review.

## History

Commit 4404f6477f7b34aef7733ca05b3417bd057f135c repaired the README before the scoped policy landed. The range check validates that exact Git object under the original unscoped policy with replacements disabled. All other subjects use the current policy. This affects neither notes nor release eligibility.

For a missing original, obtain the original Git objects from the author or a trusted retained clone. Check the full native PR head, complete parents, trees, original subjects, landing and tag ancestry in a disposable full clone. Independently review the legacy mapping, then rerun the installed CLI with migrate --dry-run --proposal and the reviewed --mapping, followed by live and captured plan comparison. Never recreate objects from a patch or choose a later baseline to skip the gap.

## Qualification before main

1. After separate authorization, use a disposable private Source repository named lhajoosten/rr-v2-qualification. Confirm the exact owner, repository ID and effective protected policy first. Use synthetic history and a dedicated, short-lived repository identity. No production token, third-party code, Azure, model calls or paid minutes.
2. Start with repository, PR, tag, check and rule reads. Enable creation only on the proposal namespace and draft PR creation for the writer. No administration, main push or merge. Test no release, first release, two rapid landings, simultaneous attempts, stale review and lost responses. Require one immutable proposal and exact tree. Prove denial after a branch or permission change.
3. Require manual review and a protected human merge of the exact proposal with fresh checks. Verify author, head, base, tree and landing independently. Only the separate publication job may create a disposable version tag and prerelease with no stable alias. Stop if the provider cannot enforce create-only identity. Retry ambiguous results by reading back, with no duplicate or overwrite.
4. Only an independently authorized disposable registry namespace may receive one versioned image. Check digest, source, version and executable; prove retries leave the tag and release unchanged. Run consumer upgrade and rollback against retained immutable pins and compare refs, changelog and lock bytes. Repeat provider-specific tests on a separately approved GitHub sandbox before claiming parity.
5. Revoke temporary permissions, retain non-secret IDs and checksums, and remove only approved disposable resources after owner confirmation. Never delete or rewrite production tags. Live tests and cleanup require separate authorization.
