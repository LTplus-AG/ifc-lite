---
"@ifc-lite/cli": minor
"@ifc-lite/geometry": minor
"@ifc-lite/wasm": minor
---

`ifc-lite export <file> --format geoparquet --out footprints.parquet` writes a GeoParquet 1.1
file: one row per entity with its plan footprint as WKB (`Footprint`) and `FootprintBbox`, in map
coordinates when the model's `IfcMapConversion` resolves to an EPSG CRS, else IFC world metres.
The CRS, or a warning saying why there is none, goes to stderr. A model with no footprint is
refused. The writer is the Rust BOS footprint exporter, now in the separate export payload
(`@ifc-lite/wasm/rhino`, `exportGeoParquet`) and exposed as `exportGeoParquet` in
`@ifc-lite/geometry`. That payload grows from 2.0 to 2.7 MB gzipped.
