---
status: accepted
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Importers: ETIM MC, IFC type recovery, Revit add-in

## Context and Problem Statement

Content volume decides adoption. 77% of BIMobject downloads are Revit
([07](../research/07-ecosystem-runtime.md)). ETIM MC supplies parameter tables but no
geometry function ([05](../research/05-ifcx-ifc-parametrics.md)).

## Decision Outcome

* **ETIM MC**: reference definitions for high-volume MC classes, so a manufacturer's ETIM
  data renders as parametric instances. Three classes in M1 (plan O2).
* **IFC type recovery**: lift `IfcTypeProduct` with `IfcParameterizedProfileDef` content
  and repeated mapped geometry into definitions where the mapping is exact.
* **Revit**: an add-in that reads families through the Revit API (parameters, formulas,
  type catalogs) and emits definitions plus baked geometry. No `.rfa` parsing, ever.

Grasshopper and Hypar bridges are out of scope for v1.

### Consequences

* Good, because content exists on day one.
* Bad, because Revit formulas need a translation layer with documented rounding and unit
  differences.
