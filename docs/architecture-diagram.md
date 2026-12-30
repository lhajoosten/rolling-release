# Architecture diagram

> **Historical V1.3.3 reference:** this diagram describes the published V1 lifecycle. The V2 M0 branch removes that orchestration and currently exposes only the read-only doctor; the V2 architecture is documented in `CONTRIBUTING.md` and `docs/v2/`.

Rolling Release — reviewed release lifecycle

![Architecture diagram](assets/architecture-diagram.svg)

[Open the full-size SVG](assets/architecture-diagram.svg).

The native Source planner, exact draft reuse and protected tag-and-notes publisher are grounded in the pinned implementation. GitHub code evidence is pinned to v1.2.0. The independent manual Docker Hub job emits metadata only; hosted OCI publication is not demonstrated.

Source revision: [`754aa49`](https://source.tanstack.com/@lhajoosten/rolling-release/tree/754aa49677eff83efd6ec5e702808de3620a49a5). The editable [Archify JSON](diagrams/architecture-diagram.json) contains component and relationship evidence references. Rendered with [Archify](https://github.com/tt-a1i/archify) 3.5.0 at `4bf3d33a43a7f95e8c0af6c6194eafda4fcc8c87`. No runtime dependency is introduced.

A documentation rendering check is not a production or deployment test.
