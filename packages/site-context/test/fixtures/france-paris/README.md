# Paris Marais IGN replay

The square from `653080,6861880` to `653340,6862140` covers part of the Marais near Place des Vosges. The two service responses were captured on 2026-12-16, and the fixtures preserve the original payloads. The live provider uses the same endpoints for any admitted mainland area.

| File | Source | Capture |
| --- | --- | --- |
| `buildings.json` | [IGN BD TOPO® Bâtiment WFS](https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:batiment&OUTPUTFORMAT=application/json&SRSNAME=EPSG:2154&BBOX=653080,6861880,653340,6862140,EPSG:2154&COUNT=500&SORTBY=cleabs) | 09:42:31 UTC. 200 features with 22 interior rings across 19 footprints. Four features have no declared height. |
| `terrain.bil` | [IGN RGE ALTI® bare-earth WMS](https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES&STYLES=&CRS=EPSG:2154&BBOX=653079,6861879,653341,6862141&WIDTH=131&HEIGHT=131&FORMAT=image%2Fx-bil%3Bbits%3D32) | 09:42:41 UTC. Row-major little-endian Float32, 131 × 131 at 2 m, rows north to south. Heights 33.608–36.657 m. The BBOX describes pixel edges. |
| `altimetry-control.json` | [IGN RGE ALTI® alticodage point service](https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json?lon=2.362301122%7C2.360515086%7C2.364087078&lat=48.856427086%7C48.857586710%7C48.855267435&delimiter=%7C&resource=ign_rge_alti_wld&zonly=false) | Separate point endpoint. WGS84 coordinates obtained independently with `cs2cs EPSG:2154 EPSG:4326 -f %.9f` at the centre, northwest and southeast grid nodes. |

Both datasets are published by IGN under the [Licence Ouverte / Open Licence 2.0](https://www.etalab.gouv.fr/licence-ouverte-open-licence/). Credit IGN, identify the dataset and preserve the date of its latest update when available. The WFS response timestamp is a retrieval observation. It does not pin a dataset edition. These are context data of varying acquisition dates and accuracy.

The building volumes retain the source plan rings and separate polygons. Their caps use a single level from the declared height to the highest gutter above the source minimum ground altitude. Source roof altitude extrema are retained as attributes. The caps represent approximate massing. Empty heights are surfaced as geometry-free records with their original plan rings.

The native frame is EPSG:2154 + EPSG:5720 with east/north/up axes and metre coordinates. The point service and the WMS use the same underlying terrain product. The comparison independently checks row direction, pixel-centre placement, endian order and vertical interpretation at three grid nodes. It does not establish absolute survey accuracy. When placing against an IFC, apply its authored map conversion in this same vertical datum. Converting ellipsoidal heights to IGN69 requires a validated vertical operation. [IGN datum guidance](https://geodesie.ign.fr/faq)

After building `@ifc-lite/site-context`, run this command from the workspace root to create a v2 context GLB using the production decoder with a local fetch adapter.

```sh
node packages/site-context/scripts/replay-france-paris.mjs /tmp/paris-ign-context.glb
```
