---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Units are part of the type system

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review. The original decision was accepted
on 2026-12-04; amendments are listed at the end.

## Context and Problem Statement

Revit guesses units and authors write "multiply by 1 mm" to coerce them
([01](../research/01-revit-families.md)). IFCX has no units yet
([05](../research/05-ifcx-ifc-parametrics.md)).

## Considered Options

* Every quantity carries an ISO 80000 dimension; mismatches are load-time errors
* All lengths stored in metres, units as display metadata

## Decision Outcome

Chosen option: "dimensions in the type system". Literals carry units (`900 mm`). Adding
a length to an area is a type error. Rounding to display units is an authoring concern.
Imperial input is accepted at the data level only: a definition or a value may be written
in inches or feet.

* **Dimension vector.** Integer exponents over the SI base units plus a separate angle
  base, so an angle is not dimensionless. `sqrt` is legal only when every exponent is even.
  `pow` takes an integer literal exponent. Affine units (°C, °F) are banned.
* **Literal values.** A literal's value is the binary64 nearest to the exact real
  `decimal × factor`. Factors are exact rationals for every unit except `deg`: `mm` =
  1/1000, `in` = 254/10000, `ft` = 3048/10000. The angle base is the radian; `deg` has the
  factor π/180, and `90 deg` is the correctly rounded double of π/2. The spec publishes the
  unit spellings (`m2`, `m²`, `m^2`) and the factor table (M0).
* **Storage.** IFCX value attributes hold SI numbers typed by the generated schema
  (`dataType: Real`, `quantityKind: Length`), as `bsi::ifc::prop::Height: 1.2` does
  ([0009](0009-types-instances-and-variant-tables.md)). Angles are stored in radians. Unit
  literals exist only in definition documents and expression text.
* **Evaluation** works in SI, angles in radians, with the pinned libm
  ([0006](0006-numeric-determinism.md)).
* **Steps.** A length step is checked on the shortest round-trip decimal of the stored
  double in exact rationals. An angle step is checked by the writer on the declared-unit
  decimal before conversion, since a radian double cannot be turned back into exact degrees.

### Consequences

* Good, because unit bugs fail at load, not on site.
* Good, because ETIM MC (mm and inch) maps without conversion code in definitions.
* Bad, because the language spec and both evaluators must implement dimension algebra.
* Bad, because `sin(180 deg)` is about 1.2e-16, not 0; exact quarter turns are not
  promised.

## Amendments

Round 1 (R1-3, R1-14): exact-rational literal factors, dimension vector with an angle base,
storage split, radians in IFCX.

Round 2 (R2-3): the angle base is the radian; the degree-native base is dropped. `deg`
literals are correctly rounded radian doubles. Angle steps are validated by the writer on
the declared-unit decimal. The round 1 open point on round-tripping `90 deg` is closed by
storing and evaluating the same radian double.

Round 3 (R3-1): release marked. No change of substance.
