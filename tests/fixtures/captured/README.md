# Captured V1.3.3 evidence fixtures

Captured read-only on 2026-12-30 before legacy source removal on the V2 branch.
No credentials, tokens or private response headers are included.

| File                   | Content                                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source-prs.json`      | Source PR metadata for rolling-release #275–#278, lint-gate #175–#178, upkeep-bot #298–#300, product-tree #497 and real local commit/tree evidence. |
| `source-policies.json` | Source repository metadata, branch rules and tag rules for five repositories.                                                                       |
| `consumer-pins.json`   | Consumer configs, `src.lock` imports, Source workflow imports, manifests, stable tags and legacy review presence.                                   |
| `github-flows.json`    | Real public read-only GitHub releases, pull requests, tags, commits and release landing commit.                                                     |

These fixtures are regression and contract evidence, not claims of live hosted
writes or exhaustive verification. See `docs/v2/v1-inventory.md` for the RR-001
mapping and unverified assertions. The test suite validates fixture structure
and key invariants in `tests/fixtures.test.ts`.
