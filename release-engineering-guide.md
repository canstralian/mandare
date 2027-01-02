# Release Engineering Guide

This guide describes the release process that exists in the repository. It deliberately does not describe signing, SBOM, provenance, or reproducible-build controls as if they were already implemented.

## Versioning

The package declares its version in `pyproject.toml`. The release workflow verifies that a pushed `vX.Y.Z` tag matches the installed package version before building.

Release candidates use tags such as `v0.3.0rc2` and are published as GitHub prereleases by the current workflow.

## Current release flow

The repository's `.github/workflows/release.yml` performs:

1. checkout;
2. locked development dependency installation;
3. tag/package version consistency check;
4. Ruff, mypy, pytest, and replay verification;
5. Python package build;
6. GitHub Release publication with generated release notes.

That is the current release automation. It is not a complete software-supply-chain attestation system.

## Current artefacts

The release workflow publishes the files produced by `python -m build`.

The repository does not currently claim that release artefacts are:

- cryptographically signed;
- accompanied by an SBOM;
- reproducibly rebuilt from independent environments;
- covered by a verified SLSA-style provenance chain.

Those are future hardening items.

## Release checklist

Before tagging:

```text
- [ ] Version in pyproject.toml is intentional
- [ ] Relevant tests and security checks are green
- [ ] Documentation reflects the intended release state
- [ ] Breaking changes are documented
- [ ] Persistence/replay compatibility has been considered
- [ ] Open specification reviews do not conflict with the release
- [ ] Release notes distinguish implemented controls from planned work
```

To publish, push the tag and let the workflow create the GitHub Release. Do not
create the release in the GitHub UI first. The `v0.1.1` and `v0.3.0rc1` runs
failed with `target_commitish cannot be changed when release is immutable`, and
those releases have no build artefacts attached. Whether the current release
action can attach files while immutable releases are enabled is `[UNVERIFIED]`.

After tagging, verify the exact GitHub Actions run and the resulting release assets. Do not infer a successful release from the existence of the workflow file alone.

## Rollback

For an application deployment, retain the previous known-good version and persistent-state backup before upgrading. Test the rollback path in the deployment environment rather than assuming package rollback also reverses state migrations.

### Crossing the hash-chain boundary

Versions after `0.3.0rc1` hash-chain `decisions.jsonl`. `0.3.0rc1` and earlier do
not, and will append unchained rows to a chained log. When a newer version next
reads that log, `GET /v1/audit` reports `verified: false` with a `broken_at`
index. That result is indistinguishable from tampering.

To roll back across this boundary:

1. stop the runtime;
2. archive the current data directory, which holds decisions made since the
   upgrade;
3. restore the data directory backed up before the upgrade;
4. start the older version. `0.3.0rc1` and earlier ignore `RIF_DATA_DIR` and use
   `data/` under the working directory.

Decisions made after the upgrade remain only in the archive. `0.3.0rc1` and
earlier also allow actions that no rule matches, so restrict access to the
runtime while it is rolled back.

If an older version has already written to a chained log, archive that log as it
is and continue from a backup. Do not edit rows to make verification pass.

RIF currently has local JSON/JSONL persistence and does not ship a general database migration framework. Any future schema migration must therefore define compatibility and recovery explicitly.

## Compatibility

At minimum, release review should consider:

- Python/runtime compatibility;
- HTTP API compatibility;
- CLI compatibility;
- persisted decision/posture format;
- replay semantics;
- policy configuration;
- specification contracts.

## Future release assurance

The enterprise release-hardening backlog should add:

1. SBOM generation and publication;
2. signed release artefacts;
3. verifiable build provenance;
4. reproducible-build checks;
5. documented cryptographic verification for consumers.

Until those controls exist and are verified, release documentation should remain conservative.
