---
"@ifc-lite/export": minor
---

GeoParquet footprints (`export_bos_with_footprints` in the `ifc-lite-export` crate): the `Footprint` column is now always a WKB MultiPolygon. An element with one outline becomes a MultiPolygon with one member, and the `geo` metadata lists `geometry_types: ["MultiPolygon"]`. Readers see a single geometry type: GDAL converts the table to GeoPackage without `-nlt PROMOTE_TO_MULTI` and without warnings. The shapes, `FootprintBbox` and the other columns are unchanged.
