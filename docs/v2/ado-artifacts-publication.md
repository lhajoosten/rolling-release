# Azure Repos release receipt adapter

The Azure publication adapter implements the existing release publication port without changing the shared GitHub landing contract. Use it only from the deterministic publication use case with its independent native authority port. That use case validates the exact reviewed proposal, landing commit, tree and ancestry before the tag stage and again before the release stage.

The tag stage is scoped to one organization, project GUID and repository GUID. It verifies the authenticated Azure DevOps connection identity against the configured project Build Service identity, checks the exact ref, then sends one create-only ref update with a zero `oldObjectId`. An exact existing target is a no-op. A different target conflicts. Every write is read back by the engine; a lost response is reconciled by observation and never retried blindly.

The release stage is a project-scoped Azure Artifacts Universal Package. Its package version is the stable release version without the leading `v`. The only package file is canonical `release-receipt.json`, bounded below 64 KiB. It includes the feed and package identity, repository identity, tag and target commit, proposal/release identity, idempotency key, rendered release notes, and a digest over the canonical receipt fields. A review section binds the proposal ID and exact landing OID to the notes digest. Native reviewer identities and the protected merge are checked by the authority port before each publication stage.

Observation first checks the exact feed, package name and immutable version, then downloads and compares the receipt. An identical existing package is reusable. A conflicting, malformed, deleted, or unreadable version blocks. Publication runs once and reads back the same version; the adapter has no package overwrite or delete operation. The Azure CLI receives the short-lived token only in its child environment. CLI config state is isolated in a temporary directory.

The production CLI remains fail-closed for Azure hosted writes until the protected Build Service job qualifies the complete path, including the native landing authority and tag rules. Tests use injected Azure responses and package storage; they do not publish a package.

CLI composition selects Azure publication only when the caller supplies the typed ADO
publication bundle: native publication adapter, Git corroboration port, and authority port.
The provider bundle builder requires the caller to supply both the native authority port and repository Git corroboration port. The CLI also checks the publication capability flags before invoking it. Missing authority or
immutable/consistent publication capabilities leaves the ADO writer blocked. The existing
Source composition remains the default for Source, and GitHub publication remains blocked.
