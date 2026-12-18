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

## Live area probe

`node packages/site-context/scripts/live-smoke-france.mjs` uses the live adapter with an initially empty process cache. An Apple M5 Pro, macOS arm64, Node v24.22.3 run on 2026-12-16 produced the results below. Byte counts measure decoded response bodies. Each time includes request, decode and mesh construction. Warm cache hits still decode and mesh.

| Site | Cold requests and bytes | Cold | Warm requests and bytes | Warm | Building records and volumes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Marais, 260 m square | 2 / 389,251 B | 1,417 ms | 0 / 0 B | 11 ms | 200 / 196 |
| Vincennes, 800 m square | 5 / 2,601,802 B | 1,471 ms | 0 / 0 B | 40 ms | 1,627 / 1,404 |
| Central Paris, 2 km square | 13 / 7,331,195 B | 13,590 ms | 0 / 0 B | 210 ms | 4,243 / 4,014 |

The dense request splits the building area into nine windows, reads the project-centred window first and then reads the nearest window centres. The 12-page cap stopped the cold query with partial building coverage. The adapter deduplicated 146 rows shared by adjacent windows and retained the complete terrain. The warm replay returned the same feature identities and coverage with zero transfers. Before this change the same dense repeat made ten WFS requests and read 7,945,164 B in 7,542 ms. The previous dense cold sample took 7,392 ms. These are individual measurements with live network variability.

The session cache retains verified WFS response groups, including prefixes stopped by the deterministic page and footprint limits, and single WMS windows for five minutes. It is bounded by 16 entries and 16 MiB. Transport failures and inconsistent pages cannot populate the WFS cache. Each request admits at most one WMS window, twelve WFS pages, 60,000 accepted footprint vertices, 16 MiB of decoded response bodies and a 30 s transport deadline. The live cancellation test rejected after 28 ms with an abort scheduled at 25 ms.

Both endpoints returned HTTP 200 and `Access-Control-Allow-Origin: *` when sent `Origin: http://localhost:5173`. Provider calls omit credentials and referrer, disallow redirects and reject unexpected response types. Grid dimensions at most 256 × 256 bound WMS output. No HTTP range requests or proxy are needed. Dataset envelope admission applies to mainland France and its IGN69 frame. Obvious empty responses, transport failures and missing samples remain visible as gaps for the caller's baseline policy. See the [Géoplateforme fair-use limits](https://cartes.gouv.fr/aide/fr/guides-utilisateur/utiliser-les-services-de-la-geoplateforme/limites-d-usage/) and [BD TOPO building height specification](https://geoservices.ign.fr/sites/default/files/2025-08/DC_BDTOPO_3-5.pdf#page=78).
