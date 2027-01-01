# Rolling Release V2 prerelease

**v1.3.3 remains stable.** Use [v2.0.0-rc.3](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v2.0.0-rc.3) for isolated planning and proposal tests. Keep production callers on v1.3.3. Automated publishing remains unqualified.

```sh
docker run --rm --network none --read-only lhajoosten/rolling-release@sha256:c76c817237fff667a7614ceae6540ea8a3fc8ca7d0201bf83422d902ef2eb857 --version
```

In RC3, `propose --json` returns `pullRequestBody` with the version range (for example `v1.2.3...v1.3.0`) and generated changelog. If the description would exceed 4,000 characters, it keeps whole PRs together. One footer counts omitted PRs and links to the complete `CHANGELOG.md` at the proposal commit.

[RC3 setup and permissions](https://source.tanstack.com/@lhajoosten/rolling-release/blob/92f12a791f54bb1ba24a47410e2336c376bb49ed/README.md) · [Native planning](https://source.tanstack.com/@lhajoosten/rolling-release/blob/92f12a791f54bb1ba24a47410e2336c376bb49ed/docs/v2/vendor-planning.md)

[Source](https://source.tanstack.com/@lhajoosten/rolling-release/blob/92f12a791f54bb1ba24a47410e2336c376bb49ed/examples/integrations/source.ts) · [GitHub Actions](https://source.tanstack.com/@lhajoosten/rolling-release/blob/92f12a791f54bb1ba24a47410e2336c376bb49ed/examples/integrations/github-actions.yml) · [Azure Pipelines](https://source.tanstack.com/@lhajoosten/rolling-release/blob/92f12a791f54bb1ba24a47410e2336c376bb49ed/examples/integrations/azure-pipelines.yml) · [Kubernetes](https://source.tanstack.com/@lhajoosten/rolling-release/blob/92f12a791f54bb1ba24a47410e2336c376bb49ed/examples/integrations/kubernetes-job.yml) · [Shared helper](https://source.tanstack.com/@lhajoosten/rolling-release/blob/92f12a791f54bb1ba24a47410e2336c376bb49ed/examples/integrations/plan.sh)
