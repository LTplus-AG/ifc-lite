---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# IFC2x3/IFC4 export: types, mapped items, parameter pset, definition reference

## Context and Problem Statement

Most of the industry reads IFC2x3 and IFC4. Every authoring tool today exports
parametric content as flat geometry and properties, losing intent
([01](../research/01-revit-families.md)).

## Considered Options

* Types + representation maps + parameter pset + definition reference
* Flat geometry only
* Embed the full definition in the IFC file

## Decision Outcome

Chosen option: "types + maps + pset + reference". Instances sharing a resolved
type-scoped value set lower to one `IfcTypeProduct` with `RepresentationMaps`; occurrences
use `IfcMappedItem` when their geometry matches the type, own geometry otherwise. Resolved
values go to a `Pset_IfcxParam` (name provisional) along with `id@version` and digest, so
an importer can reattach the definition. Voids become `IfcOpeningElement` +
`IfcRelVoidsElement`; ports become `IfcDistributionPort`.

### Consequences

* Good, because IFC4 readers get correct geometry, types and readable parameters.
* Bad, because formulas and tables do not travel in IFC4; the definition must be fetched
  by reference.
