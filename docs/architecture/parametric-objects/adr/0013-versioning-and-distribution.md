---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Exact versions and digests, explicit upgrades, static index

Decided in hillclimb rounds 1 and 2; awaiting owner review.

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
document digest, a SHA-256 over every canonical byte of the definition document. Definition
documents are standalone canonical JSON files identified by that digest; resolution and
trust follow [0027](0027-definition-resolution-and-trust.md). Definitions also pin the
language version.

`sourceHash` uses the evaluation digest, which leaves out labels, `ui`, messages,
descriptions, licence fields, migrations and flex cases
([0024](0024-parameter-identity-labels-ui.md)). A release that changes only those members
is a new version with a new document digest, and it does not make instances stale.

Variant tables may be separate data packages with their own version and digest. Columns
that do not affect geometry (article number, price) live there and never change the
definition digest or any `sourceHash`.

Releases are immutable. Any change to output geometry for an existing flex case is a major
version, checked by replaying the previous version's flex cases. Upgrading runs declarative
migrations (rename, map value, default, drop, `renameRow`, `removeRow` with `mapTo`) and is
written as a new IFCX layer so the old result stays auditable.

A yank carries a reason class. A `security` or `safety` yank raises a blocking diagnostic
that needs an explicit override; other yanks still evaluate with a warning. **Limit in v1:**
a yank reaches an evaluator only through an index it can read. An offline mirror or cache
that predates a yank still serves the pinned bytes, and v1 has no way to detect that.
Authenticated revocation snapshots with monotonic counters and expiry arrive with signing
in v1.1.

Distribution is a static HTTPS index; definitions can also travel embedded in IFCX files.
The standard defines no telemetry. Index hosts should publish their access-log policy;
organisations can mirror the index and use content-addressed caches. Signing arrives in
v1.1.

### Consequences

* Good, because stored geometry never changes on reload; an evaluating reader may
  re-evaluate in memory, but only the owning writer rewrites it.
* Good, because a price update or a translation fix does not force a project-wide upgrade.
* Bad, because projects accumulate old versions; tooling must report outdated instances.
* Bad, because v1 has no authorship proof and offline yanks can be missed;
  [0027](0027-definition-resolution-and-trust.md) states what v1 trust means.

## Amendments

Round 1 ([hillclimb](../hillclimb.md), R1-19, R1-23, R1-24): catalog data packages and row
migrations added (R1-PRAC-10); yank reason classes added (R1-SEC-6); resolution and v1
trust moved to ADR 0027; no telemetry (R1-SEC-9). Signing stays in v1.1; pulling it into v1
was rejected.

Round 2 (R2-3, R2-4): pins use the document digest and `sourceHash` the evaluation digest,
so metadata-only releases do not stale instances (R2-CON-2); definition id form stated;
the offline yank limitation stated, with revocation snapshots deferred to v1.1 (R2-SEC-10);
"geometry never changes on reload" narrowed to stored geometry (R2-CON-9).
