---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Exact versions and digests, explicit upgrades, static index

**Release:** v1.0 for pins, data packages, migrations and yank reasons. The static index
and the upgrade tool ship in M5; signing ships with the distribution work (M5), after v1.0.

Decided in review rounds 1 to 3; awaiting owner review.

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

Chosen option: "pin, explicit upgrade". A definition id is `<dns-name>/<path>`
([0002](0002-ifcx-extension-namespace.md)). Instances reference `id@version` plus the
document digest, SHA-256 over the RFC 8785 bytes of the definition document, written
`sha256-<hex>`. An evaluator checks that the resolved document's `id` and `version` equal the
reference; resolution and trust follow [0027](0027-definition-resolution-and-trust.md).
Definitions also pin the language version.

`sourceHash` uses the evaluation digest, which leaves out labels, `ui`, messages,
descriptions, licence fields, migrations and flex cases at their schema-defined locations
([0024](0024-parameter-identity-labels-ui.md)). A release that changes only those members is
a new version with a new document digest. Repinning to it changes the instance's
`inputsHash`; that is a recheck trigger, and an evaluating writer that finds `sourceHash`
unchanged refreshes the stamp without re-meshing ([0008](0008-always-baked-geometry.md)).

Data packages have their own version and digest. A definition pins only packages its
evaluation reads (`lookup` columns). A catalog package (prices, article numbers, copied
properties) is pinned by the type node in `ifclite::param::catalog`, so a price or article
change repins type nodes and never changes a definition pin, `inputsHash` or `sourceHash`
([spec sketch](../spec-sketch.md#tables-and-data-packages)).

Releases are immutable as a versioning policy: an index never replaces the bytes of a
published version. Any change to output geometry for an existing flex case is a major
version, checked by replaying the previous version's flex cases. Upgrading runs declarative
migrations (rename, map value, default, drop, `renameRow`, `removeRow` with `mapTo`) and is
written as a new IFCX layer. The old result stays auditable for anyone who keeps the old
layer and its expected id.

A yank carries a reason class. A `security` or `safety` yank raises a blocking diagnostic
that needs an explicit override; other yanks still evaluate with a warning. Observed
denials stay in force across policy refreshes ([0027](0027-definition-resolution-and-trust.md)).
**Limit in v1.0:** a yank reaches an evaluator only through an index it can read. An offline
mirror or cache that predates a yank still serves the pinned bytes, and v1.0 cannot detect
that. Authenticated revocation snapshots arrive with signing in M5.

Distribution is a static HTTPS index (M5); definitions also travel embedded in IFCX files.
The standard defines no telemetry. Attribution travels inside the data instead: the
mandatory catalog fields `manufacturer` and `uri`, and `articleNumber` where the row has
one, survive export
([0015](0015-ifc4-export.md)). Index hosts should publish their access-log policy;
organisations can mirror the index and use content-addressed caches.

### Consequences

* Good, because stored geometry never changes on reload; an evaluating reader may
  re-evaluate in memory, but only the owning writer rewrites it.
* Good, because a price update or a translation fix does not force a project-wide upgrade.
* Bad, because projects accumulate old versions; tooling must report outdated instances.
* Bad, because v1.0 has no authorship proof and offline yanks can be missed;
  [0027](0027-definition-resolution-and-trust.md) states what v1.0 trust means.

## Amendments

Round 1 (R1-19, R1-23, R1-24): data packages and row migrations (R1-PRAC-10); yank reason
classes (R1-SEC-6); resolution and trust moved to ADR 0027; no telemetry (R1-SEC-9).

Round 2 (R2-3, R2-4): document digest for pins, evaluation digest for `sourceHash`
(R2-CON-2); id form; offline yank limit (R2-SEC-10).

Round 3 (R3-1, R3-2, R3-5, R3-6): release line; catalog packages pinned by the type node
(R3-CON-6); metadata-only repins refresh the stamp (R3-IMP-8); immutability stated as policy
(R3-SEC-15); sticky denials (R3-SEC-10); signing placed with M5.
