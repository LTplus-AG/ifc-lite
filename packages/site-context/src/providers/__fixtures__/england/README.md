# Environment Agency London DTM samples

These GeoTIFFs are unresampled 32-bit crops of the Environment Agency's [2022 composite 1 m bare-earth DTM](https://environment.data.gov.uk/dataset/13787b9a-26a4-4775-8523-806d13af58fc). Eastings and northings are British National Grid metres (EPSG:27700). Heights are Ordnance Datum Newlyn metres (EPSG:5701). The GeoTIFFs declare the horizontal grid. The source metadata declares the vertical datum separately. Preserve that datum when the project declares matching ODN heights.

© Environment Agency copyright and/or database right 2022. All rights reserved. The individual source tile XML credits the Environment Agency copyright and/or database right 2020. Reused under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).

| Fixture | Defra survey tile | BNG pixel edges (W, S, E, N) | SHA-256 |
| --- | --- | --- | --- |
| `tower-thames.tif` | [TQ3080 / TQ38sw](https://environment.data.gov.uk/tiles/collections/survey/lidar_composite_dtm/2022/1/TQ3080) | 533725, 180375, 533757, 180407 | `7681140cea64c07065a86d6869676041160f3aefc6b4078085fcd615c989ff65` |
| `lambeth.tif` | [TQ3075 / TQ37nw](https://environment.data.gov.uk/tiles/collections/survey/lidar_composite_dtm/2022/1/TQ3075) | 530376, 178876, 530424, 178924 | `7f29998fc4562460ba12aa73089a9f5b561c1419492af3195c24dbe59a5fa7ff` |

After extracting the named source GeoTIFF, create an equivalent crop with `gdal_translate -projwin WEST NORTH EAST SOUTH -co COMPRESS=NONE source.tif crop.tif`. GDAL versions may differ in TIFF metadata bytes.

After building the site-context package and its dependencies, run the production window decoder with local bytes from the repository root:

```sh
node packages/site-context/scripts/replay-england-terrain.mjs \
  packages/site-context/src/providers/__fixtures__/england/tower-thames.tif \
  533725 180375 533757 180407
```

The replay implements no WCS service and makes no network calls. The live adapter issues one native WCS 2.0.1 trim per window, with no reprojection, server-side resampling, redirect or full-tile fallback. The WCS advertises a national grid extent. It can contain gaps. The separately published [survey index](https://environment.data.gov.uk/spatialdata/survey-index-files/ogc/features/v1/collections/LIDAR_Composite_1m_DTM_2022_extents) records the source survey footprints and dates.

The Tower crop crosses the north bank in the [Greater London Authority River Thames polygon](https://gis.london.gov.uk/arcgis/rest/services/apps/webmap_context_layer/MapServer/1). The polygon covers 714 of its 1,024 sample centres. Those values do not establish river depth, water level at a particular tide, or a bridge deck elevation. The 0.15 m RMSE reported by the Environment Agency describes the source surveys. It does not measure the error of a local placement.

`os-roupell.geojson` is an unresampled, unclipped selection of 12 polygons from the [OS Downloads API OpenMap Local TQ vector release](https://api.os.uk/downloads/v1/products/OpenMapLocal/downloads?area=TQ), version 2026-10, identified by archive MD5 `94c08ba6f3d9ce4a3b36339fc01b9334`. GDAL selected the source records intersecting BNG 531260, 180050, 531490, 180140 and retained only the OS ID attribute. One source polygon has an interior ring. Contains Ordnance Survey data © Crown copyright and database right 2026. The archive grants reuse under the Open Government Licence v3.0.
