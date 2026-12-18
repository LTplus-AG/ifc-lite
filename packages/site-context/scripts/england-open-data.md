# England open-data context

The terrain worker reads the full-resolution Environment Agency 2022 composite DTM from the Rebalance Earth COG collection on Source Cooperative. The native grid is EPSG:27700 with EPSG:5701 metre heights. It requests at most four 5 km cells per area, pins each asset with a strong ETag and accepts exact byte ranges only. Missing samples and failed tiles remain gaps. The server may revalidate identical ranges, so a repeat request can transfer bytes again.

OpenMap Local polygons are prepared from the official Ordnance Survey OpenData download. This adapter uses neither the Esri UK hosted reproduction nor a user-supplied upstream URL. Static tiles serve otherwise unchanged OS polygons, including hole rings and whole source aggregates. The geometry has no source building heights. The default combined snapshot attaches footprints to the DTM as planar geometry. The optional uniform height is an inferred preview for hosts able to enforce the snapshot's analysis denial.

## Prepare building coverage

1. Look up the pinned release at [OS OpenMap Local Downloads](https://api.os.uk/downloads/v1/products/OpenMapLocal/downloads?area=TQ). Download the ESRI Shapefile item for each OS region that covers the chosen prepared scope and verify its checksum. Use one release for a collection.
2. Extract every `*_Building` layer covering the scope. Export whole features using the original BNG CRS and select by intersection, with no clipping. The example scope below is covered by TQ alone.
3. Serve the generated directory at the viewer origin's `/context/os-openmap-local/`. Missing cells are gaps. Keep the directory versioned at the deployment level and swap a complete prepared release at once.

```sh
set -o pipefail
ogr2ogr -f GeoJSON london.geojson TQ_Building.shp \
  -spat 529000 178000 535000 182000 -lco RFC7946=NO -select ID
jq -c '.features[]' london.geojson | node \
  packages/site-context/scripts/prepare-england-building-tiles.mjs \
  static/context/os-openmap-local 2026-10 529000 178000 535000 182000
```

The script emits identified empty tiles as well. Supply all authoritative input layers covering the declared bounds so an empty result means there were no intersecting records. For a larger city, use adjacent scopes from the same release. Keep attribution alongside the prepared polygon data. Contains Ordnance Survey data © Crown copyright and database right 2026.

To exercise the canonical codec against real England data, run the root test task with the prepared static server:

```sh
IFC_LITE_LIVE_ENGLAND=1 IFC_LITE_LIVE_ENGLAND_URL=http://127.0.0.1:5209 \
  pnpm test --filter @ifc-lite/site-context --env-mode=loose --force
```
