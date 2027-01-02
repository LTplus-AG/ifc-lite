# Site Context

Site context shows terrain, neighbouring buildings and a 2D site plan around a
georeferenced model. In Switzerland it also shows cadastral parcels. In the viewer
it works worldwide. Some places have detailed public data. All
others use worldwide data with approximate heights.

!!! warning "Surroundings are not a survey"
    Terrain heights can differ from the project's by a metre or more, and building
    heights may be estimates. Use a survey for levels, boundaries and setting out.

This page starts with the viewer. The [command line](#from-the-cli) and
[TypeScript](#from-typescript) parts describe the same core for Swiss sites. It writes
one GLB in **EPSG:2056 (LV95)** with **LN02 (EPSG:5728)** heights, plus a JSON summary.
It reads **swissALTI3D** terrain and the cantonal cadastral web map for the parcel, with
its ÖREB extract link, through `@ifc-lite/geodata-ch`, and **swissBUILDINGS3D** buildings
from swisstopo's 3D Tiles through `@ifc-lite/tiles3d`.

## In the viewer

1. Open **View → Site**. If the model has no position yet, set one in the **Location**
   tab. See [Georeferencing](georeferencing.md#place-a-model-in-the-viewer).
2. Open the **Layers** tab. The **Site context** section shows what is available for the
   site.
3. Pick a **Radius** of 100, 200, 300 or 500 m and tick the layers to include.
4. Choose **Load site context**. **Cancel** stops a load that is running. **Unload
   surroundings** removes the fetched layers and site plan for this project, and keeps
   separately opened files.

The **Site context** ribbon button and the **Load site context** palette command open
this tab. Neither fetches anything. The same section is under **Location & context** in
the Properties panel of the model.

Each 3D layer arrives as its own federated model that the hierarchy can hide like any
other. A scene holds one model per layer: a layer that loads replaces the earlier model
of the same layer, after the new one is in. **Style** changes the colours of the loaded
layers. **Shadow** also turns on sun shadows.

Surroundings are not available in read-only streaming mode, which the viewer uses for
large IFC files, normally from 500 MiB. The section then says **Unavailable while a large
model is open in read-only streaming mode**. See
[Opening large IFC files](parsing.md#opening-large-ifc-files-in-the-web-viewer) for this
mode and how to avoid it below 2 GiB.

A deployment that turns off the `privacy.third-party` feature hides the section (see
[Configuring the Viewer for a Deployment](viewer-deployment-config.md)).

### Where detailed data exists

A detailed source is used where the site lies in its area, the radius is within its limit
and the model declares its height reference:

| Area | Buildings | Terrain | Radius | Height reference |
|---|---|---|---|---|
| Switzerland | swissBUILDINGS3D | swissALTI3D | up to 500 m | LN02 (EPSG:5728) |
| Netherlands | 3DBAG LoD2.2 | AHN4 | up to 500 m | NAP (EPSG:5709) |
| Mainland France | IGN BD TOPO | IGN RGE ALTI | up to 500 m | IGN69 (EPSG:5720) |
| Austria | worldwide source | BEV airborne laser scanning, 1 m to 4 m | up to 500 m | Trieste heights (EPSG:5778), Wiener Null in Vienna (EPSG:8881) or EVRF2000 Austria (EPSG:9274) |
| Vienna | building blocks (flat tops at the eaves) | BEV airborne laser scanning, 1 m to 4 m | up to 500 m | Wiener Null (EPSG:8881) or Trieste heights (EPSG:5778) |
| Berlin | LoD2 | DGM1 | up to 300 m | DHHN2016 (EPSG:7837) |
| England | worldwide source, [missing heights measured](#measured-building-heights-in-england) | Environment Agency LiDAR, 1 m up to 300 m, 2 m at 500 m | up to 500 m | ODN (EPSG:5701) |
| New York City | [NYC Open Data for 3D](#new-york-city) | USGS 3DEP bare earth | up to 500 m | NAVD88 (EPSG:5703) |
| Helsinki | worldwide source | elevation model 2021 | up to 300 m | N2000 (EPSG:3900) |

All other places use the worldwide sources for both layers. Where detailed buildings stand on
worldwide terrain, or the reverse, the two may not meet exactly. **Regional coverage** in
the panel lists the same areas.

The Dutch terrain is measured ground, read from PDOK at 1 to 3 m spacing depending on the
radius. AHN4 has no ground under buildings or on water. The viewer interpolates such gaps up
to 100 m wide and leaves wider ones open. The panel says so beside the layer, and **Issues**
lists the share of the area. If the Dutch terrain cannot be loaded, the viewer loads the
worldwide terrain instead and says so.

Austrian projects mostly use the Trieste heights (EPSG:5778) or, in Vienna, Wiener
Null (EPSG:8881). The BEV publishes its terrain in EVRF2000 heights, up to half a
metre away. For such a project the terrain, never the model, is converted with the
BEV's official height grid (Höhen-Grid, stated accuracy 5 cm); the panel says so beside
the layer and credits the grid. Ground outside the grid stays open. Without the grid
the worldwide terrain stands in, marked as approximate.

### Declaring a height reference

If the IFC names no height reference, the panel can offer to declare one, for example
**Declare EPSG:5709**. Choose it only if the model's heights already use that reference.
The button writes the name into the model. It does not convert the model's heights and
does not move the model. If the heights use another reference, convert them in the
authoring tool first.

An Austrian project that names no height reference is offered all three to declare,
Wiener Null only in Vienna.

In Switzerland, an IFC model that names no height reference is taken as LN02, and the panel
says so. A model that names another one is refused, because the height systems are not mixed.

### Switzerland

**Terrain**, **Parcel**, **Buildings** and **Drape aerial imagery**
use Swiss services. The browser contacts geo.admin.ch when you use the controls.
If you skip a layer or its load fails, the earlier model stays in the scene. The
panel names the project it belongs to.

Select **Site plan** and click **Load site context** to add the [2D plan](#site-plan).
You can load it alone. The viewer converts the LV95 centre (EPSG:2056) to longitude
and latitude locally. [OpenFreeMap](https://openfreemap.org/tos/) supplies
the plan from tiles around the site's grid cell. These tiles are excluded
from the Swiss 3D layer statistics.

Tree locations come from OpenStreetMap through OpenFreeMap. Where no tree
points are visible, the panel reports unknown coverage. Trees may still be
present on site. These points carry no measured heights or crown sizes.
Swiss context files can also contain a separate VECTOR25 vegetation layer.

### Worldwide surroundings

For a georeferenced model outside Switzerland, the **Site context** section offers
**Terrain**, **Buildings** and the [Site plan](#site-plan).

The panel picks one source per layer and shows which kind it is before you load:
**Detailed terrain model of this region** and **Detailed buildings of this region**, or
**Worldwide terrain, approximate heights** and **Worldwide building footprints,
approximate**. A model that declares no height reference always gets the worldwide
sources:

- **Terrain** in Japan tries [GSI DEM10B](#japan-gsi-terrain) first. The worldwide source
  is Mapterhorn, or Copernicus data at Microsoft Planetary Computer
  when Mapterhorn cannot be read. It has a 30 m grid worldwide and is finer where national
  models are open. The 30 m data can include trees and buildings in the ground height.
- **Buildings** use Overture Maps footprints, with a local source for 3D in New York City.

Once loaded, terrain from GSI and buildings from New York City are labelled **Official terrain
of this region, approximate heights** and **Official building footprints of this city,
simplified shapes**.

#### New York City

When the project's height reference is **NAVD88 (EPSG:5703)** and the area fits inside
the city boundary, the viewer requests [USGS 3DEP bare-earth terrain](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer).
It checks the catalogue for the whole export area and locks the image to primary
[one-metre DEMs](https://data.usgs.gov/datacatalog/data/USGS%3A77ae0551-c61e-4979-aedd-d797abdcde0e)
that explicitly identify NAVD88. USGS returns elevations in metres on a WGS 84 / UTM zone
18N grid (EPSG:32618), resampled by bilinear interpolation at 2 to 5 m intervals.
The spacing describes the samples. Survey age and accuracy can vary across the site.
The viewer applies no vertical correction.

If the model has no declared height reference, confirm NAVD88 only if it matches the project.
Otherwise the worldwide terrain remains approximate. Missing or conflicting source metadata,
gaps and service failures also leave the approximate worldwide source as a fallback where available.

Data available from U.S. Geological Survey, National Geospatial Program.
[The National Map data are in the public domain](https://www.usgs.gov/faqs/are-there-any-costs-or-restrictions-usage-data-downloaded-national-map).

For a site box wholly inside the city, the browser first requests [Building Footprints](https://data.cityofnewyork.us/d/5zhs-2jue)
from the City of New York, Office of Technology and Innovation ([NYC Open Data, § 23-502(d)](https://legistar.council.nyc.gov/LegislationDetail.aspx?GUID=0144E84F-0BEC-4DB9-ABC6-B564DE4F717C&ID=3136796)).
The credit links to the [NYC Open Data public policies](https://cityofnewyork.github.io/opendatatsm/publicpolicies.html).
It identifies the live extract by retrieval date and the first 12 digits of the response’s SHA-256 digest.
The local coverage check uses a simplified, inset [city boundary from NYC Planning](https://data.cityofnewyork.us/d/wh2p-dxnf).
Only buildings (code 2100) are requested. Each outline keeps its courtyards and separate parts.
The [city's roof height](https://github.com/CityOfNewYork/nyc-geo-metadata/blob/master/Metadata/Metadata_BuildingFootprints.md)
comes from measurements or as-built drawings. It is a single height above ground in feet.
The viewer converts it to metres and raises a flat roof above the context terrain. It does
not use the city's ground elevations or reproduce roof details and setbacks.

Zero and missing heights follow the choice below. Flat 2D, boxes crossing the boundary,
and unavailable, empty or oversized responses use Overture for the whole area. When the city's
data was asked for and could not be used, the buildings layer says so under **Issues**. A
configured footprint service still takes precedence.

#### Prague

The `@ifc-lite/site-context` package includes bounded library-only adapters for IPR Praha
(`ipr-praha`). The viewer does not offer or request them; a Prague site gets the worldwide
sources. The adapters are `prague-lod2` (128 SM5 CityGML 2.0 building sheets with photogrammetric
`lod3MultiSurface` pitched roofs) and `prague-dtm` (132 SM5 single-GML ZIP bare-earth LiDAR
`TINRelief` sheets). Both use S-JTSK / Krovak East North (`EPSG:5514`) and preserve statutory
Czech Baltic 1957 (`Bpv`, `EPSG:8357`) heights unchanged. Credit is `data base © IPR Praha`
under [CC BY 4.0](https://geoportalpraha.cz/en/data-and-services/open-data).

Because ArcGIS sheet downloads return HTTP 302 redirects on `GET` and omit `Range` from
`OPTIONS` CORS preflight headers, both catalog descriptors are marked `degraded` and require
`prague-download-transport`. Direct browser planning excludes them until a same-origin
download transport is configured. Callers passing cropped building pages to `parseCityGml`
must use preferred LoD `'3'` or leave it unset (unlike Montréal's `'2'`), because IPR Praha's
live `BD3_*` sheets carry `lod3MultiSurface` / `lod3Solid` geometry rather than LoD2.

#### Building heights

**3D massing** applies to the worldwide footprints and New York City buildings:

| Choice | Result |
|---|---|
| **Estimated 3D** (default) | Uses the recorded height. Where none is recorded, it [measures](#measured-building-heights-in-england) the height in England, or otherwise uses 3.2 m per recorded floor, or 9 m if the floors are not recorded either. |
| **Source heights** | Raises only buildings with a recorded height. |
| **Flat 2D** | Draws outlines only. |

Do not use an estimated height to judge shadows, views or distances between buildings. Select
a building and check `estimated_height` in Properties to see whether its height is an estimate.
Footprints that cannot be placed vertically are left out and reported.

- Under **Data**, each detailed source names the one that is asked if it fails, before you
  load. Where the site or a source is placed with a national datum grid, the panel credits
  that grid below **Load site context**.
- **Source temporarily unavailable** means that the site could not be converted to the
  coordinate system of a detailed source, for example because its datum grid did not
  download. The worldwide source is offered in its place until **Try again** succeeds.
- Building footprints are never drawn with an approximate datum shift. If the model's own
  coordinate system needs a datum grid and it does not download, the layer says so.
- The building that stands where the model's own building stands starts hidden, together with
  its parts, so that the two do not overlap. Its outline and the model's must share at least
  80 % of the larger one; both are taken without courtyards and notches. swissBUILDINGS3D is
  matched by the building's EGID first, otherwise by the best match that shares at least 50 % of
  the smaller outline. The layer's card names
  the hidden building and can show it again. If several buildings of any other source match,
  none is hidden and the layer lists a warning. If none matches, for example because the map has an older or simpler
  outline, nothing is hidden and you can hide the building yourself.
- Coverage of most sources is only confirmed on load. Where a detailed source fails, the
  viewer loads the next eligible one, usually the approximate worldwide source. The layer
  then says so and describes the source it loaded; the cause is listed under **Issues**. A
  layer without any usable source says so. Stand-in buildings always use estimated heights.
- In dense Dutch areas 3DBAG cannot be loaded completely, for example in central Amsterdam at
  500 m. The simpler worldwide buildings then fill the whole area instead of leaving gaps,
  and the layer says that some of their heights are estimated. If those fail too, the
  incomplete 3DBAG buildings are loaded. A smaller radius often keeps the detailed ones: at
  200 m, central Amsterdam fits.
- When you load the same site again at the same or a smaller radius and a detailed source
  fails, its layer from the previous load stays, with its issues.
- Each layer has its own show/hide box, its source credits under **Data** and its gaps
  under **Issues**. Read the issues before you interpret a gap or judge shadows.
- Changing the model's georeference or closing the model removes the loaded surroundings.

#### Measured building heights in England

With **Estimated 3D** and the detailed terrain of England (heights in ODN), the
viewer measures the buildings that have no recorded height. It reads the Environment Agency's
lidar surface model, which includes buildings and trees, for the area of the loaded terrain. The
height is the median of the surface inside the outline, at least 1 m from its edge, above the
ground the building stands on. A recorded height is never replaced.

- The panel says beside the buildings how many heights were measured and how many estimated. In
  Properties, `height_provenance` is `measured-surface-model` for a measured height,
  `source-attribute-relative` for a recorded and `estimated-massing` for an estimated one.
  `measured_height_m` and `measured_height_samples` give the result, `height_not_measured` the
  reason why there is none.
- A height is estimated as before if fewer than four samples lie inside the outline, if less
  than a tenth of the outline was surveyed, or if the result is below 2.5 m or above 350 m. If the
  surface model cannot be read, all missing heights are estimated and the panel says why.
- At a radius of 500 m the terrain has a height every 2 m, averaged from the 1 m survey, and the
  panel says so beside the layer. The surface model is still read at 1 m, so buildings are measured
  as finely as at a smaller radius. Terrain and surface together are a download of up to about 15 MB
  there.
- The surveys are from 11 November 2016 to 5 May 2022. A building that is newer, or was altered
  since, has a wrong height or an estimated one. Trees over a low roof make it too high.
- Every building stays a block with one flat top. A pitched roof ends at about half its height.

Load the terrain first or together with the buildings. On the worldwide terrain,
which the viewer uses if the detailed one cannot be loaded, heights are estimated.

### Messages about missing data

An empty area in the scene does not prove that nothing is there. Read the message and the
**Issues** of the layer first.

| Message | Meaning and what to do |
|---|---|
| **Coverage confirmed on load** | The source covers this region, but only the load shows whether it has data for this site. |
| **No compatible source covers this area at the selected radius.** | Nothing can be loaded for this layer. Try a smaller radius. |
| **Source temporarily unavailable.** | A detailed source could not be placed, for example because a datum grid did not download. Choose **Try again**. |
| **The drawing limit is reached: only roads within … m of the site are drawn.** | The area holds more roads than can be drawn on the terrain. The 2D plan shows the others too, unless its card reports a gap. |
| **About … m of road lines are not drawn** | The terrain has a gap there or ends before the roads do. The 2D plan shows them. |
| **The planned source could not be loaded. Another one stands in** | You see other data than planned, usually the approximate worldwide data. The cause is under **Issues**. |
| **Loaded, incomplete** | The layer is in the scene, but parts are missing. The gaps are under **Issues**. |
| **Some of the ground was not measured** | The gaps are filled from the ground around them. Do not read levels there. |
| **Part of this area has no measured ground and stays open** | The terrain has holes, for example on wide water. |
| **This layer could not be loaded.** | No source delivered this layer. An earlier version of it may still be in the scene. |
| **No 3D buildings were loaded because source heights are missing here.** | **Source heights** found no usable building. Choose **Load Estimated 3D** or **Load Flat 2D**. |
| **Confirm the project’s vertical datum in Georeference** | The model has no usable height reference. The worldwide sources still load, but may sit too high or too low. |
| **The project’s position could not be worked out.** | The coordinate system could not be resolved, or the coordinates do not fit it. Check both and your connection, then choose **Try again**. |
| **This model is not georeferenced** | Add a coordinate system and a map position in the **Location** tab. A latitude and longitude alone are not enough. |
| **Partial coverage** or **Unavailable** in the site plan | The service returned only part of this plan layer, or nothing usable. See **Coverage details**. |

### What is sent

The panel does not send the site's position before you load.
Requests then name a box around the grid cell of at least 100 m that the site lies in,
the same cell for every source and radius, so they do not carry the building's exact
position. Where a detailed source does not serve a box that holds the whole radius, such
as Berlin at 500 m, the panel offers the worldwide source instead. The [privacy page](privacy.md#what-flows-over-the-network) names the services. See
[Berlin city context](berlin-context.md) for that provider's coverage and height checks.

### Site plan

**Site plan** draws a 2D plan of streets, railways, water,
bridges, trees and vegetation around the site, with a cross at the project centre. The plan
is a drawing in the panel. With terrain loaded, roads and individual tree locations
also appear in 3D, as described below. The other layers stay in the plan. In the Netherlands and Helsinki it also draws
building outlines. It is off by default in Switzerland and on elsewhere. The panel lists the services it will ask, with
their licences, under **Data** before you load. Untick it to ask none of them.

| Site | Services |
|---|---|
| Netherlands | Kadaster BAG and BGT, via PDOK |
| Mainland France | IGN BD TOPO, and in and right beside Paris the city's tree inventory |
| Berlin | the city's roads, water, bridges and trees |
| Helsinki | the city's street areas and building outlines |
| Vienna | the city's tree inventory |
| Switzerland | OpenFreeMap only |
| Everywhere | OpenFreeMap (OpenStreetMap data) for whatever the others leave out |

Outside Switzerland a site near the Dutch or French border may also ask the
neighbour's service. **Radius** beside a service, before loading, or beside a loaded layer means that
it covers less than the selected radius. OpenFreeMap and Berlin use boxes
up to 500 m per side. Vienna accepts about 1 km. The other services are asked for at most
430 m around the site.

Each layer shows its count, its coverage details and its credit. A service that fails or
does not answer in time costs only its own layers, and OpenFreeMap stands in where it
can. A layer with too much detail is cut and marked as partial. A service whose position
could not be worked out is named with **Try again**. The Dutch layers need the
datum grid of their coordinate system. When it does not download they are left out and say
why, because they would lie beside their true position. The plan carries no measured heights
and casts no shadows.

**Railways** shows mapped train tracks, trams, metro and light rail as dashed
lines from OpenFreeMap. The plan includes bridges and tunnels in projection.
The lines have no surveyed heights and stay in the plan. An empty layer
means the tiles supplied no usable tracks in the requested area.

With terrain loaded, the plan's roads are also drawn on it in 3D: dark grey on
a plain ground, light with a dark edge on aerial images. Borders between neighbouring road areas,
such as a lane and its footway, are left out, so that only the outline of the road remains. The
lines follow the surface and stop where it has a gap or ends. Bridges and tunnel sections stay in the 2D plan, since their
height is not the terrain's. Helsinki's own data does not say which roads lie on the ground, so
the roads on its terrain come from OpenFreeMap. The Site panel can hide the roads. It also says
what is missing from them: bridges and tunnels, gaps in the terrain, and, in a very dense area,
how far from the site the drawing reaches, as the nearest roads are drawn first. The lines are
for orientation only. They are excluded from models, exports and measurements.
In Switzerland, load **Terrain** and **Site plan** for the same project, position
and radius to see the lines. Heights come from the loaded LN02 terrain (EPSG:5728).
A terrain file opened separately has no such link to the project.

**Mapped trees on terrain** switches the 3D tree symbols on and off independently
of the roads. Each symbol starts at a recorded point in the plan's tree layer.
The viewer uses the same source, coverage and credits as the plan. It makes no
additional request for trees. Where the plan uses OpenFreeMap, only individual
tree points qualify. Woods, vegetation areas and tree rows never supply extra
points. Empty coverage leaves the view empty even where trees may exist.

The viewer projects longitude and latitude into the project's coordinate system
and places the trunk on the terrain triangle beneath the point. The base follows
the loaded surface, including any approximate heights. When the source gives no
ground level, the panel counts the placement as assumed. Points above or below
ground, over holes, outside the terrain or on conflicting surfaces are omitted.
The panel reports omissions, partial coverage and drawing limits. It considers
up to 4,096 records in source order. If the terrain scan reaches its work limit,
the entire set of tree symbols is withheld.

All symbols are 6 m tall with a 3 m wide crown. These display sizes carry no
measurements of individual trees. Like the roads, the symbols are for orientation
only and stay out of measurements, shadows and model exports.

### Surface runoff

Below Site context, the same tab shows a **Surface runoff** section for an
IFC model placed in Switzerland. The **Runoff** ribbon button and the
**Surface runoff check** palette command open it. It offers two things, each
only on a click:

- **Drape the overland flow map on the terrain**: the federal overland flow
  map (BAFU) drawn on the loaded site-context terrain, with its legend. It
  needs the **Terrain** layer loaded first.
- **Run flood check**: the `@ifc-lite/flood-check` screening of doors,
  windows, openings and equipment near the ground against the depth class the
  map shows next to them. Pick the **Ground storey**, or leave it on **Not
  stated (the check guesses)**. A guess allows no favourable outcome. The
  verdicts colour the checked elements (**Colour the checked elements by
  verdict** turns that off) and show in the property panel for this session;
  they are not written to the model.

It is a screening against a published hazard map, not a flood simulation, and
the map is not legally binding. The section is hidden with the
`privacy.third-party` feature off, like Site context, because both fetch from
geo.admin.ch.

## 3D World

**3D World** in **Site → Layers** or **Site → Base map** shows the model on a globe, anywhere in the world and
without an account:

- terrain from Mapterhorn, finer where a country publishes an open elevation model
- satellite images from afar. Close up, sharp aerial images where they are published
  (Switzerland today), and a street map everywhere else. A site with an
  [ArcGIS key](environment-variables.md#viewer-build-vite_) shows satellite images from Esri
  instead of the street map. When Esri does not answer or the site's monthly limit is reached, the
  street map comes back with a notice
- buildings from Overture Maps within about 500 m of the model. Many have an estimated
  height. Farther away the street map shows building outlines only

The first view of a place loads about 15 to 25 MB, most of it for the buildings. Moving
around adds little. With [your own Cesium ion token](exporting.md#keep-a-token-for-the-3d-world)
the 3D World uses that account's sources instead and also offers photorealistic tiles.

### Photorealistic tiles

A site with a [Google Maps key](environment-variables.md#viewer-build-vite_) offers
**Photorealistic** as an extra choice under **3D World**: Google's textured 3D tiles around
your model, from Google Maps. The line at the top shows the Google Maps logo or name, whose data you
see, and which part is your model. Without a key the choice is not there.

While Google Maps is shown, the location map, the globe for picking a place, and the open
terrain, images and buildings are hidden. IFClite goes back to the open 3D World by itself,
with a notice, when

- the site's daily limit is reached
- Google does not answer or refuses the key
- Google has no 3D data at this place
- you load surroundings with **Site context**

Google Maps is never the default. After a reload the 3D World starts with the base map you had before.

Google's terms set two more limits while its map is shown:

- **Images.** **Screenshot** and the Render panel's **Save viewport as PNG** are off, and a
  notice says why. Choose another base map first.
- **Placement.** You place the model by hand. The viewer never reads a height or a position
  from Google's surface. The suggested ground height still comes from the open terrain.

## Attribution is required

Every layer carries the attribution its data owners require, in the JSON
summary and inside the GLB. Show it wherever the context is shown:

- Terrain: **© swisstopo** (swisstopo open data: free use including
  commercial, source reference mandatory).
- Buildings: **© swisstopo (swissBUILDINGS3D)** (swisstopo open data, as
  terrain).
- Parcel: **© Cadastral surveying (CS) and the cantons**. These terms are
  **not verified**: the cantons own the data, and the terms page the
  catalogue points to is gone. Check the canton's terms before
  redistributing parcel geometry. The parcel layer always carries a
  `terms-unverified` issue saying so.
- Vegetation: **© swisstopo** (VECTOR25 hedges and trees, swisstopo open
  data as terrain). The lines come from the 1:25 000 map with data status
  1998-2006 and record no width or species; the 1 m ribbon width is for
  display only.

## From the CLI

```bash
ifc-lite site-context model.ifc --radius 300 --layers terrain,parcel,buildings --resolution auto --out context.glb --json
```

The centre is the model's `IfcMapConversion` origin (Eastings/Northings,
converted from the map unit to metres). The command needs a map conversion
whose CRS is EPSG:2056. The literal `EPSG:2056` is accepted, and so are names
`@ifc-lite/geo` resolves to it, such as `CH1903+ / LV95`. The summary says
which form matched. A model in another CRS `@ifc-lite/geo` can transform,
such as LV03 (EPSG:21781), has **only its centre point** reprojected, and the
summary says so. A model without a map conversion is refused with a pointer
to adding one (or to `--centre E,N`). A stated vertical datum other than LN02 is refused
rather than mixing height systems; a model that states none proceeds with a
warning.

The model's rotation and scale are never applied: the context is placed
against the model by the model's own georeferencing, the same way federated
models are placed.

Without a model:

```bash
ifc-lite site-context --centre 2600423,1199521 --radius 100 --out context.glb
ifc-lite site-context --egrid CH294676423526 --radius 150 --out context.glb
```

| Option | Default | Meaning |
|---|---|---|
| `--radius M` | 150 | Half the side of the square site, metres (max 5000) |
| `--layers L,...` | `terrain,parcel` | Any of `terrain`, `parcel`, `buildings`, `vegetation` |
| `--subject-egid N` | | The model's own building among the neighbours, by EGID |
| `--tile-requests N` | 64 | Request budget of the buildings tile read; cache hits are free |
| `--resolution R\|auto` | `auto` | Terrain node spacing: `max(0.5, 2·radius/500)` m, rounded up to 1/16 m |
| `--out F` | required for generation/import/freeze | GLB destination for generation/import; a new package directory with `--freeze` |
| `--format 1\|2` | `1` | Generation export schema; the viewer supports both schemas |
| `--inspect F` | | Inspect a local snapshot offline; only `--json` may accompany it |
| `--import-city-model F` | | Import local CityJSON or `.gml` CityGML into schema 2 offline; requires `--out` and accepts optional `--json` only |
| `--freeze F` | | Freeze a permitted schema-2 GLB into a new `--out` directory; accepts optional `--json` only |
| `--verify-frozen D` | | Verify a frozen package directory offline without writing; accepts optional `--json` only |
| `--json` | | Print the summary as JSON |
| `--cache-dir D` | `$XDG_CACHE_HOME/ifc-lite/geodata` | Response cache on disk, keyed by URL and Range; building tiles go in its `tiles3d` folder |
| `--offline` | | Answer only from the cache; nothing is sent |
| `--rate R` | 5 | Requests per second per host |

Generation defaults to schema 1 and keeps its existing JSON report shape.
Pass `--format 2` to write a snapshot with an explicit frame, source identities,
operations, rights and coverage. Converting the Swiss document preserves source
rights as `unknown`; it does not grant display, analysis, export, offline or cache
permission. The viewer imports both schemas. Schema 2 shows its declared frame,
source policies and query coverage, and requires declared compatible vertical
CRSs for federation. Explicit usage denials refuse import until the viewer can
honor restrictions per action. Unknown rights remain unknown; check the source
terms before using the data. The Swiss shared-height assumption and imagery
controls apply only to legacy schema 1.

Inspect either schema without contacting geodata services or writing any files:

```bash
ifc-lite site-context --inspect context.glb --json
```

Inspection reports the original schema, frame, source declarations (including
unknown values), counts, coverage, issues and attribution. Schema 1 is upgraded
conservatively for this report. Inputs must be regular local files of at most
128 MiB. Model paths, `--out` and all generation options conflict with `--inspect`.

Import a local CityJSON or CityGML file through the shared Rust parser, without
contacting a provider:

```bash
ifc-lite site-context --import-city-model source.city.json --out context.glb --json
ifc-lite site-context --import-city-model source.gml --out context.glb --json
```

The `.gml` extension selects CityGML; other filenames are parsed as CityJSON.
A CityGML property that occurs more than once shows its last value, with the ones
before it in `earlierValues`.

The reported completeness says nothing about data that the parser does not read:
addresses, external references, and in CityGML also the attributes of boundary
surfaces, doors, windows, rooms and installations.

Inputs must be regular local files of at most 64 MiB. The output is always
schema 2; `--format` and generation flags conflict with import. Original source
IDs, attributes, parser diagnostics and completeness are retained. Declared
projected metre frames are admitted; an undeclared frame remains unlocated.
No coordinates or height datums are implicitly converted. Imported source rights
remain unknown, so import alone does not authorize freezing or redistribution.
`--out` must identify a different file from the input, including symlink and
hard-link aliases. An existing distinct output is replaced only after parsing
and snapshot encoding succeed.

Freeze an existing permitted rendered snapshot and verify its finite package:

```bash
ifc-lite site-context --freeze context.glb --out frozen-context --json
ifc-lite site-context --verify-frozen frozen-context --json
```

`--freeze` requires a new directory and writes `snapshot.glb` and `manifest.json`;
an existing directory is refused and its contents remain intact. Every source
must explicitly permit export, offline use and caching. Missing or unknown rights
are refused before creating the directory. Only optional `--json` may accompany
these command modes; model paths, network/cache flags and other modes conflict.
`--verify-frozen` reads both files, checks the exact byte digest and recorded
declarations, and writes nothing. GLB input is capped at 128 MiB; the manifest
is capped at 1 MiB and must be valid UTF-8. A mismatch produces an error, never
a successful verification report. The package replays rendered snapshot bytes;
it does not reproduce upstream transformations or manufacture missing coverage.
A self-contained package can preserve a partial source-query result honestly.

Network access is on by default, at the geodata client's rate limit, and
every response is cached, so a second run of the same site sends nothing.
Every request goes through a swisstopo host allowlist (`api3`, `data`, `wms`,
`wmts` and `3d.geo.admin.ch`, https only): no option names a URL, a URL taken
from a response (a STAC page link, a tileset's content URI) on any other host
is refused before it is sent, and redirects are not followed.

The map conversion's unit comes from `IfcProjectedCRS.MapUnit`, else the
project length unit. When the map unit reads as metres the summary warns that
metres are assumed: the reader also reports an unreadable `MapUnit` as
metres, so a declared metre and an unreadable unit look the same.

At `--radius 100` around Bundesplatz, Bern (`--centre 2600423,1199521`), the
terrain comes out as 16 chunks and the skirt at 0.5 m spacing, plus the parcel
with its ÖREB link. The parcel there reaches beyond the 200 m site, so its
ribbon breaks where the terrain ends and the layer reports
`parcel-undraped-vertices`.

The buildings layer reads swisstopo's tile index JSON files first; they are
large, and the cache keeps them, so a re-run of the same site from the cache is
much faster than the first run. `--subject-egid 2242547` marks the Parliament
Building as the subject at that centre. For a 1 km urban site, raise
`--tile-requests`: when the budget stops the read, the layer is marked
incomplete and says how many tiles were left. Run times and download sizes
depend on the live services, the tileset release and your connection.

The JSON summary has the document origin and CRS, per layer the feature,
triangle and vertex counts, completeness, attribution and issues, plus the
GLB size, the requests made, the cache use, the parcel's EGRID, number and
ÖREB link, and, from a model, which CRS form matched, the map unit and the
model's rotation (with `rotationApplied: false`). With buildings it adds
`buildings`: the count, how many have an EGID, the subject and how it was
matched, the tile requests, bytes and cache hits, the triangles per part,
the model footprint used for matching, and the layer's issues.

### Cut and fill for grading pads

Run `ifc-lite site-context --earthworks request.json --out report.json --out-landxml graded.xml`
to grade a terrain and write the resulting surface as a LandXML 1.2 TIN.
Omit `--out-landxml` for a JSON report alone. The same request object works
with `computeSiteEarthworks` from `@ifc-lite/site-context`.

In this example, a 10 m square slopes from 400 m to 410 m. A level pad at
405 m cuts 125 m³ and fills 125 m³. Net volume is cut minus fill.

```json
{
  "terrain": {
    "origin": [2683000, 1247000, 400],
    "positions": [0,0,0, 10,0,10, 10,10,10, 0,10,0],
    "indices": [0,1,2, 0,2,3]
  },
  "pads": [{
    "id": "pad",
    "polygon_xy": [[2683000,1247000], [2683010,1247000], [2683010,1247010], [2683000,1247010], [2683000,1247000]],
    "target_elevation_m": 405
  }],
  "include_graded_mesh": true
}
```

Terrain positions are XYZ offsets from the origin in metres. Pad rings use
absolute projected XY coordinates and must close. Elevations use the same
vertical datum throughout.

An optional `batter_slope_ratio` gives horizontal run per metre of rise for the
slopes around a pad. Without it, or with 0, the pad edge stands vertical. Cut, fill
and net volumes cover the pads only. The ground moved for the slopes is reported
separately: `batter_cut_volume_m3` and `batter_fill_volume_m3` per pad, and
`total_batter_cut_volume_m3` and `total_batter_fill_volume_m3` for the request. Add
both parts for the whole earthworks. A level site at 100 m with a 10 m square pad at
98 m and a ratio of 1 cuts 200 m³ on the pad and 88.57 m³ for its slopes.

`batter_edge_width_m` is how far a slope reaches straight out from an edge, and
`batter_footprint_width_m` how far it reaches anywhere. On a hillside a slope around a
corner may run on much farther than along the edges. Where a slope never meets the
ground, or another pad is in its way, the ground stands vertical instead:
`vertical_batter_length_m` is how much of the edge that is, and
`vertical_batter_corners` at how many outer corners. An edge that two pads share gets
no slope, and the length leaves it out: any step there is the difference between the
two levels in the request. Neither number counts places where the pad has its own
slope, but the slope of a deeper pad (cut) or a higher pad (fill) cuts it off right at
the edge or corner. The ground can stand vertical there although both are 0.

Use `include_landxml: true` to return the XML string through the API. LandXML 1.2
requires a date and a time, so the request must then also set `landxml_date`
(`YYYY-MM-DD`) and `landxml_time` (`HH:MM:SS`). The CLI fills in the current UTC date
and time if the request sets neither. With `--out-landxml` the XML goes to that file
only, and `landxml_surface` in the JSON report is `null`.

Pads must fit entirely on the terrain and may share edges. These requests are refused:

- overlapping pad interiors, or a pad outline that covers the same ground twice
- missing ground under a pad, or a pad only thousandths of a millimetre wide
- a cut slope and a fill slope that cover the same ground
- duplicate pad ids and unknown field names
- a negative `batter_slope_ratio`
- LandXML without both a date and a time
- work beyond the shared clipping budget; simplify the pad outlines or crop the
  terrain around the site
- a surface with too many long, flat slope faces to check for overlaps. On a terrain
  grid with 0.5 m spacing, a 100 m by 60 m pad with slopes of 1:3 reaches this limit
  at a depth of about 8 m if it is turned by 30° against the grid. A pad along the
  grid can be much deeper. Terrain with a wider spacing or steeper slopes help.

## From TypeScript

```ts
import { createSwissGeodata } from '@ifc-lite/geodata-ch';
import { buildSiteContext, encodeSiteContextGlb, summarizeSiteContext } from '@ifc-lite/site-context';

const doc = await buildSiteContext({
  centre: { x: 2_600_423, y: 1_199_521 },
  radius: 100,
  layers: ['terrain', 'parcel'],
  geodata: createSwissGeodata(),
});
const glb = encodeSiteContextGlb(doc);
for (const layer of summarizeSiteContext(doc).layers) {
  console.log(layer.kind, layer.triangles, layer.complete, layer.attribution.map((a) => a.text));
}
```

`planContext` discovers eligible datasets before fetching. It takes WGS84 bounds,
requested layers and explicitly admitted adapter/operation capabilities. Its
per-layer patches retain ordered source alternatives and gaps; bounds in a catalog
are hints rather than proof that a service query will return data. The default
catalog contains only the existing Swiss services. Their mutable releases remain
`null` with an `unversioned-source` gap, so a plan does not promise immutable
retries. `buildSwissContextFromPlan(plan, options)` executes admitted Swiss choices
through the existing builder, preserving LN02 heights and EGID subject matching.

```ts
import { planContext } from '@ifc-lite/site-context';

const plan = planContext({
  bounds: [7.43, 46.94, 7.46, 46.96],
  layers: ['terrain', 'parcel', 'buildings'],
});
for (const layer of plan.layers) {
  console.log(layer.kind, layer.status, layer.gaps.map(gap => gap.reason));
}
```

The regional pilot can fetch one explicit Dutch BAG building with
`fetchThreeDBagBuilding({ bagId, signal })`. Its CityJSON bytes and trusted source
declaration feed the existing shared Rust decoder; `contextSnapshotFromCityModel`
accepts that declaration to preserve publisher attribution, permissions, provider
identity and provenance. Ordinary local files still establish no usage rights by
default. The source remains RD New / NAP, and a compatible federation operation is
required before placing it with another model. A single-building response does
not certify neighborhood coverage.

`fetchThreeDBagArea`, `fetchFranceContext`, `fetchBerlinLod2`, `fetchBerlinDgm1`,
`fetchViennaBlocks`, `loadEnglandContext`, `loadEnglandSurface` and `loadHelsinkiTerrain` read a bounded area from the sources behind the viewer's
[worldwide surroundings](#worldwide-surroundings). The
[package README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/site-context#readme)
has the frames and limits of these readers.

`fetchMontrealLod2` and `fetchMontrealMnt` are not among them: the Site context panel does not
offer or request the two Montréal sources, and a Montréal site gets the worldwide ones. Only a
context source file that names one makes the viewer ask `donnees.montreal.ca`. The two readers
take Ville de Montréal's 2020 CityGML 2.0 LoD2 buildings (Outremont, Ville-Marie and
Côte-des-Neiges–Notre-Dame-de-Grâce) and 2015
bare-earth MNT TIN archives from Données Québec (`donnees.montreal.ca`, CC BY 4.0) in
NAD83(CSRS) MTM zone 8 (`EPSG:2950`) with CGVD28 heights (`EPSG:5713`); other datums such as
CGVD2013 (`EPSG:6647`) are refused without conversion and uncovered boroughs report partial
coverage. Because the portal URLs redirect (HTTP 302) to GCS without CORS headers on `HEAD`,
both Montréal datasets stay `degraded` (requiring `montreal-download-transport`) until a
same-origin transport is configured, matching Vienna's LoD2.1 roof model and 1 m DGM.

For hosts that stream a globe tile by tile, `readTerrainTile` reads one 512×512
Web Mercator Terrarium tile from Mapterhorn (worldwide to `TERRAIN_GLOBAL_ZOOM`, finer up
to `TERRAIN_MAX_ZOOM` where open national lidar exists; `null` for 404/open sea) and
`readStreetMapTile` reads one zoom-`STREETSCAPE_ZOOM` (14) OpenFreeMap vector tile as
normalized shapes to draw:

```ts
import { MAPTERHORN_CREDIT, OSM_STREETSCAPE_CREDITS, readStreetMapTile, readTerrainTile, STREETSCAPE_ZOOM, TERRAIN_GLOBAL_ZOOM, type DecodeTile } from '@ifc-lite/site-context';

async function loadGlobeTiles(decodeTile: DecodeTile) {
  const terrain = await readTerrainTile(TERRAIN_GLOBAL_ZOOM, 2145, 1434, { decodeTile });
  const streets = await readStreetMapTile(8580, 5736);
  console.log(terrain?.heightAt(256, 256) ?? 0, streets.length, STREETSCAPE_ZOOM, MAPTERHORN_CREDIT.text, OSM_STREETSCAPE_CREDITS.length);
}
```

`prepareBasemapContext()` refuses before network access: the current publisher
terms permit runtime service use but prohibit the persistent storage used by the
viewer file path. See [worldwide context architecture](../architecture/worldwide-context.md)
for exact supported sources, coverage boundaries, and unresolved control points.

## What is in the file

Format 1 declares EPSG:2056 coordinates with EPSG:5728 heights and the fixed site
axes described below. Encoding and decoding reject foreign CRS declarations,
non-finite origins, incompatible axes/transforms and invalid height provenance.
Older files without the optional `originHeight` record remain readable. This
validation does not reproject a model or convert its vertical datum.

- **One frame.** The document origin `[E0, N0, H0]` is the centre rounded to
  whole metres. H0 is the terrain height
  nearest the centre, rounded, when terrain was read; `originHeight` then
  carries it as `terrainHeight`. Without terrain (only buildings, or the
  elevation grid failed) `originHeight.terrainHeight` is `null` with the
  reason, and H0 is 0: a frame offset, not a height. Every feature has its own
  f64 origin and float32 positions relative to it. Local axes are east,
  north and up; in the GLB they are turned to glTF's Y-up as
  `(east, up, −north)`.
- **Terrain** in chunks of up to 128 × 128 grid cells, each its own feature
  (`IfcGeographicElement`, `PredefinedType` TERRAIN), plus a skirt down to
  5 m below the lowest point so the terrain reads as a body. Cells without
  data are left out and counted; no height is ever made up. UVs span the
  terrain so imagery can be draped later. The source tiles and their year
  are in the provenance.
- **Parcel** as a 0.3 m ribbon 0.1 m above the terrain (`IfcSite`), with
  attributes laid out for `Pset_LandRegistration` (`LandID` = EGRID,
  `LandTitleID` = parcel number), the computed area, canton, source layer and
  the ÖREB extract link. A failed ÖREB lookup is an issue on the layer, not a
  failed run.
- **Buildings**, one `IfcBuilding` feature per swissBUILDINGS3D building
  object whose footprint touches the site square, kept whole (never cut at the
  boundary). Each mesh has a `roof` and a `wall` part (the tiles' red and
  beige materials), outward winding and flat normals, so it renders
  single-sided and casts shadows. Attributes are in the
  `IfcLite_SiteContextBuilding` set: `EGID` (where the canton's tiles have
  it, else `null`), `UUID`, `ObjectType`, `TotalHeight`, `RoofMin`,
  `RoofMax`, `TerrainPoint`, `DatasetRelease`, `SourceTile`. Ids are
  `building:egid:<EGID>`; where the tiles split one building into several
  objects sharing an EGID, each gets `building:egid:<EGID>:uuid:<UUID>`, so
  every id is unique. The model's own building is marked `subject: true`
  (every object of it, when it is split), even past the building and
  triangle caps, matched by `--subject-egid`, else by
  overlap of at least half the smaller footprint with the plan rectangle
  spanned by the model's element placements (LOD0 boxes: an element's
  `IfcBoundingBox` where it has one, else its placement point), carried
  through the map conversion, rotation included. That rectangle is coarse; a
  wall placed at one end can leave it short of the outline. When the
  buildings layer is built from a model, the parcel is looked up at that
  rectangle's centre instead of the map conversion origin. The subject is
  kept: a viewer decides to hide it. Buildings without EGID or heights, and
  anything capped, are counted in the issues.
- **Honesty.** A layer that could not be completed says `complete: false`
  and lists its issues. A centre outside Switzerland is refused.

The full format, including how node translations keep full precision, is in
the [`@ifc-lite/site-context` README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/site-context#glb-format-version-1).

## Freeze a permitted snapshot for offline replay

Use `freezeContextSnapshot(glbBytes)` to produce a small content-addressed
manifest for an existing revision-2 context GLB. Keep the exact GLB bytes and the
JSON manifest together. `verifyFrozenContextSnapshot(glbBytes, manifestJson)`
returns the decoded snapshot only after its SHA-256 and recorded frame, sources,
permissions and coverage match. Both operations remain offline.

```ts
import { freezeContextSnapshot, verifyFrozenContextSnapshot } from '@ifc-lite/site-context';

async function prepareOfflineReplay(permittedSnapshotBytes: Uint8Array) {
  const frozenManifest = await freezeContextSnapshot(permittedSnapshotBytes);
  const frozenReplay = await verifyFrozenContextSnapshot(
    permittedSnapshotBytes, JSON.stringify(frozenManifest),
  );
  console.log(frozenReplay.layers.map(layer => layer.coverage.status));
  return { frozenManifest, frozenReplay };
}
```

Every source must explicitly permit export, offline use and caching. Legacy
unknown rights are refused. The package retains geometry and metadata, with
original attribution and rights; images/textures and external assets are
unsupported. Package completeness is separate from source-query coverage: a
self-contained package can honestly preserve a partial query result. This replays
rendered bytes rather than reproducing raw source transformations or supplying
missing datum grids. A valid digest proves matching bytes, not publisher identity.


The current city-model adapter admits only `Building`, `BuildingPart` and
`TINRelief`. Bridges, roads, water bodies and other classes are refused explicitly,
including in mixed files. They are not displayed or exported under an invented
terrain category.

### Local Overture footprint preparation

The server binary can prepare a finite local GeoParquet extract without starting
HTTP or fetching source data:

```sh
cargo run -p ifc-lite-server -- --context-pilot ./manifest.json 7.222,46.776,7.225,46.778 ./context-artifacts
```

The manifest supplies `release` (currently `2026-11-18.0`), `license`,
`attribution`, `source_scope` and `shards`. Each shard supplies a relative `path`,
its exact `sha256`, and `feature_type` (`building` or `building_part`). Source
admission and selected-row decode budgets remain enforced. Required fields are
`id`, `bbox`, WKB `geometry`, nullable `height` and `min_height`, provenance
`sources`, and `has_parts` or `building_id` as appropriate. Height and bounding
box numbers accept Float32 and Float64; source identifiers remain strings.

A successful nonempty report names an immutable artifact directory containing
`catalog.json` and `footprints.citymodel.json`. This serialized Rust `CityModel`
is an intermediate: mesh positions are longitude/latitude degree offsets from
the feature's f64 origin, with an **unmeasured visualization-plane Z of zero**.
It requires the existing geographic conversion before display. It is not a GLB,
a terrain-placed building, or qualified measured massing. Original WKB, source
IDs, parent links, nullable source heights and provenance remain in feature
attributes. Polygon holes and multipart geometry reuse the Rust city-model
polygon tessellator. A ring crossing the dateline is refused until partitioned;
a query crossing the dateline may select independent features on both sides.

Identical input/query/policy keys reuse validated artifacts and report
`cache_hit`. Files and digests validate before a complete directory becomes
visible through an atomic rename; failed/cancelled preparation exposes no partial
catalog. A nonblocking OS writer lock covers quota admission, crash recovery and
publication across processes; a busy writer is refused without queueing. The lock
releases on process termination. Before starting another transaction, preparation
validates the bounded namespace and removes only recognized `.tmp-PID-SERIAL`
transaction remnants. Unexpected names, symlinks and nonregular files are refused
and preserved for operator inspection. Failed jobs remain in the bounded
process-local job table; there is no persistent failure retry daemon. The shared
local store has a fixed disk/entry quota; tenant quotas remain an operational
concern. The intermediate retains license/attribution and an
explicit pending artifact-specific rights classification; external serving or
export needs that classification. This command does not qualify worldwide
coverage, elevation placement, operational costs or production readiness.

## Prepared baseline footprints

The Rust server's finite local GeoParquet preparation command produces a bounded
`footprints.citymodel.json` intermediate. Import it offline through the existing
snapshot codec and canonical viewer file loader:

```sh
ifc-lite site-context --import-footprints footprints.citymodel.json --target-crs EPSG:32619 --out footprints.glb --json
```

The target must be an explicit projected metre CRS. The import runs offline, so it refuses a CRS
whose exact position needs a datum grid, such as EPSG:28992 or EPSG:27700; use the UTM zone
instead. By default (`--massing planar`),
this produces a planar footprint preview where zero is a visualization plane rather
than ground elevation. Opt-in 3D massing modes are also available via `--massing`:

- `planar` (default): keeps Z=0 visualization-plane footprints without extrusion.
- `source-heights`: extrudes only features carrying finite `source_height` above `source_min_height`, leaving missing-height footprints planar.
- `estimated`: also extrudes features without source heights using an explicit visualization estimate, tagged `estimated_height: true` and `height_provenance` on every emitted feature.

Original WKB, source coordinates, nullable height fields, parent references and
contributor provenance survive once per feature. Declared credit/release is retained
without granting usage rights. The output states unknown vertical reference and
horizontal operation accuracy; it cannot qualify engineering placement or claim
surveyed building heights. Input/output aliases are refused. `--target-crs` and
`--massing` belong only to this import mode.

## Additional offline analysis, replay and materialization modes

The `ifc-lite site-context` CLI exposes finite, explicit modes whose flags are
mutually exclusive (only `--json` may accompany each mode, plus the explicit
companion flag noted below):

- **Bounded corridor planning** (`--plan-corridor corridor.json --out plan.json [--json]`):
  Evaluates a corridor request against qualified CRS frames through the shared Rust
  corridor planner and writes the bounded window plan JSON. Reports stop reasons
  and window/evaluation caps without fabricating unsupported transforms.
- **Neighborhood solar and shadow occlusion** (`--solar-shadow request.json --out report.json [--json]`):
  Runs headless Context-on-BIM and Right-to-Light occlusion checks on explicit input meshes
  and solar vectors, writing deterministic sun-hour and occlusion reports. Analysis
  is limited to the supplied mesh geometry and solar sampling schedule (see
  [Neighborhood solar and shadow occlusion](#neighborhood-solar-and-shadow-occlusion) below).
  For interactive viewer PV/irradiance and sun-study analysis, see
  [Solar Analysis](solar.md#solar-analysis-in-the-viewer).
- **Survey control residual certification** (`--certify-controls request.json --out receipt.json [--json]`):
  Certifies independent XY/Z survey control residuals against declared horizontal and
  vertical tolerances and `IFCG` geoid grid SHA-256 digests, writing a deterministic
  `receipt_sha256` placement receipt.
- **Bounded 3D Tiles camera replay** (`--camera-trace trace.json --tileset-origin https://tiles.example --out report.json [--json]`):
  Replays 1–256 explicit WGS84 camera windows with cumulative network, residency and
  typed source-identity caps without exporting source geometry (see [Finite camera replay](#finite-camera-replay) below).
- **Offline elevation materialization** (`--materialize-elevation request.json --out new-package-directory [--elevation-service URL] [--json]`):
  Fetches a finite elevation region/overview into a verified new frozen package
  directory (see [Finite elevation materialization](#finite-elevation-materialization) below).

### Neighborhood solar and shadow occlusion

Run `ifc-lite site-context --solar-shadow request.json --out report.json` with a
request containing `meshes`, at least one sample in `samples`, and at least one
step in `sun_steps` (all coordinates in metres in one shared ENU frame):

```json
{
  "meshes": [
    {
      "id": "wall",
      "role": "subject",
      "positions": [-5, -5, 0, 5, -5, 0, 5, -5, 15, -5, -5, 15],
      "indices": [0, 1, 2, 0, 2, 3]
    }
  ],
  "samples": [
    {
      "id": "s1",
      "owner_id": "neighbor-1",
      "owner_role": "neighbor",
      "position": [0, 0, 2],
      "normal": [0, -1, 0]
    }
  ],
  "sun_steps": [
    {
      "label": "2026-06-21T12:00:00Z",
      "direction_enu": [0, -0.5, 0.866],
      "weight_hours": 1
    }
  ]
}
```

`role` and `owner_role` accept `"subject"`, `"terrain"`, or `"neighbor"`.
`direction_enu` points from the ground toward the sun (`[east, north, up]`).
In the CLI, you can omit `sun_steps` and supply `ephemeris`
(`date`, `latitude`, `longitude`, optional `step_minutes`, default `30`) to
generate a day's steps automatically. Optional `max_allowed_neighbor_loss_hours`
flags neighbors whose lost sun hours exceed the threshold.

### Finite camera replay

Run `ifc-lite site-context --camera-trace trace.json --tileset-origin https://example.org --out report.json` to run a finite decoded
3D Tiles window session. Requires an explicit `--tileset-origin` (HTTPS, or HTTP for localhost only); embedded URL credentials,
cross-origin URLs and HTTP redirects are refused before or during transport. Replace the example origin and tileset URL with the same real origin and a tileset that declares `gml_id`. For example:

```json
{"version":1,"url":"https://example.org/tileset.json","identityProperty":"gml_id","frames":[{"bounds":[7.4,46.9,7.41,46.91],"maxGeometricError":10}]}
```

A source-declared identity column is required. Traversal and decoding use the
existing 3D Tiles reader. Network requests/bytes, encoded LRU cache, decoded
residency, lifetime identities and update count remain finite across the entire
trace. A complete next query replaces atomically; failed or partial queries keep
the previous view. IDs survive eviction and are never recycled within a session.
Exhaustion requires a fresh scene/session or narrower request. The report measures
headless decoded residency; it does not measure GPU/codec heaps or establish
progressive per-child viewer streaming. An application sink must reserve actual
renderer allocations before its atomic adoption.

### Finite elevation materialization

Request the region and provider overview explicitly, independently of camera
cache contents, using either the pinned catalog or an explicit `--elevation-service`
relay (refusing credentials, redirects and pre-existing output directories):

```json
{"version":1,"provider":"copernicus-pilot","bounds":[18.423,-33.926,18.425,-33.924],"imageIndex":3}
```

```bash
ifc-lite site-context --materialize-elevation request.json --elevation-service http://localhost:18080/api/context/elevation --out new-package --json
ifc-lite site-context --verify-frozen new-package --json
```

Omit `--elevation-service` to use the finite committed catalog directly. The
viewer and CLI share the same snapshot adapter, existing geo operations and Rust
height-grid mesher. A single snapshot must fit one UTM/hemisphere applicability
partition. The output contains exact rendered bytes, source releases/pins,
requested bounds and overview, notices and gap/seam declarations. It preserves
source EGM2008 heights and does not claim survey accuracy or raw transformation
reproduction. A materialization with no received mesh is refused.

The new package's `manifest.json` is the atomic completion marker. Snapshot bytes
and a pending manifest are read back and verified before that marker appears;
interrupted packages without it cannot replay as complete. Existing output
packages are never overwritten. Offline replay needs no upstream source access;
application assets still need to be available locally. Rights denial/unknown
permissions continue to block freezing.

## Official aerial images on worldwide terrain

Under the Natural style, terrain from the Worldwide panel shows aerial images from
the public service that covers the whole of it. The browser reads them directly
from that service. The provider's credit, linked to the provider and to the
licence, stays in the viewport while the images show.

| Area | Provider and host | Sharpest level | Licence | Credit shown |
| --- | --- | --- | --- | --- |
| Netherlands | PDOK, `service.pdok.nl` | 21 (8 cm) | [CC BY 4.0](https://www.nationaalgeoregister.nl/geonetwork/srv/api/records/bc9b2d88-9d6b-46c9-ad0e-23f0b7da657c) | Beeldmateriaal.nl |
| Austria | basemap.at, `mapsneu.wien.gv.at` | 20 (30 cm) | [CC BY 4.0](https://basemap.at/en/) | Data source: basemap.at |
| Metropolitan France | IGN, `data.geopf.fr` | 19 (20 cm) | [Licence Ouverte](https://www.data.gouv.fr/pages/legal/licences/etalab-2-0) | Institut national de l'information géographique et forestière (IGN) |
| Spain | IGN Spain (PNOA), `www.ign.es` | 20 | [CC BY 4.0](https://www.ign.es/wmts/pnoa-ma?request=GetCapabilities&service=WMTS) | CC BY 4.0 scne.es |
| Berlin | Geoportal Berlin, `gdi.berlin.de` | 19 (20 cm) | [dl-de/zero-2-0](https://gdi.berlin.de/services/wms/truedop_2026?request=GetCapabilities&service=WMS) | Geoportal Berlin, Digitale farbige TrueOrthophotos 2026 (DOP20RGBI) |
| USA without Alaska | USGS, `basemap.nationalmap.gov` | 16 (about 2 m) | [Public domain](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | Map services and data available from U.S. Geological Survey, National Geospatial Program. |

The level is lowered until the images fit one texture, lie flat on the terrain
within half a pixel, and exist for the whole terrain. A blank answer is never
shown as an image. Everywhere else nothing is requested: the terrain stays plain
and a message says that no openly licensed images are available there. Sites with
Swiss context data keep SWISSIMAGE. Turning off `privacy.third-party` stops all
of these requests. You can still drape your own image file or tile address.

## Japan GSI terrain

With no elevation service configured, loading worldwide terrain near the Japanese
islands requests up to four [GSI DEM10B tiles](https://maps.gsi.go.jp/development/ichiran.html)
from the Geospatial Information Authority of Japan (GSI), at `cyberjapandata.gsi.go.jp`. The browser sends zoom 14 tile addresses for the
gridded site box, without credentials or a referrer. There is no request during
planning. The request limit is 256 KiB per PNG and ten seconds for the set.
The routing boxes cover the main islands and several outlying chains. They
do not certify local coverage. If a tile fails or the grid centre has no
height, the viewer tries the worldwide path for the whole area and names the
reason with the loaded terrain. Gaps in a
usable grid remain open and the viewer marks coverage as partial. As with
worldwide terrain, a request must fit within a single UTM zone.

The [GSI elevation PNGs](https://maps.gsi.go.jp/development/demtile.html) encode
metres to two decimal places from a nominal 10 m mesh. That encoding does not
establish centimetre accuracy. The viewer projects [tile pixel centres](https://maps.gsi.go.jp/development/siyou.html)
from the Web Mercator grid into local UTM, treating JGD2024 longitude and
latitude as WGS84 for preview. Heights remain relative to [Tokyo Bay or a local
island mean sea level](https://www.gsi.go.jp/sokuchikijun/hyoko2024rev-QA.html).
The epoch and vertical CRS are unverified. No project datum shift is applied.
These are approximate terrain heights for display. The grid does not provide
survey control or building heights.

The package exposes `JAPAN_GSI_TERRAIN.covers(bounds)` as a routing hint and
`JAPAN_GSI_TERRAIN.prepare(options)` for the bounded snapshot. Keep the processed
credit in `JAPAN_GSI_TERRAIN.credit` linked to the GSI tile list while displaying
the terrain. Only real-time display is assumed. Offline export is disabled and
other uses need separate review.

## Browser-direct worldwide relief and optional scoped service

Without any operator service configured (`VITE_ELEVATION_SERVICE_URL` unset), the
Worldwide panel tries GSI first in Japan. Its worldwide path reads public Mapterhorn
Terrarium tiles (`https://tiles.mapterhorn.com`, Copernicus 30 m worldwide and
open national models where published) under finite request/byte/sample caps, and
falls back automatically to Copernicus GLO-30 COG range reads via Microsoft
Planetary Computer (`https://planetarycomputer.microsoft.com` anonymous SAS token
and `https://elevationeuwest.blob.core.windows.net`) if primary terrain tiles are
unavailable. Setting `VITE_ELEVATION_SERVICE_URL=planetary-computer` selects
Planetary Computer directly. Browser-direct requests still depend on upstream
public networks and `privacy.third-party`, carry approximate EGM2008/source-datum
warnings, and make no guarantee of universal coverage, unlimited traffic, or zero
upstream cost.

When an operator configures `VITE_ELEVATION_SERVICE_URL` to a scoped relay route
(for example `/api/context/elevation` or a trusted HTTPS prefix; HTTP allowed for
localhost development), the browser uses that service instead of direct public
tiles. On the existing Rust server, `IFC_LITE_ELEVATION_RELAY=1` enables
`GET /api/context/elevation/{source_id}?start=N&end=M`. It accepts only the shared
admitted-source catalog, caps each range at 2 MiB and concurrent transfers at four,
and enforces a 15-second whole-transfer deadline. Exact ETag, source length, range
and body length are required; arbitrary URLs, forwarded client headers, redirects
and full-file fallback are refused. The route uses the server's existing bearer
policy and configured CORS origins, with readable range validators. It is off by
default and has no public unauthenticated exception. Bearer-protected deployments
require a credential integration; the current worker does not embed or forward a
bearer secret and reports protected/unavailable service rather than bypassing
authentication.
Source URLs, original EGM2008 heights, DSM classification, uncertainty and licence
notices remain attached. An operator-prepared global catalog supplies individually
pinned Copernicus objects through bounded AOI queries. The committed two-tile
catalog remains a development default; see the server guide for preparation and
activation. Independent tile grids retain open pixel-centre seams; ocean and
polar raster coverage remain unqualified.

Received coverage uses the shared Rust planner only after all requested samples
are decoded, finite and usable within pixel centres with an unclipped halo.
Nodata, unavailable runtime, partial responses or incompatible surface/height
identity preserve baseline planning patches. The snapshot records the result and
shows source-query completeness separately from survey accuracy. Geometry bounds
and catalog hints are never completion certificates. Complete terrain with an
explicit matching surface/datum/sampling identity may replace the actual received
triangle footprint of earlier terrain. Hidden, partial, incompatible or removed
regional sources retain or restore baseline geometry. Unknown identity never
authorizes removal; a dataset rectangle never removes neighboring buildings.


### Browser-direct Overture footprints and optional prepared service

Without `VITE_FOOTPRINT_SERVICE_URL`, the Worldwide panel reads public Overture
Maps GeoParquet building and building-part releases directly in the browser via
bounded HTTP range requests (`https://stac.overturemaps.org` and
`https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/...`),
producing the same `context-footprint-intermediate-v1` schema as the operator
service, seating massed buildings on Mapterhorn terrain (with Copernicus
fallback; if terrain ground is unavailable, 3D placement is suppressed with an
explicit warning instead of placing buildings at Z=0 while retaining any
existing placed layers, and Flat 2D plan mode remains available), and preserving
ODbL 1.0 attribution and source records.

When an area contains no above-ground Overture buildings, `readOvertureFootprints`
resolves with an explicit empty `context-footprint-intermediate-v1` result
(`features: []`, `complete: true`) carrying a structured diagnostic —
`overture-buildings-empty` when no buildings exist in the query box, or
`overture-buildings-underground-only` (with a positive integer `count`) when only
underground buildings were omitted — rather than throwing an exception. In the
viewer, the Worldwide panel shows a localized inline notice scoped to the
requesting model without error reporting or hiding any retained buildings layer,
and skips terrain lookup when there are no footprints to seat; standalone
dropped empty `.context.glb` files still fail with `no-geometry` instead of
loading an empty model. Real Overture failures (network/HTTP errors, missing or
duplicate IDs, unreadable geometry, or request/row caps) still fail and report.

An `IfcLiteContextSource` descriptor can also target an operator's bounded local
GeoParquet preparation service when the host configures
`VITE_FOOTPRINT_SERVICE_URL` (`/api/context/footprints` for a same-origin route):

```json
{"type":"IfcLiteContextSource","version":1,"provider":"prepared-footprints","bounds":[-71.068,42.353,-71.058,42.363],"targetCrs":"EPSG:32619"}
```

Descriptor files cannot name URLs, paths or credentials. When an operator service
is configured, the worker verifies the artifact SHA-256 before using the shared
intermediate adapter and canonical loader. In the panel, a configured service needs a
declared height system, and its 3D modes need terrain loaded first. A descriptor without a
`massing` mode is explicitly a planar visualization: nullable source heights remain
properties, and Z=0 is not measured ground. All use permissions remain unknown; preview does not grant permission for
export, offline or persistent cache. Frozen export remains refused until those
permissions are explicitly allowed. Source notices and rights-review warnings
remain visible. The [Server Guide](server.md#pinned-elevation-catalog-preparation) describes opt-in fixed-manifest configuration.
