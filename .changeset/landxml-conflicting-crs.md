---
"@ifc-lite/wasm": major
"@ifc-lite/geometry": major
---

The LandXML terrain export (`exportLandXmlTerrain`) no longer merges terrains whose coordinate systems disagree. It used to write one `CoordinateSystem` whenever their `IfcProjectedCRS` had the same `Name`, `GeodeticDatum` and `VerticalDatum`, so two UTM zones under one name, or compound CRSs that differ only in their height code (`EPSG:2056+5728` and `EPSG:2056+5703` in `Description`), were written as one and one terrain landed in the wrong frame.

The declaration is now compared exactly on `Name`, `GeodeticDatum`, `VerticalDatum`, `MapProjection`, `MapZone`, and the IFC4X3 `IfcWellKnownText` (one terrain having one and the other none also counts). `MapUnit` is compared as the resolved unit, so an omitted `MapUnit` (which IFC reads as the project unit) and an explicit metre in a metre project still merge. `Description` is free text and counts only when both state a compound as their whole value (`EPSG:<h>+<v>`, `EPSG:<h>+EPSG:<v>` or the OGC compound URN) and the codes differ. Any difference refuses the export with `TERRAIN_REFUSED`, naming both terrains and the attribute. The error quotes both values, except when two WKT definitions differ: it then names the terrains but not the WKT text. A single terrain is written exactly as before.

**Migration:** a selection that exported before can now fail if its terrains' CRS declarations differ in any of those attributes. Export each terrain on its own (one `exportLandXmlTerrain` call per product id, or one per group of terrains with the same declaration). If the declarations mean the same CRS, make them identical in the IFC.
