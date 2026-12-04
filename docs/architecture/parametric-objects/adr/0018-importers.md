---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Importers: ETIM MC, IFC type recovery, host exchange contract

**Release:** v1.0 for ETIM MC reference definitions and the draft contract schema (M1b).
The final host exchange contract and IFC type recovery ship in M5, after v1.0.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

Content volume decides adoption. 77% of BIMobject downloads are Revit
([07](../research/07-ecosystem-runtime.md)). ETIM MC supplies parameter tables but no
geometry function ([05](../research/05-ifcx-ifc-parametrics.md)). In building services,
VDI 3805 and ISO 16757 already carry manufacturer catalogues with parametric geometry, and
CADENAS sells ETIM MC model generation ([plan](../plan.md#prior-art-and-incumbents)).
Proprietary content formats must never be parsed or written.

## Considered Options

* An open host exchange contract; host integrations live outside this repository
* A Revit add-in in this repository
* Parsing or writing `.rfa` / `.gsm` files

## Decision Outcome

Chosen option: "open host exchange contract".

* **ETIM MC**: reference definitions for high-volume MC classes, citing the bSDD dictionary
  `https://identifier.buildingsmart.org/uri/etim/etim-mc/2025` (status Preview). Three
  classes in M1b; which three is plan Q3.
* **ISO 16757** catalogue data is a candidate importer; it is not scheduled.
* **IFC type recovery** (M5): lift `IfcTypeProduct` with `IfcParameterizedProfileDef`
  content and repeated mapped geometry into definitions where the mapping is exact.
* **Host exchange contract**: a JSON document with a published schema and conformance cases.
  A draft schema is published at M1b; the final contract ships in M5. Host add-ins (Revit,
  Archicad) exist outside this repository; this standard defines only the contract they
  emit or consume.
  * Host to standard: inputs, formulas as text, type catalog rows, and baked geometry per
    type. ifc-lite turns this into a definition plus baked types.
  * Standard to host: a definition and values, which the host add-in instantiates natively
    through the host's public API.
  * **Formulas are untrusted input.** In both directions a formula is parsed by a bounded
    parser (the depth and size caps of [0026](0026-resource-limits.md)) into the typed AST
    of [0004](0004-expression-language.md); text outside the supported dialect is
    rejected. Towards the host, the contract carries the AST, not host syntax. A consumer
    builds host expressions from AST nodes through structured host API calls or a
    serializer that validates each node; formula text, literals and identifiers are never
    interpolated into a host expression.

No `.rfa`, `.gsm` or other proprietary file is parsed or written, ever. Grasshopper and Hypar
bridges are out of scope for v1.

### Consequences

* Good, because content becomes available once importers ship: ETIM MC definitions at
  M1b, host content once the contract (M5) and an external host add-in exist.
* Good, because the open repository carries no host-specific code.
* Bad, because until a host add-in instantiates definitions natively, a manufacturer still
  maintains native host content.
* Bad, because host formulas need a translation layer with documented rounding and unit
  differences. Geometry locked to reference planes has no formula to extract, so it arrives
  as baked types, not parametric content.

## Amendments

Round 1: the in-repo Revit add-in replaced by the open host exchange contract, per the
owner's instruction (R1-PRAC-5); writing RFA or GDL rejected; ETIM MC cited through bSDD.

Round 2: bounded formula parsing, never interpolated (R2-SEC-11); ISO 16757 as a candidate
importer (R2-STD-11); importers and the contract in M5.

Round 3 (R3-1, R3-7): release line; draft contract schema at M1b (R3-STR-6); the day-one content
claim replaced by when content arrives (R3-STR-11); incumbents named
(R3-STR-4); literals and identifiers also never interpolated (R3-SEC-11).
