---
"@ifc-lite/create": minor
"@ifc-lite/sdk": minor
"@ifc-lite/cli": minor
---

Add AGS 4 ground investigation to IFC4X3 conversion (`parseAgs4`, `ags4ToIfc`, `IfcCreator.geotechnical()`, `bim.create.fromAgs4` / `bim.create.parseAgs4`, and `ifc-lite convert <file.ags>`). Reads AGS 4 boreholes (`LOCA`/`HDIA`), geological layers (`GEOL`), samples (`SAMP`), in-situ and lab tests (`ISPT`, `LNMC`, `LLPL`, `LDEN`, `TRIG`, `TRIT`, `GCHM`, `SCPT`, `IVAN`), water levels (`WSTG`, `WSTD`, `MONG`, `MOND`), and `UNIT`/`TYPE`/`ABBR` rows; writes IFC4X3 `IfcBorehole` and `IfcGeotechnicalStratum` entities with geometry, materials, property sets, base quantities, `IfcProjectedCRS` + `IfcMapConversion` georeferencing, spatial/aggregation links, explicit input limits, and complete unused-group reporting.
