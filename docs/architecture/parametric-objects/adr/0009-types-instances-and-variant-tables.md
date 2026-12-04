---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Types and instances via `inherits`; one attribute per parameter; variant tables

Decided in hillclimb rounds 1 and 2; awaiting owner review. The original decision was
accepted on 2026-12-04; amendments are listed at the end.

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
`ifclite::param::ref` and `ifclite::param::value::<definitionKey>::<inputId>` keys
([0002](0002-ifcx-extension-namespace.md)); occurrences inherit it and override single
keys; other parties override through layers. Inputs declare `scope: type | instance`
(default `type`); an instance override of a type-scoped input is a validation error.
`mustMatchRow` restricts types to catalog rows. Detail is in the
[spec sketch](../spec-sketch.md#ifcx-carrier).

* **Values** are typed by the generated schema: SI numbers, booleans, strings, enums,
  materials as References `{"ref": <path>}`, slot values `{definition, digest, values}`,
  and structured values (point, frame, path, layerSet) in alpha Object/Array encodings.
* **Input types are fixed per id**, enum options included. A change needs a new id and a
  `rename` migration.
* **Rows are authoring sugar.** Writing a row expands `input` columns to value keys and
  `property` columns to property keys on the type node, and records `ifclite::param::row`
  for information.
* **Tables** have typed columns with role `input`, `property` or `lookup`, rows keyed by
  row id, and `key: true` on lookup key columns. A table may be a separate data package
  pinned as `{package: "<id>@<version>", digest}`; property columns there never change the
  definition digest or any `sourceHash`. Package migrations add `renameRow` and
  `removeRow → mapTo`.
* **Reset to type.** Post-alpha a `DELETE` opinion; in alpha the authoring layer removes
  its own override.

### Consequences

* Good, because no new composition machinery is needed.
* Good, because tables are plain, diffable data, not sidecar text files.
* Bad, because ifc-lite's `bake.ts` flattens `inherits` today and must keep it for
  `ifclite::param` content ([0008](0008-always-baked-geometry.md)).

## Amendments

Round 1 (findings T1, T3, T11, T12, L14, P10, P12): value key shape and generated schema;
typed SI values; rows as sugar; reset to type; catalog data packages; identity, labels and
UI moved to [0024](0024-parameter-identity-labels-ui.md).

Round 2 (R2-4, R2-8): `definitionKey` derived from the id, no slug; enum options belong to
the input type; slot values are objects, materials are References, structured values get
encodings; table columns get roles and keys; property columns reach the type node.
