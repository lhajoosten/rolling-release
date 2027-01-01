# Rolling Release V2 prerelease

**v1.3.3 remains stable.** Use [v2.0.0-rc.4](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v2.0.0-rc.4) for isolated planning and proposal tests. Keep production callers on v1.3.3. Automated publishing remains unqualified.

```sh
docker run --rm --network none --read-only lhajoosten/rolling-release@sha256:ab262b295131959b4215f4a1283d9c692e1a9db31e6995b9e87a96a556c278f4 --version
```

In RC4, `propose --json` returns `pullRequestBody` with the version/date heading, summary and grouped changelog. A native tag comparison (for example `v1.2.3...v1.3.0`) ends the description. If the notes would exceed 4,000 characters, RC4 keeps whole PRs together and adds one omission notice linking to the complete `CHANGELOG.md` before the comparison. The target tag resolves after publication; the full generated changelog and manifest are unchanged by truncation.

The optional [protected Source draft controller](https://source.tanstack.com/@lhajoosten/rolling-release/blob/0d9dee21c8c71c20a075fbe910016065ced44406/docs/v2/source-draft.md) uses reviewed, pre-staged proposal inputs, independently of the image. It can open an inert draft but cannot approve, merge, tag or publish. Source, GitHub and Azure Repos planning has been exercised; a full automated cross-provider release and registry lifecycle remains unqualified. Keep write automation disabled on production consumers.

[RC4 setup and permissions](https://source.tanstack.com/@lhajoosten/rolling-release/blob/0d9dee21c8c71c20a075fbe910016065ced44406/README.md) · [Native planning](https://source.tanstack.com/@lhajoosten/rolling-release/blob/0d9dee21c8c71c20a075fbe910016065ced44406/docs/v2/vendor-planning.md)

[Source](https://source.tanstack.com/@lhajoosten/rolling-release/blob/0d9dee21c8c71c20a075fbe910016065ced44406/examples/integrations/source.ts) · [GitHub Actions](https://source.tanstack.com/@lhajoosten/rolling-release/blob/0d9dee21c8c71c20a075fbe910016065ced44406/examples/integrations/github-actions.yml) · [Azure Pipelines](https://source.tanstack.com/@lhajoosten/rolling-release/blob/0d9dee21c8c71c20a075fbe910016065ced44406/examples/integrations/azure-pipelines.yml) · [Kubernetes](https://source.tanstack.com/@lhajoosten/rolling-release/blob/0d9dee21c8c71c20a075fbe910016065ced44406/examples/integrations/kubernetes-job.yml) · [Shared helper](https://source.tanstack.com/@lhajoosten/rolling-release/blob/0d9dee21c8c71c20a075fbe910016065ced44406/examples/integrations/plan.sh)
