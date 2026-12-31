# M7 GitHub parity and provider conformance

M7 keeps one deterministic planner and evidence schema for Source and GitHub. The provider changes only transport, native identity links, and attribution presentation; it does not change release membership, impact, version files, or historical changelog bytes.

## Read-only caller examples

The implementation commit for these examples is `f1aeed497a5f66482824a9cc6494a3eda9cf523f`. Run the commands from a checkout of that exact commit. The commit is pinned for local replay; hosted reachability in either provider has not been qualified by this milestone.

Source:

```sh
ROLLING_RELEASE_PROVIDER=source \
TSS_REPO=acme/widget \
node dist/src/cli.js plan --repository acme/widget --live --json
```

GitHub Actions:

```sh
ROLLING_RELEASE_PROVIDER=github \
GITHUB_REPOSITORY=acme/widget \
GITHUB_TOKEN=<read-only-token> \
node dist/src/cli.js plan --repository acme/widget --live --json
```

`GITHUB_TOKEN` or `GH_TOKEN` is used only for GET requests. `GITHUB_API_URL` can select a controlled API root. No writer token is read or forwarded. Captured evidence retains its `provider` value during offline replay.

Provider selection is explicit through `ROLLING_RELEASE_PROVIDER=source|github`. With GitHub Actions, `GITHUB_ACTIONS=true` and `GITHUB_REPOSITORY` select GitHub automatically. An unsupported value blocks before any Git or forge read. GitHub repository resolution does not fall back to `TSS_REPO` or Source credentials.

## Native evidence rules

- Original ordinary commit subjects are collected from the verified PR footprint. PR titles, bodies, labels, timestamps, and branch names never define changes or required actions.
- Open PR test-merge SHAs are not landings. Merge and squash mappings require native parent and tree evidence.
- Ambiguous rebase footprints, truncated commit lists, conflicting duplicates, partial responses, and unsafe pagination fail closed.
- Release targets must resolve to full Git object IDs. [The post-RC1 planner](vendor-planning.md) reads exact Git tag refs when the release names a branch.
- Source and GitHub use the same bounded monotonic HTTP retry policy, including Retry-After and transient body-read failures.

## Qualification boundaries

This milestone uses controlled synthetic fixtures only. It does not claim a live hosted GitHub read, hosted SHA-256 support, atomic writer behavior, tag/release/image publication, or GitHub App write capability. GitHub doctor branch-rule and tag-rule reads remain explicitly unsupported. GitHub `propose --write`, `publish`, and `image` commands fail closed until those guarantees are qualified.

## Verification at the pinned implementation commit

- `pnpm verify`: 440 unit tests, 437 passed and 3 pre-existing Bun environment skips; 26 integration tests passed.
- Static formatting, type-aware lint, TypeScript, dependency boundaries, build, and documentation checks passed.
- The pure release-plan domain retains 100% line coverage and at least 95% branch coverage.
