---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Exact versions and digests, explicit upgrades, static index

## Context and Problem Statement

Revit copies content into each project with no link back; Onshape FeatureScript pins
library versions and old models evaluate forever; crates.io makes releases immutable with
yank instead of delete ([01](../research/01-revit-families.md),
[04](../research/04-catia-mcad-codecad.md), [07](../research/07-ecosystem-runtime.md)).

## Considered Options

* Pin exact version + digest; explicit upgrade with migrations
* Pin and notify
* Float within a SemVer range

## Decision Outcome

Chosen option: "pin, explicit upgrade". Instances reference `id@version` plus a SHA-256
digest of the canonical definition. Definitions also pin the language version. Releases
are immutable; a yanked version still evaluates. Any change to output geometry for an
existing flex case is a major version, checked by replaying the previous version's flex
cases. Upgrading runs declarative migrations (rename, map value, default, drop) and is
written as a new IFCX layer so the old result stays auditable. Distribution is a static
HTTPS index; definitions can also travel embedded in IFCX files. Sigstore-style signing
arrives in v1.1.

### Consequences

* Good, because geometry never changes on reload.
* Bad, because projects accumulate old versions; tooling must report outdated instances.
