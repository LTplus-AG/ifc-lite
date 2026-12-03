---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Importers: ETIM MC, IFC type recovery, host exchange contract

Decided in hillclimb round 1; awaiting owner review.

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
  classes in M1b; which three is plan Q2.
* **IFC type recovery**: lift `IfcTypeProduct` with `IfcParameterizedProfileDef` content and
  repeated mapped geometry into definitions where the mapping is exact.
* **Host exchange contract**: a JSON document with a published schema and conformance cases.
  Host add-ins (Revit, Archicad) exist outside this repository; this standard defines only
  the contract they emit or consume.
  * Host to standard: inputs, formulas as text, type catalog rows, and baked geometry per
    type. ifc-lite turns this into a definition plus baked types.
  * Standard to host: a definition and values, which the host add-in instantiates natively
    through the host's public API.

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
(practitioner 5, first half). A writer that produces RFA or GDL files was rejected
(practitioner 5, second half). ETIM MC citation fixed to the bSDD dictionary (standards 13).
