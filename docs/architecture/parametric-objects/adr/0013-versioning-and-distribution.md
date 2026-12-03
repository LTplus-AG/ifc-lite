---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Exact versions and digests, explicit upgrades, static index

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

Revit copies content into each project with no link back; Onshape FeatureScript pins
library versions and old models evaluate forever; crates.io makes releases immutable with
yank instead of delete ([01](../research/01-revit-families.md),
[04](../research/04-catia-mcad-codecad.md), [07](../research/07-ecosystem-runtime.md)).
Manufacturers change prices and article numbers far more often than geometry.

## Considered Options

* Pin exact version + digest; explicit upgrade with migrations
* Pin and notify
* Float within a SemVer range

## Decision Outcome

Chosen option: "pin, explicit upgrade". Instances reference `id@version` plus a SHA-256
digest of the canonical definition document. Definition documents are standalone canonical
JSON files identified by digest; resolution and trust follow
[0027](0027-definition-resolution-and-trust.md). Definitions also pin the language version.

Variant tables may be separate data packages with their own version and digest. Columns
that do not affect geometry (article number, price) live there and never change the
definition digest.

Releases are immutable. Any change to output geometry for an existing flex case is a major
version, checked by replaying the previous version's flex cases. Upgrading runs declarative
migrations (rename, map value, default, drop, `renameRow`, `removeRow` with `mapTo`) and is
written as a new IFCX layer so the old result stays auditable.

A yank carries a reason class. A `security` or `safety` yank raises a blocking diagnostic
that needs an explicit override; other yanks still evaluate with a warning.

Distribution is a static HTTPS index; definitions can also travel embedded in IFCX files.
The standard defines no telemetry. Index hosts should publish their access-log policy;
organisations can mirror the index and use content-addressed caches. Signing arrives in
v1.1.

### Consequences

* Good, because geometry never changes on reload.
* Good, because a price update does not force a project-wide upgrade.
* Bad, because projects accumulate old versions; tooling must report outdated instances.
* Bad, because v1 has no authorship proof; [0027](0027-definition-resolution-and-trust.md)
  states what v1 trust means.

## Amendments

Round 1 ([hillclimb](../hillclimb.md)): catalog data packages and row migrations added
(practitioner finding 10); yank reason classes added (security finding 6); resolution and v1
trust moved to ADR 0027; no telemetry (security finding 9). Signing stays in v1.1; pulling it
into v1 was rejected.
