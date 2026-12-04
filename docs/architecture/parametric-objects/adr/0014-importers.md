---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Host exchange contract and ETIM MC reference definitions

**Release:** v1.0 for ETIM MC reference definitions and the draft contract schema (M1b).
The final host exchange contract ships in M5, after v1.0. Importer and command-line tools
are implementation plans, listed in the [implementation plan](../implementation.md#importers-and-cli-m1b).


## Context and Problem Statement

Most manufacturer content today is authored for proprietary design tools
([07](../research/07-ecosystem-runtime.md)). ETIM MC defines class reference drawings,
parameter conventions and applicable connection and clearance data, but no executable rule
that creates a product shape from those values ([05](../research/05-ifcx-ifc-parametrics.md)).
In building services, VDI 3805 and ISO 16757 already carry manufacturer catalogues with
parametric geometry ([08](../research/08-iso-16757-vdi-3805.md)). CADENAS is reported to
generate models from ETIM MC data (unverified). Proprietary content formats must never be parsed or
written.

## Considered Options

* An open host exchange contract; host integrations out of scope
* Host-specific integration code published with the standard
* Parsing or writing proprietary host content files

## Decision Outcome

Chosen option: "open host exchange contract".

* **Host exchange contract**: a JSON document with a published schema and conformance cases.
  A draft schema is published at M1b; the final contract ships in M5. Host integrations
  are out of scope; the standard defines only the open contract an integration would emit
  or consume.
  * Host to standard: inputs, formulas as text, type rows and baked geometry per type.
  * Standard to host: a definition and values.
  * **Formulas are untrusted input.** In both directions a formula would be parsed by a
    bounded parser (the [resource limits](0017-resource-limits.md)) into the typed AST of
    [0003](0003-expression-language-units-and-geometric-types.md), and text outside the
    supported dialect rejected. Towards the host the contract would carry the AST, and
    formula text, literals and identifiers would never be interpolated into a host
    expression. These are requirements; no parser implements them yet.
* **ETIM MC reference definitions** for MC classes in the bSDD dictionary
  `https://identifier.buildingsmart.org/uri/etim/etim-mc/2025` (status Preview), three in
  M1b. For a class with a reference definition that passes its flex cases, a proposed importer would map
  manufacturer values into that template. Access to a real feed and the mapping of its port
  codes, units and connection types remain open.
* **ISO 16757** catalogue data is a candidate source; no mapping is scheduled.

No proprietary host content file is parsed or written. Grasshopper and Hypar bridges are
out of scope for every v1.x release.

### Consequences

* An MC class gains product geometry only once its reference definition exists; row data
  alone does not produce a shape.
* The standard contains no host-specific code.
* Until a host integration instantiates definitions natively, a manufacturer still
  maintains native host content.
* Host formulas need translation with documented rounding and unit differences. Geometry
  locked to reference planes has no formula to extract, so it arrives as baked types.
