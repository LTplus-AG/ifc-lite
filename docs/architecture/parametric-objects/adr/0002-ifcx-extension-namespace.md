---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Optional IFCX extension "ifcx-param" under the publisher prefix `ifclite::param::`

Decided in hillclimb rounds 1 and 2; awaiting owner review.

## Context and Problem Statement

Where does the standard live, who governs it, and what do its IFCX keys look like? IFCX is
alpha; its procedural geometry, units and override semantics are not settled. In public
issue #5, aothms describes IFCX as "reliability/explicit first", with room for "embedding
secondary schemas in the exchange where much richer parametric intent can be encoded". This
plan's own position, not a bSI one, is that parametrics fits best as an optional domain
extension ([research 05](../research/05-ifcx-ifc-parametrics.md)). Every ifcx.dev namespace matches its
publisher (`bsi::`, `usd::`, `nlsfb::`). The bSI reference validator rejects keys without a
schema, federates schemas last-wins per key, and loads `imports` over the network.

## Decision Drivers

* Do not block on, or block, IFCX core.
* Earn legitimacy with a second implementation before asking bSI to adopt.
* Readers that ignore the extension must still work.
* Files must pass the bSI reference validator without any fetch at load.

## Considered Options

* Extension published from ifc-lite under its own prefix, proposed to bSI after M5
* The `ifcx::param` prefix from day one
* Inside the bSI IFC5 process from day one
* Independent foundation and spec, IFCX as one carrier

## Decision Outcome

Chosen option: "extension from ifc-lite under its own prefix". The standard is called
"ifcx-param". Its IFCX keys use the publisher prefix `ifclite::param::` and are renamed on
bSI adoption by a published key-rename migration. The extension is optional: a reader that
ignores it sees normal IFCX with baked geometry.

Keys ([spec sketch](../spec-sketch.md#ifcx-carrier)):

* A definition id is `<dns-name>/<path>`. Its `definitionKey` is derived, never chosen:
  reversed DNS labels joined by `.`, then `::`, then the path segments joined by `.`
  (`example.org/windows/casement` gives `org.example::windows.casement`).
* Per-definition key families: `ifclite::param::value::<definitionKey>::<inputId>`,
  `ifclite::param::slot::<definitionKey>::<inputId>` and
  `ifclite::param::bind::<definitionKey>::<contextName>`.
* Fixed keys: `ifclite::param::ref`, `row`, `derived`, `baked`, `bakeProfile`,
  `definition`, `stale`.
* The **core schema**, published once by ifcx-param, covers the fixed keys. The
  **generated schema** covers one definition's value, slot and bind keys, with enum options
  as part of an input's type. Generated schemas are produced locally from the pinned
  definition and inlined in the file's `schemas`; the `imports` entry stays, with an
  `integrity` digest. Nothing in loading or evaluation fetches a schema.
* Values are plain SI numbers, booleans, strings, References and alpha Object/Array
  encodings, typed by the generated schema. Unit literals exist only in expression text and
  definition documents.

The post-alpha form (IFC5-development PR #105, open and unmerged; JSON Schema components)
is a follow-up.

### Consequences

* Good, because work can start now and adapt to IFCX changes behind one adapter.
* Good, because keys are scoped by a DNS name, so two publishers' `Width` inputs and their
  enum options never meet in the validator's last-wins federation.
* Good, because the bSI proposal (M6) arrives with a spec, a suite and two evaluators.
* Bad, because adoption means a key rename across existing files.
* Bad, because a DNS name in a definition id is a claim in v1, not a proof
  ([0027](0027-definition-resolution-and-trust.md)).

## Amendments

Round 1 (R1-1, R1-2, R1-3, R1-29): prefix changed from `ifcx::param` to `ifclite::param::`
(ruled on plan question O1); per-definition generated schema and value key shape added;
values stored as typed SI; issue #5 cited and the plan position labelled.

Round 2 (R2-4, R2-8): the self-assigned `key` slug is replaced by a `definitionKey` derived
from the id; `slot::` and `bind::` join the generated schema; the fixed keys get a core
schema; schemas are generated locally and inlined, the import kept with `integrity`, and
never fetched.
