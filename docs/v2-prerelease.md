# Rolling Release V2 prerelease

**v1.3.3 remains stable.** Use [v2.0.0-rc.7](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v2.0.0-rc.7) for isolated planning and proposal tests. Keep production callers on v1.3.3. Automated publishing remains unqualified.

```sh
docker run --rm --network none --read-only lhajoosten/rolling-release:v2.0.0-rc.7 --version
```

In RC7, `propose --json` returns `pullRequestBody` with the version/date heading, summary and grouped changelog. A native tag comparison (for example `v1.2.3...v1.3.0`) ends the description. If the notes would exceed 4,000 characters, RC7 keeps whole PRs together and adds one omission notice linking to the complete `CHANGELOG.md` before the comparison. The target tag resolves after publication; the full generated changelog and manifest are unchanged by truncation.

The generated changelog retains its existing title and history, inserts the newest release directly below the title using `Release: vX.Y.Z - (YYYY-MM-DD)`, and ends the entry with **Full changelog** and a native comparison link. The changelog summary uses deterministic change categories. A separately authorized host may select up to three highlights from verified changes. These optional highlights appear in the draft description, not the changelog. The proposal retains the selection and policy for repeatable rendering; no model is required by default. See [the optional highlight contract](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/docs/v2/optional-normalization.md#optional-draft-highlights).

The optional [protected Source draft controller](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/docs/v2/source-draft.md) uses reviewed, pre-staged proposal inputs, independently of the image. It can open an inert draft but cannot approve, merge, tag or publish. Earlier candidate revisions completed isolated native release and replay exercises on Source, GitHub and Azure Repos. RC7 integrates the GitHub squash and read-only replay fixes. Keep provider write credentials outside untrusted jobs.

[RC7 source-tree setup and permissions](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/README.md) · [Native planning](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/docs/v2/vendor-planning.md)

[Source](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/examples/integrations/source.ts) · [GitHub Actions](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/examples/integrations/github-actions.yml) · [Azure Pipelines](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/examples/integrations/azure-pipelines.yml) · [Kubernetes](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/examples/integrations/kubernetes-job.yml) · [Shared helper](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v2.0.0-rc.7/examples/integrations/plan.sh)

Check the release notes for the exact image digest and source revision. Planning examples remain read-only.
