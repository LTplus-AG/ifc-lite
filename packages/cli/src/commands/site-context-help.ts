/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const SITE_CONTEXT_HELP = `
  ifc-lite site-context — finite context snapshots, source previews, site analysis, camera replay and offline packages
  Swiss generation: terrain, parcel and neighbouring buildings as one GLB (EPSG:2056 / LN02)

  Usage:
    ifc-lite site-context <model.ifc> --out context.glb [options]
    ifc-lite site-context --centre E,N --out context.glb [options]
    ifc-lite site-context --egrid CH... --out context.glb [options]
    ifc-lite site-context --inspect context.glb [--json]
    ifc-lite site-context --freeze context.glb --out new-package-directory [--json]
    ifc-lite site-context --verify-frozen package-directory [--json]
    ifc-lite site-context --import-city-model source.city.json --out context.glb [--json]
    ifc-lite site-context --import-footprints prepared.json --target-crs EPSG:32632 [--massing planar|source-heights|estimated] --out context.glb [--json]
    ifc-lite site-context --plan-corridor corridor.json --out plan.json [--json]
    ifc-lite site-context --earthworks request.json --out report.json [--out-landxml graded.xml] [--json]
    ifc-lite site-context --solar-shadow request.json --out report.json [--json]
    ifc-lite site-context --certify-controls request.json --out receipt.json [--json]
    ifc-lite site-context --camera-trace trace.json --tileset-origin https://tiles.example --out report.json [--json]
    ifc-lite site-context --materialize-elevation request.json --out new-package-directory [--elevation-service URL] [--json]

  The centre comes from the model's IfcMapConversion (Eastings/Northings), which must be
  in EPSG:2056 ("CH1903+ / LV95" and other names that resolve to it are accepted). Another
  CRS @ifc-lite/geo can transform (e.g. LV03) has only its centre point reprojected. The
  model's rotation and scale are never applied: the context is placed against the model by
  the viewer. A stated vertical datum other than LN02 is refused. A model without a
  map conversion is refused; pass --centre E,N instead, or add the map conversion first.

  Options:
    --radius M          Half the side of the square site in metres (default 150, max 5000)
    --layers L,...      Any of terrain,parcel,buildings,vegetation (default terrain,parcel)
    --subject-egid N    The model's own building in the buildings layer, by its EGID
    --tile-requests N   Request budget of the buildings tile read (default 64; cache hits are free)
    --resolution R|auto Terrain node spacing in metres (default auto: max(0.5, 2·radius/500))
    --format 1|2        Export schema (default 1; viewer supports both schemas)
    --import-city-model F  Prepare local CityJSON or .gml CityGML as a format-2 snapshot offline
    --import-footprints F Import a prepared footprint intermediate (--massing planar|source-heights|estimated)
    --plan-corridor F   Plan bounded corridor windows across qualified frames via shared Rust core
    --earthworks F      Compute analytical cut/fill volumes, graded TIN mesh and optional LandXML 1.2.
                        Cut, fill and net are for the pads only; the slopes around them are separate
    --out-landxml F     Optional LandXML 1.2 TIN file written alongside --earthworks, stamped with the
                        current UTC date and time unless the request sets landxml_date and landxml_time
    --solar-shadow F    Run neighborhood solar/shadow occlusion analysis (Context-on-BIM & Right-to-Light)
    --certify-controls F Certify survey control residuals and emit a deterministic SHA-256 placement receipt
    --target-crs EPSG:N  Required projected metre CRS for --import-footprints; conversion accuracy unknown
    --camera-trace F    Replay 1–256 explicit camera windows with cumulative network and residency caps
    --tileset-origin U  Required trusted origin for --camera-trace (HTTPS, or HTTP for localhost; no credentials/redirects)
    --materialize-elevation F  Fetch a finite region/overview into a verified NEW frozen package
    --elevation-service URL   Explicit operator relay used for catalog selection and bounded ranges
    --freeze F          Freeze permitted rendered bytes plus a verified manifest into a NEW --out directory
    --verify-frozen D   Verify a frozen package offline without writing
    --inspect F         Inspect a local GLB offline; accepts only --json alongside it
    --out F             The GLB/JSON to write, or NEW directory with --freeze/--materialize-elevation
    --json              Print the summary as JSON
    --cache-dir D       Response cache (default $XDG_CACHE_HOME/ifc-lite/geodata)
    --offline           Use only the cache directory; no network requests
    --rate R            Requests per second per host (default 5)

  Buildings: whole swissBUILDINGS3D buildings whose footprint touches the site square, each with a
  roof and a wall part. With a model, the building it stands in is marked "subject" (by
  --subject-egid, else by overlap with the plan rectangle spanned by the model's element placements);
  it is kept, not removed.

  Vegetation: VECTOR25 hedges and tree rows as 1 m terrain-draped ribbons. VECTOR25 records
  lines without width or species, and its data status is 1998-2006.

  Data: swissALTI3D, swissBUILDINGS3D and VECTOR25 (© swisstopo) and the cantonal cadastral web map
  (© Cadastral surveying and the cantons; terms unverified: check the canton's terms before
  redistributing). Show the attribution printed for each layer wherever the context is shown.
`;
