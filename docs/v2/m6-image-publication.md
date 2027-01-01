# M6 independent image and artifact publication

M6 adds the optional image stage after the verified M5 release. It uses the reviewed plan configuration (`publishImage`) and an exact M5 release record. Archive creation, registry manifest publication, and pulled-runtime verification are separate stages; an archive never implies that an image was uploaded or verified.

## Command

```sh
node src/cli.ts image \
  --repository <owner/name> \
  --root <checkout> \
  --evidence <captured-evidence.json> \
  --input <m5-release-and-image-build.json> \
  --enable-writes \
  --json
```

The input contains the M5 `release` record and a `build` object binding repository, release ID, tag, peeled landing SHA, source tree, Dockerfile, `linux/amd64` platform, build inputs, raw SHA-256 archive checksum, expected OCI digest, registry repository, and runtime version. The release and build identities must agree. Without `--enable-writes`, the command returns `IMAGE_WRITES_DISABLED`; without `publishImage: true` in the reviewed source configuration it returns `IMAGE_DISABLED`.

## Reconciliation

1. Validate the complete input and corroborate the exact landing commit and tree through the Git port.
2. Reconcile the archive independently. An existing byte-identical archive is reused; an absent archive is built only when the adapter proves the operation and consistent reads. A lost response is checked by read-back, never blindly repeated.
3. Before a registry operation, observe the exact M5 tag and vendor release. Missing, contradictory, or unknown context blocks the image write while preserving the valid Source release.
4. Reconcile the manifest independently. An existing exact digest is reused; a different digest, namespace, platform, revision label, or runtime version blocks without replacement. Upload requires proven immutable/conditional creation.
5. Verify a digest pull in a clean environment, including runtime version, revision label, platform, and CLI smoke behavior. Only then return `image-verified`.

Statuses are explicit:

- `blocked`: no archive or verified image transition could be established.
- `archive-built`: the archive exists, but upload or verification did not complete; blockers explain the remaining work.
- `image-uploaded`: the exact manifest exists, but runtime verification is unavailable or failed.
- `image-verified`: the archive, exact manifest, and pulled runtime all match the reviewed release.

The command exits zero only for `image-verified`; incomplete archive/upload states and blockers exit nonzero. There is no separate recovery command: retrying the identical normal operation performs only missing permitted work.

## Production limits

The production image adapter is fail-closed. Hosted registry conditional immutability, atomic blob/manifest writes, consistent read-back, credential scoping, digest pulls, and runtime smoke guarantees are not claimed as live-qualified. No registry request, authentication attempt, image build, credential change, or deployment is performed by the tests. GHCR and other registry providers require explicit adapter qualification; there is no silent fallback.

Controlled ports exercise positive, duplicate, conflict, lost-response, permission, source-context, and runtime-verification journeys. The deterministic archive helper hashes exact regular-file bytes and rejects unsafe paths, symlinks, unreadable inputs, and checksum mismatches. Packaged CLI integration covers disabled and unsupported paths; positive hosted publication remains unverified.

## Acceptance traceability

| M6 scenario                            | Executable coverage                                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| M6-01 disabled image configuration     | `tests/image-publication-cli.test.ts`, `tests/integration/image.integration.test.ts`                     |
| M6-02 exact release/build identity     | `tests/image-publication.test.ts`, `tests/image-publication-parser.test.ts`                              |
| M6-03 offline archive status           | `tests/image-publication.test.ts`                                                                        |
| M6-04 exact digest reuse and conflicts | `tests/image-publication.test.ts`                                                                        |
| M6-05 immutability and lost responses  | `tests/image-publication.test.ts`                                                                        |
| M6-06 independent retry/reconciliation | `tests/image-publication.test.ts`                                                                        |
| M6-07 denied/unproven capabilities     | `tests/image-publication.test.ts`, `tests/image-publication-cli.test.ts`                                 |
| M6-08 pulled runtime verification      | `tests/image-publication.test.ts`, controlled public CLI replay in `tests/image-publication-cli.test.ts` |

Shared #290 C01–C09 are covered at the controlled image port boundary. Live hosted OCI qualification remains an explicit residual gap.

## Verification

Run `pnpm verify`, `pnpm check:commit-range`, and `pnpm test:integration`. The pure image parser/matcher suite includes malformed identities, mixed Git object formats, unsafe paths, contradictory artifacts, deterministic idempotency, and replay controls.
