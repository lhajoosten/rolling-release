# Changelog

## Release: v2.1.1 - (2027-01-02)

### Summary

This release includes 2 fixes.

### What changed

#### Bugfixes

- fix(release): verify platform config separately from registry digest ([#353](https://source.tanstack.com/@lhajoosten/rolling-release/pull/353), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): fetch retained Source commits by verified object ID ([#354](https://source.tanstack.com/@lhajoosten/rolling-release/pull/354), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

**Full changelog**: [v2.1.0...v2.1.1](https://source.tanstack.com/@lhajoosten/rolling-release/compare/v2.1.0...v2.1.1)

## Release: v2.1.0 - (2027-01-02)

### Summary

This release includes 1 feature.

### What changed

#### Features

- feat(release): automate Docker Hub and GitHub publication ([#351](https://source.tanstack.com/@lhajoosten/rolling-release/pull/351), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

**Full changelog**: [v2.0.1...v2.1.0](https://source.tanstack.com/@lhajoosten/rolling-release/compare/v2.0.1...v2.1.0)

## Release: v2.0.1 - (2027-01-02)

### Summary

This release includes 4 fixes and 1 documentation update.

### What changed

#### Bugfixes

- fix(source): verify refreshed release ancestry and bound publication retries ([#346](https://source.tanstack.com/@lhajoosten/rolling-release/pull/346), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(cargo): seed offline proposal validation from a pinned registry snapshot ([#348](https://source.tanstack.com/@lhajoosten/rolling-release/pull/348), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): require the repository when verifying a draft ([#349](https://source.tanstack.com/@lhajoosten/rolling-release/pull/349), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): bind protected release proposals and publication to the consumer ([#349](https://source.tanstack.com/@lhajoosten/rolling-release/pull/349), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

#### Documentation

- docs(release): pin the stable V2 CLI and container ([#347](https://source.tanstack.com/@lhajoosten/rolling-release/pull/347), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

**Full changelog**: [v2.0.0...v2.0.1](https://source.tanstack.com/@lhajoosten/rolling-release/compare/v2.0.0...v2.0.1)

## Release: v2.0.0 - (2027-01-01)

### Summary

This release includes 20 features, 23 fixes, 16 documentation updates, and 13 maintenance updates. It includes breaking changes.

### What changed

#### Features

- feat(release): plan deterministic releases from verified Git evidence ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(release): plan python version files for release proposals ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(operations): report release status and qualify installed packages ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(planner): freeze optional normalization of verified commit subjects ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(release): block planning for older claimed bases covering released history ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(release): plan node version files for release proposals ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(extensions): prepare reviewed backfills and candidate receipts ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(github): add provider parity and write guards ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(proposal): open a protected Source preview with linked release notes ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(image): reconcile independent artifact publication ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(release): enforce the shared version scope across ecosystems ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(release): establish the read-only V2 M0 baseline ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(release): plan cargo versions for release proposals ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(release): verify merge-to-tag publication ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(proposal): freeze optional release draft highlights (&#35;323) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(proposal): generate exact transactional proposal trees ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(forge): add typed Source evidence collection ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(proposal): reconcile immutable release proposals ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- feat(migration): verify historical adoption and rehearse consumer migration ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

#### Bugfixes

- fix(proposal): remove the extra changelog divider (&#35;332) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): guard self-release planning and validate the historical scope rule ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): verify claimed PR base ancestry ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): synchronize main and target major two (&#35;336) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): bind hosted writes to verified authority and exact receipts (&#35;311) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): verify captured history graph ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): harden M0 doctor evidence and validation ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): satisfy the trusted M0 lint gate ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): corroborate deterministic plan evidence ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(forge): enforce Source evidence and read contracts ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): retain migration originals in single-branch CI checkouts ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(proposal): preserve changelog layout and qualify the GitHub App (&#35;327) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): make M0 doctor evidence trustworthy ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(release): verify Git reads, published tags and original commit graphs ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(proposal): include complete changelog entries in bounded draft descriptions (&#35;312) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(proposal): verify workspace ownership and publish trees atomically ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(providers): verify native release plans and package offline validators ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): use protected transport and verify synchronized release landings ([#338](https://source.tanstack.com/@lhajoosten/rolling-release/pull/338), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): restore native pull access for protected jobs ([#339](https://source.tanstack.com/@lhajoosten/rolling-release/pull/339), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): pin the native pnpm runtime for offline validation ([#340](https://source.tanstack.com/@lhajoosten/rolling-release/pull/340), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): seed pnpm metadata under the offline validator configuration ([#341](https://source.tanstack.com/@lhajoosten/rolling-release/pull/341), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(proposal): fit complete changelog bullets within the release description ([#343](https://source.tanstack.com/@lhajoosten/rolling-release/pull/343), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- fix(source): refresh the verified release draft with a leased branch update ([#344](https://source.tanstack.com/@lhajoosten/rolling-release/pull/344), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

#### Documentation

- docs: document Rolling Release v1.3.3 ([#280](https://source.tanstack.com/@lhajoosten/rolling-release/pull/280), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs(preview): pin verified Rolling Release RC4 examples (&#35;318) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs(release): resolve the V2 preview conflict with main (&#35;328) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs: repair README table alignment regressed by &#35;280 ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs(preview): reconcile the stable and RC4 setup instructions ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs(release): align V2 preview with RC6 (&#35;331) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs(proposal): document hosted draft permissions and independent review (&#35;320) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs(preview): pin the published RC3 image and release examples (&#35;314) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs(release): pin Rolling Release RC5 preview examples (&#35;326) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs: document RC3 alongside stable instructions ([#315](https://source.tanstack.com/@lhajoosten/rolling-release/pull/315), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs: document the optional RC3 preview alongside stable v1.3.3 ([#315](https://source.tanstack.com/@lhajoosten/rolling-release/pull/315), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs: pin Rolling Release RC4 in public preview guide ([#319](https://source.tanstack.com/@lhajoosten/rolling-release/pull/319), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs: document Rolling Release RC5 preview ([#325](https://source.tanstack.com/@lhajoosten/rolling-release/pull/325), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs: document Rolling Release RC6 preview ([#330](https://source.tanstack.com/@lhajoosten/rolling-release/pull/330), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs: align the public preview guide with RC7 ([#334](https://source.tanstack.com/@lhajoosten/rolling-release/pull/334), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- docs(readme): guide maintainers through the V2 release workflow ([#345](https://source.tanstack.com/@lhajoosten/rolling-release/pull/345), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

#### Maintenance

- chore(release): prepare v2.0.0-rc.5 ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- refactor(release): share the verified original history traversal ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(release): prepare v2.0.0-rc.3 for proposal canaries ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- refactor(proposal): remove VersionFilesError handling from cargo, node, and python ecosystems ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(release): prepare v2.0.0-rc.2 for provider canaries ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(release): prepare v2.0.0-rc.6 (&#35;329) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(release): prepare v2.0.0-rc.7 (&#35;333) ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(deps): update upkeep.yaml for oxc dep grouping ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(ai): update agents.md ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(deps): update packages ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(release): prepare v2.0.0-rc.4 for proposal canaries ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(release): prepare v2.0.0-rc.1 for isolated canaries ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))
- chore(commits): require scoped conventional subjects on the v2 branch ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

**Breaking changes**:

- feat(release)!: generate verified Source App proposals from protected V2 plans ([#306](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), by [@lhajoosten](https://source.tanstack.com/@lhajoosten))

**Full changelog**: [v1.3.3...v2.0.0](https://source.tanstack.com/@lhajoosten/rolling-release/compare/v1.3.3...v2.0.0)

## v2.0.0-rc.7

- Verify the GitHub App identity, original squash message and landing before publishing. Reconstruct a sealed release from its original baseline and require the existing native records for replay.
- Verify Source App proposals and Azure Build Service authority. Store the Azure receipt separately in a versioned Universal Package.
- Reserve release downloads for distribution files. Keep release notes in Git and the release body, and keep review and receipt evidence with the provider or CI.

The isolated native canaries ran on earlier candidate revisions. Hosted writes require separately configured trusted controllers.

## v2.0.0-rc.6

Experimental prerelease for isolated canaries. V1.3.3 remains stable.

- Insert each release under the existing changelog title, ahead of prior releases. Use the `Release: vX.Y.Z - (YYYY-MM-DD)` heading and end the entry with a link to the native tag comparison.
- Summarize changes by category while keeping the complete change list and history. The same captured inputs reproduced identical proposals across GitHub, Source, and Azure Repos.
- Carry the protected GitHub App canary workflow into Source. The App opened the draft and reused it on replay. [#327](https://source.tanstack.com/@lhajoosten/rolling-release/pull/327)

## v2.0.0-rc.5

Experimental prerelease for isolated canaries. V1.3.3 remains stable.

- Drafts summarize changes by category and call out breaking changes. Full changelog entries, review requirements, and comparison links are preserved.
- An authorized host can select up to three highlights from verified changes. The proposal records the selection for repeatable output without another model request. The default uses no model. [#323](https://source.tanstack.com/@lhajoosten/rolling-release/pull/323)

## v2.0.0-rc.4

Experimental prerelease for isolated canaries. V1.3.3 remains stable. Keep production consumers on V1.3.3.

- Start the proposal with the version and date. Separate the summary, grouped changes and final tag comparison. Preserve the complete changelog and the 4,000-character PR limit.
- Link the native Source, GitHub or Azure Repos tag comparison after any truncation notice. The target tag resolves after publication.
- Add an optional standalone protected Source draft controller to the repository. It uses reviewed, pre-staged inputs. The image generates the proposal and does not approve, merge or publish it. Automated cross-provider writes remain unqualified.

## v2.0.0-rc.3

Experimental prerelease for isolated canaries. V1.3.3 remains the stable release. Keep production consumers on V1.3.3.

- Include the version range and generated changelog in the proposal description. Fit complete pull requests within 4,000 characters and link omitted entries to the proposal commit.
- Recheck protected main and writer authority before draft creation. Reject conflicting receipts during reconciliation.
- Hosted draft ownership, independent approval, publication and registry writes remain unqualified.

## v2.0.0-rc.2

Experimental prerelease for isolated canaries. V1.3.3 remains the stable release. Keep production consumers on V1.3.3.

- Plan releases from GitHub and Azure Repos using native repository, ref and commit evidence. Reject stale snapshots, missing originals and contradictory trees.
- Preserve verified Source commits with `capture-source` before a squash deletes the branch. Replay requires the independently reviewed receipt digest.
- Validate proposals offline in the Linux amd64 image with pinned npm, pnpm, Bun, uv, Poetry and Cargo tooling. Dependency data must be available offline.
- Hosted proposal and publication writes remain disabled pending provider qualification. RC2 does not authorize automatic publication or production migration.

## v2.0.0-rc.1

Experimental prerelease candidate for isolated canaries. V1.3.3 remains the stable release. Keep production consumers and stable aliases on V1.3.3.

- Inspect release readiness and legacy adoption with the read-only doctor and migration commands.
- Plan releases from verified Git objects and original commit subjects, and prepare transactional version and lockfile updates.
- Exercise immutable proposal, publication and image reconciliation with controlled evidence. Missing originals, uncertain authority and unsupported operations block the release.
- Hosted writers, self-release parity, registry immutability, consumer rollback and Azure Repos remain unqualified. Optional subject normalization stays off by default.

## v1.3.3

### 🐛 Fixes

- refresh stable release drafts safely ([#277](https://source.tanstack.com/@lhajoosten/rolling-release/pull/277)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- recover transient reads and verify updated squash landings ([#278](https://source.tanstack.com/@lhajoosten/rolling-release/pull/278)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

### 📚 Documentation

- refresh project banner ([#275](https://source.tanstack.com/@lhajoosten/rolling-release/pull/275)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- standardize Source repository governance ([#276](https://source.tanstack.com/@lhajoosten/rolling-release/pull/276)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

### 🔧 Internal maintenance

- share read-only image plans and release previews ([#274](https://source.tanstack.com/@lhajoosten/rolling-release/pull/274)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

## v1.3.2

### 🐛 Fixes

- resolve pinned Docker inputs through the Source cache ([#264](https://source.tanstack.com/@lhajoosten/rolling-release/pull/264)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- use job-local VFS storage for Docker builds ([#266](https://source.tanstack.com/@lhajoosten/rolling-release/pull/266)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- use scoped Docker Hub authentication for version pushes ([#267](https://source.tanstack.com/@lhajoosten/rolling-release/pull/267)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- check scoped Docker Hub authorization before building ([#269](https://source.tanstack.com/@lhajoosten/rolling-release/pull/269)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- separate protected image builds from Docker Hub delivery ([#270](https://source.tanstack.com/@lhajoosten/rolling-release/pull/270)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- publish verified release images with one command ([#271](https://source.tanstack.com/@lhajoosten/rolling-release/pull/271)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

### 📚 Documentation

- add verified architecture diagram ([#262](https://source.tanstack.com/@lhajoosten/rolling-release/pull/262)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- update the Rolling Release header for both providers ([#268](https://source.tanstack.com/@lhajoosten/rolling-release/pull/268)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- use a typed boolean for the release preview ([#273](https://source.tanstack.com/@lhajoosten/rolling-release/pull/273)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

### 🔧 Internal maintenance

- publish verified Docker Hub images after release merges ([#263](https://source.tanstack.com/@lhajoosten/rolling-release/pull/263)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- centralize release and image delivery in one workflow ([#272](https://source.tanstack.com/@lhajoosten/rolling-release/pull/272)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

## v1.3.1

### 🐛 Fixes

- publish reviewed release landings on protected main ([#258](https://source.tanstack.com/@lhajoosten/rolling-release/pull/258)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

### 🔧 Internal maintenance

- isolate release validation and enforce strict comparisons ([#259](https://source.tanstack.com/@lhajoosten/rolling-release/pull/259)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- prepare Docker Hub revision tags and image descriptions ([#261](https://source.tanstack.com/@lhajoosten/rolling-release/pull/261)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

## v1.3.0

### ✨ Features

- preview release plans and inspect exact landings ([#248](https://source.tanstack.com/@lhajoosten/rolling-release/pull/248)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- rehearse release proposals and protected publication ([#249](https://source.tanstack.com/@lhajoosten/rolling-release/pull/249)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- prepare native Source self-releases ([#252](https://source.tanstack.com/@lhajoosten/rolling-release/pull/252)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

### 🐛 Fixes

- diagnose and recover the approved private pilot release ([#250](https://source.tanstack.com/@lhajoosten/rolling-release/pull/250)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- publish verified private Source OCI images ([#251](https://source.tanstack.com/@lhajoosten/rolling-release/pull/251)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- create release drafts with Source CI credentials ([#253](https://source.tanstack.com/@lhajoosten/rolling-release/pull/253)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- confirm Source release drafts by number ([#255](https://source.tanstack.com/@lhajoosten/rolling-release/pull/255)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- verify Source squash heads through commit detail ([#256](https://source.tanstack.com/@lhajoosten/rolling-release/pull/256)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)
- verify refreshed proposals and exact picked installations ([#257](https://source.tanstack.com/@lhajoosten/rolling-release/pull/257)) by [@lhajoosten](https://source.tanstack.com/@lhajoosten)

### 🔧 Internal maintenance

- Update 2 packages in commitlint ([#246](https://source.tanstack.com/@lhajoosten/rolling-release/pull/246)) by [@up-keep-bot&#91;bot&#93;](https://source.tanstack.com/@up-keep-bot%5Bbot%5D)

## v1.2.0

### ✨ Features

- recover releases after a metadata-only history rewrite ([#244](https://github.com/lhajoosten/rolling-release/pull/244)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v1.1.1...v1.2.0](https://github.com/lhajoosten/rolling-release/compare/v1.1.1...v1.2.0)

## v1.1.1

### 🐛 Fixes

- resolve strict lint gate findings ([#241](https://github.com/lhajoosten/rolling-release/pull/241)) by [@lhajoosten](https://github.com/lhajoosten)

### 🔧 Internal maintenance

- Update @types/node from 26.6.6 to 26.6.12 ([#237](https://github.com/lhajoosten/rolling-release/pull/237)) by [@up-keep-bot&#91;bot&#93;](https://github.com/up-keep-bot%5Bbot%5D)
- pin upkeep v0.11.0 ([#238](https://github.com/lhajoosten/rolling-release/pull/238)) by [@lhajoosten](https://github.com/lhajoosten)
- enforce lint and configure dependency maintenance ([#239](https://github.com/lhajoosten/rolling-release/pull/239)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v1.1.0...v1.1.1](https://github.com/lhajoosten/rolling-release/compare/v1.1.0...v1.1.1)

## v1.1.0

### ✨ Features

- correct unambiguous PR titles with the release App ([#234](https://github.com/lhajoosten/rolling-release/pull/234)) by [@lhajoosten](https://github.com/lhajoosten)

### 🐛 Fixes

- recover interrupted release proposals ([#231](https://github.com/lhajoosten/rolling-release/pull/231)) by [@lhajoosten](https://github.com/lhajoosten)

### 📚 Documentation

- document App-only branch protection ([#232](https://github.com/lhajoosten/rolling-release/pull/232)) by [@lhajoosten](https://github.com/lhajoosten)

### 🔧 Internal maintenance

- pin Lint Gate v0.8.0 and report nesting and parameter counts ([#235](https://github.com/lhajoosten/rolling-release/pull/235)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v1.0.0...v1.1.0](https://github.com/lhajoosten/rolling-release/compare/v1.0.0...v1.1.0)

## v1.0.0

### ✨ Features

- request a major release through repository policy ([#226](https://github.com/lhajoosten/rolling-release/pull/226)) by [@lhajoosten](https://github.com/lhajoosten)

### 📚 Documentation

- pin consumer examples to a published release ([#225](https://github.com/lhajoosten/rolling-release/pull/225)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.13.0...v1.0.0](https://github.com/lhajoosten/rolling-release/compare/v0.13.0...v1.0.0)

## v0.13.0

### ✨ Features

- support version directories for Node, Python and Cargo ([#222](https://github.com/lhajoosten/rolling-release/pull/222)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.12.1...v0.13.0](https://github.com/lhajoosten/rolling-release/compare/v0.12.1...v0.13.0)

## v0.12.1

### 🐛 Fixes

- remove hosted GitHub App webhook ([#219](https://github.com/lhajoosten/rolling-release/pull/219)) by [@lhajoosten](https://github.com/lhajoosten)
- migrate bot secrets and publish lint checks ([#220](https://github.com/lhajoosten/rolling-release/pull/220)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.12.0...v0.12.1](https://github.com/lhajoosten/rolling-release/compare/v0.12.0...v0.12.1)

## v0.12.0

### ✨ Features

- run releases through a GitHub App webhook ([#216](https://github.com/lhajoosten/rolling-release/pull/216)) by [@lhajoosten](https://github.com/lhajoosten)

### 🔧 Internal maintenance

- verify webhook publication recovery ([#218](https://github.com/lhajoosten/rolling-release/pull/218)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.11.0...v0.12.0](https://github.com/lhajoosten/rolling-release/compare/v0.11.0...v0.12.0)

## v0.11.0

### ✨ Features

- validate scoped PR titles with the release planner ([#213](https://github.com/lhajoosten/rolling-release/pull/213)) by [@lhajoosten](https://github.com/lhajoosten)

### 🐛 Fixes

- verify earlier landings in overlapping merge histories ([#207](https://github.com/lhajoosten/rolling-release/pull/207)) by [@lhajoosten](https://github.com/lhajoosten)
- confirm timestamp-only updates without mixing snapshots ([#209](https://github.com/lhajoosten/rolling-release/pull/209)) by [@lhajoosten](https://github.com/lhajoosten)

### 🔧 Internal maintenance

- enforce strict checks with Lint Gate v0.5.0 ([#205](https://github.com/lhajoosten/rolling-release/pull/205)) by [@lhajoosten](https://github.com/lhajoosten)
- inventory dependencies with Upkeep v0.8.0 ([#211](https://github.com/lhajoosten/rolling-release/pull/211)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.10.2...v0.11.0](https://github.com/lhajoosten/rolling-release/compare/v0.10.2...v0.11.0)

## v0.10.2

### 🐛 Fixes

- support SHA-256 consumers and repository configuration ([#201](https://github.com/lhajoosten/rolling-release/pull/201)) by [@lhajoosten](https://github.com/lhajoosten)
- trigger the release cycle from protected main pushes ([#203](https://github.com/lhajoosten/rolling-release/pull/203)) by [@lhajoosten](https://github.com/lhajoosten)

### 🔧 Internal maintenance

- reduce annotated complexity and migrate configuration ([#202](https://github.com/lhajoosten/rolling-release/pull/202)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.10.1...v0.10.2](https://github.com/lhajoosten/rolling-release/compare/v0.10.1...v0.10.2)

## v0.10.1

### 🐛 Fixes

- accept CRLF in published release notes ([#199](https://github.com/lhajoosten/rolling-release/pull/199)) by [@lhajoosten](https://github.com/lhajoosten)

### 🔧 Internal maintenance

- pilot the released source scanner ([#198](https://github.com/lhajoosten/rolling-release/pull/198)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.10.0...v0.10.1](https://github.com/lhajoosten/rolling-release/compare/v0.10.0...v0.10.1)

## v0.10.0

### ✨ Features

- centralize release routing and rehearse publication ([#196](https://github.com/lhajoosten/rolling-release/pull/196)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.9.1...v0.10.0](https://github.com/lhajoosten/rolling-release/compare/v0.9.1...v0.10.0)

## v0.9.1

### 🐛 Fixes

- recover tagged publications and separate image scanning ([#193](https://github.com/lhajoosten/rolling-release/pull/193)) by [@lhajoosten](https://github.com/lhajoosten)

[Full changelog v0.9.0...v0.9.1](https://github.com/lhajoosten/rolling-release/compare/v0.9.0...v0.9.1)

## v0.9.0

### ✨ Features

- automate compatible consumer updates ([#181](https://github.com/lhajoosten/rolling-release/pull/181)) by [@lhajoosten](https://github.com/lhajoosten)
- **Breaking:** replace the PR-driven release cycle and add changelog backfill ([#188](https://github.com/lhajoosten/rolling-release/pull/188)) by [@lhajoosten](https://github.com/lhajoosten)

### 🐛 Fixes

- carry forward changes from the unpublished legacy release ([#189](https://github.com/lhajoosten/rolling-release/pull/189)) by [@lhajoosten](https://github.com/lhajoosten)
- recognize GitHub-signed release app commits ([#191](https://github.com/lhajoosten/rolling-release/pull/191)) by [@lhajoosten](https://github.com/lhajoosten)
- verify and recover refreshed release proposals ([#192](https://github.com/lhajoosten/rolling-release/pull/192)) by [@lhajoosten](https://github.com/lhajoosten)

### 📚 Documentation

- simplify Rolling Release setup and maintenance ([#184](https://github.com/lhajoosten/rolling-release/pull/184)) by [@lhajoosten](https://github.com/lhajoosten)

### 🛠️ Required actions

- Switch adopting repositories to the replacement callers in &#96;examples/&#96;, configure the release App and GHCR permissions, and preview before enabling automatic writes. ([#188](https://github.com/lhajoosten/rolling-release/pull/188))

[Full changelog v0.8.3...v0.9.0](https://github.com/lhajoosten/rolling-release/compare/v0.8.3...v0.9.0)

## v0.8.3 (2026-11-22)

### 🐛 Fixes

- Verify stacked squash continuations that end with a merge from the preceding branch&#46; ([#178](https://github.com/lhajoosten/rolling-release/pull/178)) by [&#64;lhajoosten](https://github.com/lhajoosten)

Full changelog: [v0&#46;8&#46;2&#8230;296fff8ec1c261d9198e7f84033bf542024ad930](https://github.com/lhajoosten/rolling-release/compare/v0.8.2...296fff8ec1c261d9198e7f84033bf542024ad930) (captured source).


## v0.8.2 (2026-11-22)

<details>
<summary>🔧 Internal maintenance</summary>

- Accept GitHub co&#45;author trailers in main&#45;push commit checks&#46; ([#175](https://github.com/lhajoosten/rolling-release/pull/175)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Gate provider publication on Quality for the reviewed main landing&#46; ([#177](https://github.com/lhajoosten/rolling-release/pull/177)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0&#46;8&#46;1&#8230;3abee28442d74742deada6b8bc0bff8784151353](https://github.com/lhajoosten/rolling-release/compare/v0.8.1...3abee28442d74742deada6b8bc0bff8784151353) (captured source).


## v0.8.1 (2026-11-22)

### 🐛 Fixes

- Install reviewed preview history with the current release runtime&#46; ([#174](https://github.com/lhajoosten/rolling-release/pull/174)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 👷 Continuous integration

- Adopt the v2 release policy in Rolling Release and make the verified v0&#46;8&#46;0 writer available to callers&#46; ([#172](https://github.com/lhajoosten/rolling-release/pull/172)) by [&#64;lhajoosten](https://github.com/lhajoosten)

Full changelog: [v0&#46;8&#46;0&#8230;f74198ff778b132dddc5a6440f230fd6b5be8ce8](https://github.com/lhajoosten/rolling-release/compare/v0.8.0...f74198ff778b132dddc5a6440f230fd6b5be8ce8) (captured source).


## v0.8.0 (2026-11-22)

### ✨ Features

- Add a release policy that proposes patches for build&#44; chore&#44; CI&#44; and refactor pull requests&#46; ([#170](https://github.com/lhajoosten/rolling-release/pull/170)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 👷 Continuous integration

- Use the v0&#46;7&#46;0 writer in the shared Rolling Release workflow&#46; ([#169](https://github.com/lhajoosten/rolling-release/pull/169)) by [&#64;lhajoosten](https://github.com/lhajoosten)

Full changelog: [v0&#46;7&#46;0&#8230;930182ada24f1429a3de69fa2eb31eb6bc265520](https://github.com/lhajoosten/rolling-release/compare/v0.7.0...930182ada24f1429a3de69fa2eb31eb6bc265520) (captured source).


## v0.7.0 (2026-11-22)

### ✨ Features

- Configure version bumps and start a reviewed new release series&#46; ([#167](https://github.com/lhajoosten/rolling-release/pull/167)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 🐛 Fixes

- Include verified stacked pull requests that land as separate squash commits&#46; ([#168](https://github.com/lhajoosten/rolling-release/pull/168)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 🛠️ Required actions

- Coordinate the remaining self&#45;release and consumer workflow updates before renaming the provider repository&#46; ([#157](https://github.com/lhajoosten/rolling-release/pull/157))

<details>
<summary>🔧 Internal maintenance</summary>

- Pilot duration&#45;weighted sharding for the Node coverage suite&#46; ([#148](https://github.com/lhajoosten/rolling-release/pull/148)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Run the full behavioral suite as four required Quality shards&#46; ([#149](https://github.com/lhajoosten/rolling-release/pull/149)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Control container vulnerability scanning with a repository Actions variable&#46; ([#154](https://github.com/lhajoosten/rolling-release/pull/154)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Run read&#45;only release rehearsals with the latest stable CLI and gate the separate publisher with configuration&#46; ([#156](https://github.com/lhajoosten/rolling-release/pull/156)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Prepare provider identity checks for the planned repository slug change&#46; ([#157](https://github.com/lhajoosten/rolling-release/pull/157)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Pilot source complexity and duplication reporting in the Quality workflow&#46; ([#158](https://github.com/lhajoosten/rolling-release/pull/158)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Preserve historical release proposal replay across the provider rename&#46; ([#159](https://github.com/lhajoosten/rolling-release/pull/159)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Adopt the canonical Rolling Release repository and workflow names&#46; ([#160](https://github.com/lhajoosten/rolling-release/pull/160)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Allow a reviewed CI subject for a pinned merged commit&#46; ([#161](https://github.com/lhajoosten/rolling-release/pull/161)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Consolidate release proposal replay with PR metadata&#46; ([#163](https://github.com/lhajoosten/rolling-release/pull/163)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Pilot a single&#45;pin release workflow for a consumer&#46; ([#164](https://github.com/lhajoosten/rolling-release/pull/164)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Make historical replay inputs optional in the public workflow&#46; ([#165](https://github.com/lhajoosten/rolling-release/pull/165)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Accept GitHub squash subjects copied from scoped PR titles&#46; ([#166](https://github.com/lhajoosten/rolling-release/pull/166)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0&#46;6&#46;0&#8230;2f227e33be894eee14a35b7090b9a65ff546d9f8](https://github.com/lhajoosten/rolling-release/compare/v0.6.0...2f227e33be894eee14a35b7090b9a65ff546d9f8) (captured source).


## v0.6.0 (2026-11-21)

### ✨ Features

- Keep the root uv lock entry in sync with the Python release version&#46; ([#129](https://github.com/lhajoosten/release-log/pull/129)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Synchronize npm root version mirrors during release preparation&#46; ([#130](https://github.com/lhajoosten/release-log/pull/130)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add a read&#45;only preflight for first&#45;time Release Log setup&#46; ([#133](https://github.com/lhajoosten/release-log/pull/133)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Generate offline Markdown release notes from captured release evidence&#46; ([#135](https://github.com/lhajoosten/release-log/pull/135)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add a pinned pre&#45;merge metadata check and read&#45;only onboarding verification for rolling&#45;release consumers&#46; ([#138](https://github.com/lhajoosten/release-log/pull/138)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 🐛 Fixes

- Support verified shared PR landings in first&#45;release changelogs&#46; ([#143](https://github.com/lhajoosten/release-log/pull/143)) by [&#64;lhajoosten](https://github.com/lhajoosten)

<details>
<summary>🔧 Internal maintenance</summary>

- Verify Bun locked installs after root&#45;only releases&#46; ([#132](https://github.com/lhajoosten/release-log/pull/132)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Verify Poetry lock freshness after static Python version bumps&#46; ([#134](https://github.com/lhajoosten/release-log/pull/134)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Queue reviewed internal release candidates and publish them after the container gate passes&#46; ([#139](https://github.com/lhajoosten/release-log/pull/139)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Enforce ownership of AI SDK dependencies in the text&#45;generation wrapper&#46; ([#144](https://github.com/lhajoosten/release-log/pull/144)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Register the reviewed producer that generated the v0&#46;6&#46;0 proposal&#46; ([#145](https://github.com/lhajoosten/release-log/pull/145)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Replay generated release proposals with reviewed runtimes before merge&#46; ([#147](https://github.com/lhajoosten/release-log/pull/147)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0&#46;5&#46;2&#8230;fd2d2f1d4d7bfea7640152c5594122f0a1b348ee](https://github.com/lhajoosten/release-log/compare/v0.5.2...fd2d2f1d4d7bfea7640152c5594122f0a1b348ee) (captured source).


## v0.5.2 (2026-11-21)

### 🐛 Fixes

- Allow exact&#44; reviewed message repairs for commits that have already merged&#46; ([#123](https://github.com/lhajoosten/release-log/pull/123)) by [&#64;lhajoosten](https://github.com/lhajoosten)

Full changelog: [v0&#46;5&#46;1&#8230;cc0161772f51b637cad637a6d4f4a0447c1e3a5e](https://github.com/lhajoosten/release-log/compare/v0.5.1...cc0161772f51b637cad637a6d4f4a0447c1e3a5e) (captured source).


## v0.5.1 (2026-11-21)

### 🐛 Fixes

- Support verified stacked pull requests in tagged release cycles&#46; ([#120](https://github.com/lhajoosten/release-log/pull/120)) by [&#64;lhajoosten](https://github.com/lhajoosten)

<details>
<summary>🔧 Internal maintenance</summary>

- Reuse verified release evidence during proposal preparation and enforce TypeScript architecture boundaries&#46; ([#108](https://github.com/lhajoosten/release-log/pull/108)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Separate publication planning from registry observation and GitHub writes&#46; ([#110](https://github.com/lhajoosten/release-log/pull/110)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Separate snapshot capture and replay behind the existing producer entry point&#46; ([#113](https://github.com/lhajoosten/release-log/pull/113)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Separate proposal history verification and guarded writes within the proposal lifecycle&#46; ([#114](https://github.com/lhajoosten/release-log/pull/114)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Move release cycle selection and tag reconciliation into capability directories&#46; ([#115](https://github.com/lhajoosten/release-log/pull/115)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Separate approval evidence decoding from review capture&#44; verification&#44; and exclusion auditing&#46; ([#116](https://github.com/lhajoosten/release-log/pull/116)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Give plan and render typed command handlers and a shared versioned input decoder&#46; ([#117](https://github.com/lhajoosten/release-log/pull/117)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Activate the reviewed stacked&#45;landing collector in the rolling release workflow&#46; ([#121](https://github.com/lhajoosten/release-log/pull/121)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0&#46;5&#46;0&#8230;c93ca47226d8aaadbdb2b94b0bfd02585f7fe896](https://github.com/lhajoosten/release-log/compare/v0.5.0...c93ca47226d8aaadbdb2b94b0bfd02585f7fe896) (captured source).


## v0.5.0 (2026-11-20)

### ✨ Features

- Preview the pending changelog in release pull requests&#46; ([#104](https://github.com/lhajoosten/release-log/pull/104)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 🐛 Fixes

- Accept conventional commits with or without scopes during ordinary release validation&#46; ([#106](https://github.com/lhajoosten/release-log/pull/106)) by [&#64;lhajoosten](https://github.com/lhajoosten)

<details>
<summary>🔧 Internal maintenance</summary>

- Skip redundant CI builds on generated release proposals&#46; ([#105](https://github.com/lhajoosten/release-log/pull/105)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Skip redundant container scans and documentation deploys&#46; ([#107](https://github.com/lhajoosten/release-log/pull/107)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Make fast behavioral tests the default and reduce repeated setup in Git and CLI integration tests&#46; ([#112](https://github.com/lhajoosten/release-log/pull/112)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0&#46;4&#46;1&#8230;8ca6913f2ca04fd96976b7c88588e417e13c5d57](https://github.com/lhajoosten/release-log/compare/v0.4.1...8ca6913f2ca04fd96976b7c88588e417e13c5d57) (captured source).


## v0.4.1 (2026-11-19)

### 🐛 Fixes

- Recognize stacked pull requests during initial release adoption&#46; ([#94](https://github.com/lhajoosten/release-log/pull/94)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Update the release&#45;log container to Node&#46;js 26&#46;13&#46;1&#46; ([#95](https://github.com/lhajoosten/release-log/pull/95)) by [&#64;lhajoosten](https://github.com/lhajoosten)

<details>
<summary>🔧 Internal maintenance</summary>

- Document a proposed release candidate and stable promotion policy&#46; ([#97](https://github.com/lhajoosten/release-log/pull/97)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Propose a versioned JSON export contract for reviewed releases&#46; ([#98](https://github.com/lhajoosten/release-log/pull/98)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Record the owner&#8217;s closure of adoption issue &#35;26&#46; ([#99](https://github.com/lhajoosten/release-log/pull/99)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Wait for the exact main&#45;push Quality result before proposing a release&#45;log self&#45;upgrade&#46; ([#100](https://github.com/lhajoosten/release-log/pull/100)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Propose the first deterministic release notes contract&#46; ([#101](https://github.com/lhajoosten/release-log/pull/101)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0&#46;4&#46;0&#8230;9e1659722e0c5e3dd1a216343ea9763ce461c5b0](https://github.com/lhajoosten/release-log/compare/v0.4.0...9e1659722e0c5e3dd1a216343ea9763ce461c5b0) (captured source).


## v0.4.0 (2026-11-18)

### ✨ Features

- Support release proposals for standalone Cargo packages and workspaces with a shared version&#46; ([#91](https://github.com/lhajoosten/release-log/pull/91)) by [&#64;lhajoosten](https://github.com/lhajoosten)

<details>
<summary>🔧 Internal maintenance</summary>

- Activate the rolling release controller after the v0&#46;3&#46;0 recovery&#46; ([#89](https://github.com/lhajoosten/release-log/pull/89)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0&#46;3&#46;0&#8230;ca768fafc464465e9bbd768766b51ce320f7f7e4](https://github.com/lhajoosten/release-log/compare/v0.3.0...ca768fafc464465e9bbd768766b51ce320f7f7e4) (captured source).


## v0.3.0 (recovery candidate)

### ✨ Features

- Add capture timestamps&#44; contributor credits&#44; section emojis and full comparison links to changelogs&#44; plus an optional command to enrich existing releases with recorded tag&#45;date fallbacks&#46; ([#81](https://github.com/lhajoosten/release-log/pull/81)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add optional text generation through explicitly configured AI providers&#46; ([#82](https://github.com/lhajoosten/release-log/pull/82)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Support release PR tool upgrades and GitHub Release publication&#46; ([#84](https://github.com/lhajoosten/release-log/pull/84)) by [&#64;lhajoosten](https://github.com/lhajoosten)

- Format historical release notes consistently and publish the verified stable container manifest under the latest alias. ([#87](https://github.com/lhajoosten/release-log/pull/87))

### 🐛 Fixes

- Recover rolling releases after a stale proposal lands, and use the patched OpenSSL packages in the container. ([#88](https://github.com/lhajoosten/release-log/pull/88))

### 📚 Documentation

- Document the published CLI and current release operations&#46; ([#74](https://github.com/lhajoosten/release-log/pull/74)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 🛠️ Required actions

- Enable the trusted configuration options through the documented reviewed bootstrap and retain the required producer runtimes and App permissions&#46; ([#84](https://github.com/lhajoosten/release-log/pull/84))

<details>
<summary>🔧 Internal maintenance</summary>

- Record worker findings and owner&#45;requested issue closures&#46; ([#79](https://github.com/lhajoosten/release-log/pull/79)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Keep release lifecycle fixtures compatible with package version bumps&#46; ([#85](https://github.com/lhajoosten/release-log/pull/85)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Activate the reviewed release controller with trusted legacy replay and GitHub Release publication&#46; ([#86](https://github.com/lhajoosten/release-log/pull/86)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0.2.1…v0.3.0](https://github.com/lhajoosten/release-log/compare/v0.2.1...v0.3.0)

## v0.2.1 (2026-11-16)

### 🐛 Fixes

- Fix dependency installation for tagged container releases&#46; ([#72](https://github.com/lhajoosten/release-log/pull/72)) by [&#64;lhajoosten](https://github.com/lhajoosten)

Full changelog: [v0.2.0…v0.2.1](https://github.com/lhajoosten/release-log/compare/v0.2.0...v0.2.1)

## v0.2.0 (2026-11-15)

### ✨ Features

- Add GHCR container publication for stable version tags&#46; ([#68](https://github.com/lhajoosten/release-log/pull/68)) by [&#64;lhajoosten](https://github.com/lhajoosten)

<details>
<summary>🔧 Internal maintenance</summary>

- Correct operational documentation after the first live tag&#45;only release&#46; ([#66](https://github.com/lhajoosten/release-log/pull/66)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Document the verified rolling release lifecycle and matching&#45;tag retry&#46; ([#67](https://github.com/lhajoosten/release-log/pull/67)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Preserve generated release bytes and automatically format staged maintained files&#46; ([#70](https://github.com/lhajoosten/release-log/pull/70)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add a project header image to the README&#46; ([#71](https://github.com/lhajoosten/release-log/pull/71)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

<br>

Full changelog: [v0.1.0…v0.2.0](https://github.com/lhajoosten/release-log/compare/v0.1.0...v0.2.0)


## v0.1.0 (2026-11-15)

Initial release of the captured repository state.

> Historical entries predate onboarding and may lack current release metadata. Review their sources and breaking warnings; no missing impact or migration instructions are inferred.

### ✨ Features

- Support reviewed initial adoption without rewriting legacy repository metadata&#46; ([#41](https://github.com/lhajoosten/release-log/pull/41)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Configure detailed&#44; concise or one&#45;line changelog entries while retaining release safety instructions&#46; ([#44](https://github.com/lhajoosten/release-log/pull/44)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Inspect approved release publication state without creating tags&#44; Releases or artifacts ([#46](https://github.com/lhajoosten/release-log/pull/46)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add explicit&#45;write execution of approved GitHub tag&#44; Release and asset steps ([#50](https://github.com/lhajoosten/release-log/pull/50)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add opt&#45;in strict approval checks for native GitHub reviews and trusted workflow results ([#51](https://github.com/lhajoosten/release-log/pull/51)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add tag&#45;only reconciliation for manually merged release proposals&#46; ([#54](https://github.com/lhajoosten/release-log/pull/54)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Allow consumers to configure optional structured PR release context&#46; ([#59](https://github.com/lhajoosten/release-log/pull/59)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add a compact changelog layout with collapsed internal maintenance and visible safety information&#46; ([#64](https://github.com/lhajoosten/release-log/pull/64)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 📚 Documentation

- Add a GitHub Pages documentation site for release&#45;log&#46; ([#28](https://github.com/lhajoosten/release-log/pull/28)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 📜 Historical changes

- &#91;historical PR&#93; chore&#58; set up basic repository tooling ([#1](https://github.com/lhajoosten/release-log/pull/1)) by [&#64;lhajoosten](https://github.com/lhajoosten)
  - Historical context unavailable; review the linked source.
- &#91;historical PR&#93; feat&#58; validate conventional change metadata ([#2](https://github.com/lhajoosten/release-log/pull/2)) by [&#64;lhajoosten](https://github.com/lhajoosten)
  - Historical context unavailable; review the linked source.
- &#91;historical PR&#93; feat&#58; inspect exact Git tag ranges ([#3](https://github.com/lhajoosten/release-log/pull/3)) by [&#64;lhajoosten](https://github.com/lhajoosten)
  - Historical context unavailable; review the linked source.
- &#91;historical commit&#93; chore&#58; add MIT license and local ignore rules ([4d283a455871](https://github.com/lhajoosten/release-log/commit/4d283a455871973bc79b0088fc3d4aea1bac0a7b))
  - Historical context unavailable; review the linked source.

### 💥 Breaking changes

- retain historical commit&#45;only entries; snapshots and plans use schema version 2&#46; Recapture snapshots with the new tool and update plan readers&#59; version 1 data is not migrated automatically&#46; ([#40](https://github.com/lhajoosten/release-log/pull/40)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- snapshots and plans now use schema 3&#46; Recapture old inputs and configure a fixed schema&#45;2 onboarding record before initial collection&#46;; support initial repository adoption ([#41](https://github.com/lhajoosten/release-log/pull/41)) by [&#64;lhajoosten](https://github.com/lhajoosten)

### 🛠️ Required actions

- Use unscoped conventional commit subjects and scoped conventional PR titles&#46; Remove the scope from the final commit subject when squash merging&#46; ([#5](https://github.com/lhajoosten/release-log/pull/5)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Complete the v1 release context before merging PRs&#59; validate rollout before making the metadata check required&#46; ([#27](https://github.com/lhajoosten/release-log/pull/27)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Recapture version 1 snapshots with the new tool and update plan readers for schema version 2&#59; no automatic migration is performed&#46; ([#40](https://github.com/lhajoosten/release-log/pull/40)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Use schema&#45;2 configuration with fixed bootstrap baselineSha and onboardingSha for initial collection&#59; use the original pinned tool for old snapshots or explicitly recapture and review schema&#45;3 snapshots and plans&#46; ([#41](https://github.com/lhajoosten/release-log/pull/41)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Rerun verification rather than reuse cached verification IDs&#59; verification evidence now binds automation commit IDs and prior proposal heads must replay with compatible pinned configuration and tooling&#46; ([#43](https://github.com/lhajoosten/release-log/pull/43)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- When opting in or changing changelog&#46;verbosity&#44; recapture and review release inputs so proposal and approval identities use the selected format&#46; ([#44](https://github.com/lhajoosten/release-log/pull/44)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- To enable exclusions&#44; pin freshly recomputed verification IDs and supply independently trusted original approval authorities&#59; use a compatible tool for schema&#45;4 captures rather than relabeling schema&#45;3 inputs or reusing cached verification IDs&#46; ([#45](https://github.com/lhajoosten/release-log/pull/45)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Review the musl runtime and locked APK availability constraints before adopting the image&#59; arbitrary glibc&#45;dependent consumer binaries are not supported&#44; and private&#45;registry access remains unverified&#46; ([#48](https://github.com/lhajoosten/release-log/pull/48)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Review the pinned tool revision and configure the GitHub App and caller only under separate rollout approval&#46; ([#57](https://github.com/lhajoosten/release-log/pull/57)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Review the first eligible dry&#45;run result before authorizing live activation&#46; ([#58](https://github.com/lhajoosten/release-log/pull/58)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- When opting in&#44; use a compatible pinned tool&#44; align the trusted metadata gate policy with release configuration&#44; and capture a fresh reviewed snapshot&#46; ([#59](https://github.com/lhajoosten/release-log/pull/59)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Review the generated version&#44; changelog and captured inputs before manually merging each release PR&#46; ([#60](https://github.com/lhajoosten/release-log/pull/60)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Review the next automatic rolling&#45;release result and the generated proposal before manually merging a release PR&#46; ([#61](https://github.com/lhajoosten/release-log/pull/61)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Observe the refreshed release PR checks after merging this source correction&#44; then review its generated version&#44; changelog and captured inputs before release merge&#46; ([#63](https://github.com/lhajoosten/release-log/pull/63)) by [&#64;lhajoosten](https://github.com/lhajoosten)

<details>
<summary>🔧 Internal maintenance</summary>

- &#91;historical PR&#93; feat&#58; parse structured PR release context ([#4](https://github.com/lhajoosten/release-log/pull/4)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Fix post&#45;merge CI validation and distinguish commit and PR title formats&#46; ([#5](https://github.com/lhajoosten/release-log/pull/5)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Validate PR release metadata before merge&#46; ([#27](https://github.com/lhajoosten/release-log/pull/27)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Inspect pending release history from an explicit baseline to a captured commit&#46; ([#30](https://github.com/lhajoosten/release-log/pull/30)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Associate captured release commits with their merged GitHub PRs&#46; ([#31](https://github.com/lhajoosten/release-log/pull/31)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Capture validated release inputs and replay them offline&#46; ([#32](https://github.com/lhajoosten/release-log/pull/32)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Calculate deterministic release versions from validated snapshots&#46; ([#33](https://github.com/lhajoosten/release-log/pull/33)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Render deterministic changelog entries and replace the owned pending section&#46; ([#34](https://github.com/lhajoosten/release-log/pull/34)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Package deterministic release commands with Node and Python version&#45;file support&#46; ([#35](https://github.com/lhajoosten/release-log/pull/35)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add a manual read&#45;only release rehearsal for this repository&#46; ([#36](https://github.com/lhajoosten/release-log/pull/36)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add opt&#45;in creation and refresh of draft release proposals&#46; ([#37](https://github.com/lhajoosten/release-log/pull/37)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Verify independently recorded release proposals against their actual merged landings&#46; ([#38](https://github.com/lhajoosten/release-log/pull/38)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Build and test a local Linux container around the packaged release CLI&#46; ([#39](https://github.com/lhajoosten/release-log/pull/39)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Retain eligible unassociated historical commits during explicit bootstrap planning&#46; ([#40](https://github.com/lhajoosten/release-log/pull/40)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Capture exact reviewed proposal identities before merge and finalize records against a trusted merge outcome&#46; ([#42](https://github.com/lhajoosten/release-log/pull/42)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Verify generated proposal ancestry and audit exact automation&#45;only release footprints&#46; ([#43](https://github.com/lhajoosten/release-log/pull/43)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Apply independently pinned release&#45;automation verification during collection and offline replay&#46; ([#45](https://github.com/lhajoosten/release-log/pull/45)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Isolate commit checks from Git environment routing exported by linked&#45;worktree hooks&#46; ([#47](https://github.com/lhajoosten/release-log/pull/47)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Scan built container runtime packages and replace the vulnerable base with pinned Alpine packages&#46; ([#48](https://github.com/lhajoosten/release-log/pull/48)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Select a verified release boundary and report pending release tags&#46; ([#55](https://github.com/lhajoosten/release-log/pull/55)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Continue release proposals from verified tagged landings&#46; ([#56](https://github.com/lhajoosten/release-log/pull/56)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Connect rolling release proposals and exact&#45;landing version tags&#46; ([#57](https://github.com/lhajoosten/release-log/pull/57)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Add the source&#45;pinned rolling release dry&#45;run caller&#46; ([#58](https://github.com/lhajoosten/release-log/pull/58)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Enable the repository&#39;s live rolling release caller with the reviewed context&#45;policy implementation&#46; ([#60](https://github.com/lhajoosten/release-log/pull/60)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Handle GitHub&#39;s omitted final commit&#45;message newline during rolling release verification&#46; ([#61](https://github.com/lhajoosten/release-log/pull/61)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Allow CI to validate generated releases while preserving canonical snapshot bytes&#46; ([#63](https://github.com/lhajoosten/release-log/pull/63)) by [&#64;lhajoosten](https://github.com/lhajoosten)
- Record the package author&#39;s name and email&#46; ([#65](https://github.com/lhajoosten/release-log/pull/65)) by [&#64;lhajoosten](https://github.com/lhajoosten)

</details>

