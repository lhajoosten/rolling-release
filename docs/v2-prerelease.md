# Rolling Release V2 prerelease

**v1.3.3 remains stable.** Use [v2.0.0-rc.5](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v2.0.0-rc.5) for isolated planning and proposal tests. Keep production callers on v1.3.3. Automated publishing remains unqualified.

```sh
docker run --rm --network none --read-only lhajoosten/rolling-release@sha256:fdf7bf50638a9cdef577b9f51bf446cd17b322164870ff508899d25c7729c4a9 --version
```

In RC5, `propose --json` returns `pullRequestBody` with the version/date heading, summary and grouped changelog. A native tag comparison (for example `v1.2.3...v1.3.0`) ends the description. If the notes would exceed 4,000 characters, RC5 keeps whole PRs together and adds one omission notice linking to the complete `CHANGELOG.md` before the comparison. The target tag resolves after publication; the full generated changelog and manifest are unchanged by truncation.

The default summary uses deterministic change categories. A separately authorized host may select up to three highlights from verified changes. The proposal retains the selection and policy for repeatable rendering; no model is required by default. See [the optional highlight contract](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/docs/v2/optional-normalization.md#optional-draft-highlights).

The optional [protected Source draft controller](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/docs/v2/source-draft.md) uses reviewed, pre-staged proposal inputs, independently of the image. It can open an inert draft but cannot approve, merge, tag or publish. The published image reproduced captured proposal evidence for all three providers. Source and Azure canaries produced protected bot-owned drafts and retained them on replay; operators completed the reviewed test merges and tags. The GitHub App opened [canary draft #4](https://github.com/lhajoosten/rr-v2-qualification/pull/4) and reused it on replay; independent approval and the test merge/tag remain pending. A full unattended cross-provider release and registry lifecycle remains unqualified. Keep write automation disabled on production consumers.

[RC5 source-tree setup and permissions](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/README.md) · [Native planning](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/docs/v2/vendor-planning.md)

[Source](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/examples/integrations/source.ts) · [GitHub Actions](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/examples/integrations/github-actions.yml) · [Azure Pipelines](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/examples/integrations/azure-pipelines.yml) · [Kubernetes](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/examples/integrations/kubernetes-job.yml) · [Shared helper](https://source.tanstack.com/@lhajoosten/rolling-release/blob/2220eb2efa77f6980f55b6ce49073f6417151f73/examples/integrations/plan.sh)

The examples in the immutable RC5 source tree still contain the earlier RC4 preview pins. If copying from that tree, use the RC5 commit `2220eb2efa77f6980f55b6ce49073f6417151f73` in `examples/integrations/plan.sh` and the RC5 digest above in the Kubernetes manifest. These copies remain read-only planning examples, not automated publication workflows.
