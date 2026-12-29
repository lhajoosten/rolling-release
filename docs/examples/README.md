# Rolling Release workflow examples

- [TanStack Source quality](../../examples/source-quality.ts) and
  [image publication](../../examples/source-publish.ts) are separate examples.
  Read [the native self-consumer guide](../source-self-consumer.md) for the
  protected PR, tag and release model.
- [GitHub Actions release cycle](../../examples/release-cycle.yaml) includes
  the proposal check. [Consumer setup](../consumer-setup.md) describes the
  immutable provider pin and the optional
  [historical backfill](../../examples/changelog-backfill-caller.yaml).
  [Compatibility rehearsal](../../examples/rolling-release-compatibility.yaml)
  is for a disposable GitHub repository.

Reusable GitHub workflows and their dependencies retain published paths.
Use Source pull requests to develop Rolling Release.
