---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Importers: ETIM MC, IFC type recovery, host exchange contract

**Release:** v1.0 for ETIM MC reference definitions, the MC importer, the batch CLI and the
draft contract schema (M1b). The final host exchange contract and IFC type recovery ship
in M5, after v1.0.

**Awaiting owner ratification:** review added the ETIM MC importer and batch CLI to M1b and
bounded parsing of host formulas.

## Context and Problem Statement

Content volume decides adoption. 77% of BIMobject downloads are Revit
([07](../research/07-ecosystem-runtime.md)). ETIM MC supplies parameter tables and port
data but no geometry function ([05](../research/05-ifcx-ifc-parametrics.md)). In building
services, VDI 3805 and ISO 16757 already carry manufacturer catalogues with parametric
geometry, and CADENAS sells ETIM MC model generation. Proprietary content formats must
never be parsed or written.

## Considered Options

* ETIM MC importer plus an open host exchange contract; host integrations outside this
  repository
* A host add-in in this repository
* Parsing or writing proprietary host content files

## Decision Outcome

Chosen option: "ETIM MC importer and open host exchange contract".

* **ETIM MC reference definitions** for MC classes in the bSDD dictionary
  `https://identifier.buildingsmart.org/uri/etim/etim-mc/2025` (status Preview), three in
  M1b.
* **ETIM MC importer** (M1b): reads a manufacturer's MC data into a definition's
  classification, inputs, ports and a catalog package. The exchange format details have not
  been checked against a real MC export.
* **Batch CLI** (M1b): writes catalog rows and bakes them into IFCX type nodes without a
  viewer.
* **ISO 16757** catalogue data is a candidate importer; it is not scheduled.
* **IFC type recovery** (M5): lift `IfcTypeProduct` with `IfcParameterizedProfileDef`
  content and repeated mapped geometry into definitions where the mapping is exact.
* **Host exchange contract**: a JSON document with a published schema and conformance cases.
  A draft schema is published at M1b; the final contract ships in M5. Host add-ins exist
  outside this repository; the standard defines only the open contract they emit or
  consume.
  * Host to standard: inputs, formulas as text, type rows and baked geometry per type.
  * Standard to host: a definition and values.
  * **Formulas are untrusted input.** In both directions a formula is parsed by a bounded
    parser (the [resource limits](0017-resource-limits.md)) into the typed AST of
    [0003](0003-expression-language-units-and-geometric-types.md); text outside the
    supported dialect is rejected. Towards the host the contract carries the AST, and
    formula text, literals and identifiers are never interpolated into a host expression.

No proprietary host content file is parsed or written. Grasshopper and Hypar bridges are
out of scope for v1.

### Consequences

* Good, because MC data becomes parametric content at M1b without per-product authoring.
* Good, because the open repository carries no host-specific code.
* Bad, because until a host integration instantiates definitions natively, a manufacturer
  still maintains native host content.
* Bad, because host formulas need translation with documented rounding and unit
  differences. Geometry locked to reference planes has no formula to extract, so it arrives
  as baked types.
