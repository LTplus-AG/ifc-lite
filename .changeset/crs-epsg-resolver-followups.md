---
"@ifc-lite/wasm": patch
---

CityJSON and the GeoParquet footprints read three more `IfcProjectedCRS` forms. A UTM zone written only in `MapProjection` as `Universal Transverse Mercator zone 32N` now resolves like `UTM zone 32N` (EPSG:32632 with WGS 84). An `IfcWellKnownText` that repeats its own top-level identifier (`ID["EPSG",2056]` and `ID["EPSG",2056,9]`) gives that code instead of being refused; different identifiers are still refused.

When `MapProjection` and `MapZone` name different UTM zones (`UTM zone 33N` with `32N`), the CRS is now unresolved with a warning, where `MapZone` was taken before. A code spelled in `Name` still wins. A compound URN after other text in `Name` is still not read (other places may still state the code), and the warning now says why: the text may name an earlier CRS.
