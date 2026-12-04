---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Types and instances via `inherits`; one attribute per parameter; variant tables

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review. The original decision was accepted
on 2026-12-04; amendments are listed at the end.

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
`ifclite::param::ref`, `ifclite::param::catalog` and
`ifclite::param::value::<definitionKey>::<inputId>` keys
([0002](0002-ifcx-extension-namespace.md)). Occurrences inherit it through the edge named
after their class: drop `Ifc`, lower-case the first letter, append `Type` (`windowType`,
`sanitaryTerminalType`). They override single keys; other parties override through layers.
Inputs declare `scope: type | instance` (default `type`); an instance override of a
type-scoped input is a validation error. Detail is in the
[spec sketch](../spec-sketch.md#tables-and-data-packages).

* **Values** are typed by the generated schema: SI numbers, booleans, strings, enums,
  materials as Objects `{ref: <material node path>}` (the node is also inherited through
  `material`), slot values `{definition, digest, values}`, and structured values in alpha
  Object/Array encodings.
* **Input types are fixed per id**, enum options included. A change needs a new id and a
  `rename` migration.
* **Tables** have typed columns with role `input`, `property`, `article` or `lookup`, rows
  keyed by row id, and a table-level `keys` list giving the ordered lookup key columns.
* **Rows are authoring sugar.** Writing a row expands `input` columns to value keys,
  `property` columns to property keys and the `article` column to `articleNumber` on the
  type node, and records `ifclite::param::row`.
* **Data packages.** A definition pins only packages its evaluation reads (`lookup`
  columns) as `{package: "<id>@<version>", digest}`. A catalog table is declared as
  `{catalog: "<package id>", mustMatchRow?}`; the type node pins the exact version in
  `ifclite::param::catalog`, so a price or article change never changes a definition pin
  or any hash. Package migrations add `renameRow` and `removeRow → mapTo`.
* **Catalog fields.** `ifclite::param::catalog` carries `manufacturer` and `uri` from the
  definition and, for rows with an `article` column, `articleNumber`. They are mandatory,
  survive export ([0015](0015-ifc4-export.md)) and are attribution inside the data, not
  telemetry.
* **Reset to type.** Post-alpha a `DELETE` opinion; in alpha the authoring layer removes
  its own override.

### Consequences

* Good, because no new composition machinery is needed.
* Good, because tables are plain, diffable data, and catalog edits do not touch geometry
  hashes.
* Bad, because ifc-lite's `bake.ts` flattens `inherits` today and must keep it for
  `ifclite::param` content ([0008](0008-always-baked-geometry.md)).
* Bad, because ifc-lite recognises only architectural type classes today; MEP type edges
  such as `sanitaryTerminalType` do not resolve until M1a.

## Amendments

Round 1 (findings T1, T3, T11, T12, L14, P10, P12): value key shape and generated schema;
typed SI values; rows as sugar; reset to type; catalog data packages.

Round 2 (R2-4, R2-8): `definitionKey` derived from the id; enum options in the input type;
slot and structured value encodings; column roles.

Round 3 (R3-4, R3-5, R3-6): class-named type edge; materials as `{ref}` Objects; `keys`
list replaces per-column `key: true`; `article` role; catalog packages pinned by the type
node; mandatory catalog fields.
