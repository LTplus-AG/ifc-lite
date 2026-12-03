---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Types and instances via `inherits`; one attribute per parameter; variant tables

Decided in hillclimb round 1; awaiting owner review. The original decision was accepted
on 2026-12-04; round 1 amendments are listed at the end.

## Context and Problem Statement

Revit's type/instance split and type catalogs are the most valued part of families
([01](../research/01-revit-families.md)); ETIM MC shows most manufacturer content is one
generic definition plus a value table ([05](../research/05-ifcx-ifc-parametrics.md)).
IFCX composition replaces attribute values whole, so a single "all parameters" object
would block single-value overrides.

## Considered Options

* `inherits` for type → instance, one attribute key per parameter, tables in the definition
* One object-valued parameters attribute per node
* One IFCX node per table row

## Decision Outcome

Chosen option: "`inherits` + one key per parameter". A type node carries
`ifclite::param::ref` and `ifclite::param::value::<definitionKey>::<inputId>` keys;
occurrences inherit it and override single keys; other parties override through layers.
Inputs declare `scope: type | instance` (default `type`); an instance override of a
type-scoped input is a validation error. `mustMatchRow` restricts types to catalog rows.

### Consequences

* Good, because no new composition machinery is needed.
* Good, because tables are plain, diffable data, not sidecar text files.
* Bad, because ifc-lite's `bake.ts` flattens `inherits` today and must keep it for
  `ifclite::param` content ([0008](0008-always-baked-geometry.md#amendments)).

## Amendments

Round 1 (findings T1, T3, T11, T12, L14, P10, P12):

* **Key shape.** Each definition declares a short stable `key` slug. Value keys are
  `ifclite::param::value::<definitionKey>::<inputId>`. Each definition version publishes a
  generated IFCX schema file listing its value keys, and files that use it import it, so
  the bSI validator finds every key. An input id keeps its type across versions; a type
  change needs a new id and a `rename` migration. Post-alpha follow-up: one component
  attribute per definition once the JSON Schema form (`x-ifc5-id`) lands.
* **Values** are plain SI numbers, booleans and strings typed by that schema. Materials are
  paths to IFCX material nodes; slots are `id@version#digest` strings.
* **Rows are authoring sugar.** Writing a row expands it to explicit value keys on the type
  node and records `ifclite::param::row` for information. With `mustMatchRow` a validator
  checks the values match the row. Without it a project may author its own type node.
* **Reset to type.** Post-alpha: a `DELETE` opinion. In alpha, the authoring layer removes
  its own override (a `null` on a Real key fails schema validation).
* **Catalog data packages.** A table may be a separate data package with its own version
  and digest. Non-geometric columns (article number, price) live only in packages, so they
  never change the definition digest. Package migrations add `renameRow` and
  `removeRow → mapTo`.
* **Identity, labels, UI**: see [0024](0024-parameter-identity-labels-ui.md).
