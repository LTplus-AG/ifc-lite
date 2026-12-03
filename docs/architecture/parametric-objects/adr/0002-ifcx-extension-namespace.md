---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Optional IFCX extension "ifcx-param" under the publisher prefix `ifclite::param::`

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

Where does the standard live, who governs it, and what do its IFCX keys look like? IFCX is
alpha; its procedural geometry, units and override semantics are not settled. In public
issue #5, aothms describes IFCX as "reliability/explicit first", with room for "embedding
secondary schemas in the exchange where much richer parametric intent can be encoded". This
plan's own position, not a bSI one, is that parametrics fits best as an optional domain
extension ([research 05](../research/05-ifcx-ifc-parametrics.md)). Every ifcx.dev namespace matches its
publisher (`bsi::`, `usd::`, `nlsfb::`), and the bSI reference validator looks up each
attribute key exactly and rejects keys without a schema.

## Decision Drivers

* Do not block on, or block, IFCX core.
* Earn legitimacy with a second implementation before asking bSI to adopt.
* Readers that ignore the extension must still work.
* Files must pass the bSI reference validator.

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

Each definition declares a short, stable `key` slug and publishes a generated IFCX schema
file that lists its value keys. Files that use the definition import that schema. A value key
is `ifclite::param::value::<definitionKey>::<inputId>`. Values are plain SI numbers,
booleans or strings, typed by the generated schema; unit literals exist only in expression
text and definition documents. The post-alpha form (IFC5-development PR #105, JSON Schema
components) is a follow-up.

### Consequences

* Good, because work can start now and adapt to IFCX changes behind one adapter.
* Good, because two definitions that both have a `Width` input no longer collide in the
  validator's last-wins schema federation.
* Good, because the bSI proposal (M6) arrives with a spec, a suite and two evaluators.
* Bad, because adoption means a key rename across existing files.

## Amendments

Round 1 ([hillclimb](../hillclimb.md)): prefix changed from `ifcx::param` to
`ifclite::param::` (plan O1 closed); per-definition generated schema and value key shape
added; values stored as typed SI; the claim about "public IFC5 discussion" replaced by a
citation of issue #5 and a labelled plan position.
