---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Units are part of the type system

## Context and Problem Statement

Revit guesses units and authors write "multiply by 1 mm" to coerce them
([01](../research/01-revit-families.md)). IFCX has no units yet
([05](../research/05-ifcx-ifc-parametrics.md)).

## Considered Options

* Every quantity carries an ISO 80000 dimension; mismatches are load-time errors
* All lengths stored in metres, units as display metadata

## Decision Outcome

Chosen option: "dimensions in the type system". Literals carry units (`900 mm`). Adding
a length to an area is a type error. Values are normalised to SI internally; rounding to
display units is an authoring concern. Imperial input is accepted at the data level only.

### Consequences

* Good, because unit bugs fail at load, not on site.
* Good, because ETIM MC (mm and inch) maps without conversion code in definitions.
* Bad, because the language spec and both evaluators must implement dimension algebra.
