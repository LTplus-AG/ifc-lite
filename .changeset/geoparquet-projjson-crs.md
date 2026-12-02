---
"@ifc-lite/wasm": minor
"@ifc-lite/cli": minor
---

The GeoParquet footprint export (`ifc-lite export --format geoparquet`, `@ifc-lite/wasm/geoparquet`, and the `.bos` `Entities.parquet`) writes the resolved EPSG CRS as full PROJJSON in `geo.columns.Footprint.crs`, so GDAL, DuckDB spatial and GeoPandas read the footprints in that CRS. It had always been `null`. Definitions are bundled for the UTM zones of WGS 84, ETRS89 and NAD83 and for 15 further projected CRSs (among them EPSG:2056, 21781, 27700, 28992, 32119, 2154 and 3857). A compound CRS, a non-metre map unit or a code without a bundled definition keeps `crs: null` (unknown), now with a warning; the code is still reported as before.
