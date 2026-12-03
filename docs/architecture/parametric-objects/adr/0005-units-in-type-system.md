---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Units are part of the type system

Decided in hillclimb round 1; awaiting owner review. The original decision was accepted
on 2026-12-04; round 1 amendments are listed at the end.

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
display units is an authoring concern. Imperial input is accepted at the data level only:
a definition or a value may be written in inches or feet, and is stored as SI.

### Consequences

* Good, because unit bugs fail at load, not on site.
* Good, because ETIM MC (mm and inch) maps without conversion code in definitions.
* Bad, because the language spec and both evaluators must implement dimension algebra.

## Amendments

Round 1 (findings L4, L6, T3, G15):

* **Exact literals.** A literal's value is the binary64 nearest to the exact rational
  `decimal × factor`. The spec publishes an exact rational factor per unit (`mm` = 1/1000,
  `in` = 254/10000, `ft` = 3048/10000, `deg` = 1 in the angle base) and a grammar of unit
  spellings (`m2`, `m²`, `m^2`). So `9 mm` is `0.009` and `12 in` is `0.3048`.
* **Dimension vector.** Integer exponents over the SI base units plus a separate angle
  base, so an angle is not dimensionless. `sqrt` is legal only when every exponent is
  even. `pow` takes an integer literal exponent. Affine units (°C, °F) are banned.
* **Storage split.** Unit literals exist only in definition documents and expression text.
  IFCX value attributes hold plain SI numbers typed by the generated schema
  (`dataType: Real`, `quantityKind: Length`), as `bsi::ifc::prop::Height: 1.2` does
  ([0009](0009-types-instances-and-variant-tables.md)).
* **Angles in IFCX** are stored in radians (SI). The evaluator converts to its degree base
  with the pinned libm, so the conversion is deterministic but a round-tripped `90 deg`
  input is not guaranteed to be exactly 90. Open point for round 2.
