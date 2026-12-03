---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Types and instances via `inherits`; one attribute per parameter; variant tables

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
`ifcx::param::ref` and `ifcx::param::value::<Name>` keys; occurrences inherit it and
override single keys; other parties override through layers. Inputs declare
`scope: type | instance`; an instance override of a type-scoped input is a validation
error. Tables are named rows inside the definition; `mustMatchRow` restricts instances to
catalog rows. Large manufacturer tables may live in a separate file referenced by digest.

### Consequences

* Good, because no new composition machinery is needed.
* Good, because tables are plain, diffable data, not sidecar text files.
* Bad, because ifc-lite's `bake.ts` drops `inherits` today and must keep it for
  `ifcx::param` content.
