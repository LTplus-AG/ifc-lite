---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Importers: ETIM MC, IFC type recovery, host exchange contract

Decided in hillclimb rounds 1 and 2; awaiting owner review.

## Context and Problem Statement

Content volume decides adoption. 77% of BIMobject downloads are Revit
([07](../research/07-ecosystem-runtime.md)). ETIM MC supplies parameter tables but no
geometry function ([05](../research/05-ifcx-ifc-parametrics.md)). Proprietary content formats
must never be parsed or written.

## Considered Options

* An open host exchange contract; host integrations live outside this repository
* A Revit add-in in this repository
* Parsing or writing `.rfa` / `.gsm` files

## Decision Outcome

Chosen option: "open host exchange contract".

* **ETIM MC**: reference definitions for high-volume MC classes, citing the bSDD dictionary
  `https://identifier.buildingsmart.org/uri/etim/etim-mc/2025` (status Preview). Three
  classes in M1b; which three is plan Q3.
* **ISO 16757** catalogue data (building services, parametric CSG geometry with ports) is
  a candidate importer; it is not scheduled ([plan](../plan.md#prior-art)).
* **IFC type recovery**: lift `IfcTypeProduct` with `IfcParameterizedProfileDef` content and
  repeated mapped geometry into definitions where the mapping is exact.
* **Host exchange contract**: a JSON document with a published schema and conformance cases.
  Host add-ins (Revit, Archicad) exist outside this repository; this standard defines only
  the contract they emit or consume.
  * Host to standard: inputs, formulas as text, type catalog rows, and baked geometry per
    type. ifc-lite turns this into a definition plus baked types.
  * Standard to host: a definition and values, which the host add-in instantiates natively
    through the host's public API.
  * **Formulas are untrusted input.** In both directions a formula is parsed by a bounded
    parser (the depth and size caps of [0026](0026-resource-limits.md)) into the typed AST
    of [0004](0004-expression-language.md); text outside the supported dialect is
    rejected. Towards the host, the contract carries the AST, not host syntax. A consumer
    builds host expressions from AST nodes through structured host API calls or a
    serializer that validates each node; formula text is never interpolated into a host
    expression.

No `.rfa`, `.gsm` or other proprietary file is parsed or written, ever. Grasshopper and Hypar
bridges are out of scope for v1.

### Consequences

* Good, because content exists on day one and any host can implement the contract.
* Good, because the open repository carries no host-specific code.
* Bad, because host formulas need a translation layer with documented rounding and unit
  differences. Geometry locked to reference planes has no formula to extract, so it arrives
  as baked types, not parametric content.

## Amendments

Round 1 ([hillclimb](../hillclimb.md)): the in-repo Revit add-in replaced by the open host
exchange contract, per the owner's instruction; the honest scope of host extraction stated
(R1-PRAC-5, first half). A writer that produces RFA or GDL files was rejected (R1-PRAC-5,
second half). ETIM MC citation fixed to the bSDD dictionary (R1-STD-13, R1-29).

Round 2: host formulas parsed to a typed AST by a bounded parser and never interpolated
into host expressions (R2-SEC-11); ISO 16757 named as a candidate importer (R2-STD-11);
ETIM class choice renumbered to plan Q3; importers and the contract ship in M5 (R2-10).
