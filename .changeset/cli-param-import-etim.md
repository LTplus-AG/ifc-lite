---
"@ifc-lite/cli": minor
---

Add `ifc-lite param import-etim`, which turns the products of an ETIM xChange V2.0 file into the rows of a data package for a parametric definition (ifcx-param), with a copy of the reference definition for the maker and a report. A row with any fault is refused and never written in part. Readings that ETIM does not settle, such as which end of a valve is the inlet, are asked once and accepted with `--accept`. The licence and the output grant have no default. The importer has not been tested on real manufacturer data.
