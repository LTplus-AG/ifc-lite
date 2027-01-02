# @ifc-lite/site-context

## 0.7.0

### Minor Changes

- [#15988](https://github.com/LTplus-AG/ifc-lite/pull/15988) [`c7f1704`](https://github.com/LTplus-AG/ifc-lite/commit/c7f1704a6a56fe1a9276f18aaa8d2dbec920dc87) Thanks [@louistrue](https://github.com/louistrue)! - Added `readTerrainTile` and `readStreetMapTile` for hosts that stream worldwide terrain and streets tile by tile, with `TERRAIN_GLOBAL_ZOOM`, `TERRAIN_MAX_ZOOM`, `STREETSCAPE_ZOOM`, `MAPTERHORN_CREDIT` and `OSM_STREETSCAPE_CREDITS` ([#14678](https://github.com/LTplus-AG/ifc-lite/issues/14678)).

- [#16000](https://github.com/LTplus-AG/ifc-lite/pull/16000) [`5bd429e`](https://github.com/LTplus-AG/ifc-lite/commit/5bd429e0ed91cf17fe503633eece23e31d8e2dc3) Thanks [@louistrue](https://github.com/louistrue)! - Add `JAPAN_GSI_TERRAIN` for bounded browser reads of the GSI DEM10B elevation PNGs of the Geospatial Information Authority of Japan. The viewer tries them for sites in Japan when no elevation service is configured, and loads the worldwide terrain for the whole area when they are unavailable. The preview keeps source heights unconverted and records the processed-data credit, missing samples and display-only use.

- [#16001](https://github.com/LTplus-AG/ifc-lite/pull/16001) [`1d17720`](https://github.com/LTplus-AG/ifc-lite/commit/1d177203b38152686b12755a6eac945e03f31a7e) Thanks [@louistrue](https://github.com/louistrue)! - Add Montréal official CityGML 2.0 LoD2 buildings (`montreal-lod2`) and 2015 bare-earth MNT terrain (`montreal-mnt`) site-context providers in NAD83(CSRS) MTM zone 8 (`EPSG:2950`) / CGVD28 (`EPSG:5713`) with bounded HTTP Range reads, explicit datum verification, honest partial-coverage reporting, and CC BY 4.0 Ville de Montréal / Données Québec attribution.
  
  These readers are for code that uses the package. The Site context panel in the IFClite viewer does not offer or request either source: the worldwide catalogue marks both as `degraded` until a `montreal-download-transport` exists. Only a context source file that names one makes the viewer ask `donnees.montreal.ca`.

- [#16046](https://github.com/LTplus-AG/ifc-lite/pull/16046) [`ff41cbc`](https://github.com/LTplus-AG/ifc-lite/commit/ff41cbcfe006425bcdcea2b4824a1d313d550f83) Thanks [@louistrue](https://github.com/louistrue)! - Add Prague IPR Praha CityGML 2.0 LoD2/LoD3 buildings (`prague-lod2`) and bare-earth LiDAR TIN DTM (`prague-dtm`) providers in S-JTSK (`EPSG:5514`) / statutory Baltic 1957 (`Bpv`, `EPSG:8357`) with bounded streaming reads, explicit datum verification, and CC BY 4.0 attribution (`data base © IPR Praha`).
  
  These readers are for code that uses the package. The IFClite viewer does not offer or request either source: its worldwide catalogue marks both as `degraded` until a `prague-download-transport` exists.

### Patch Changes

- Updated dependencies [[`1d17720`](https://github.com/LTplus-AG/ifc-lite/commit/1d177203b38152686b12755a6eac945e03f31a7e), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf)]:
  - @ifc-lite/geo@0.4.3
  - @ifc-lite/data@7.6.1

## 0.6.0

### Minor Changes

- [#15757](https://github.com/LTplus-AG/ifc-lite/pull/15757) [`0e99b4a`](https://github.com/LTplus-AG/ifc-lite/commit/0e99b4a1360c9eccf7122121fbd3c2206c8186b6) Thanks [@louistrue](https://github.com/louistrue)! - Add `loadAustriaTerrain`, which reads the measured Austrian terrain model of the BEV in EPSG:3035 and EVRF2000 Austria heights (EPSG:9274). It reads byte ranges of the published files directly from the BEV, at 1 to 4 m depending on the area. With `heights` it also serves projects with Trieste heights (EPSG:5778) and, in Vienna, Wiener Null (EPSG:8881), converted with the BEV's official height grid (EPSG:9275, stated accuracy 5 cm). Land outside the model or the grid stays open and is reported. The worldwide context catalogue lists this terrain.

- [#15825](https://github.com/LTplus-AG/ifc-lite/pull/15825) [`b9e90cb`](https://github.com/LTplus-AG/ifc-lite/commit/b9e90cb6c5f4e66511228925860e694b7652d123) Thanks [@louistrue](https://github.com/louistrue)! - Dense Dutch areas now load their detailed 3DBAG buildings completely more often, for example all of them within 200 m of the Dam in Amsterdam. `fetchThreeDBagArea` uses the snapshot's metadata allowance for each building instead of one fixed limit for the whole area, may take 60 seconds overall (30 seconds per request), and supports `requireAll: true` with `THREE_D_BAG_AREA_INCOMPLETE`. When 3DBAG still cannot cover a whole area, the viewer fills the area with simpler worldwide buildings using estimated heights, and buildings that stand in for any detailed source now always use estimated heights rather than a height setting chosen at another site.

- [#15749](https://github.com/LTplus-AG/ifc-lite/pull/15749) [`7a29d2a`](https://github.com/LTplus-AG/ifc-lite/commit/7a29d2af5b10392aebe59f99e7ecebdf87216573) Thanks [@louistrue](https://github.com/louistrue)! - Add `loadDutchTerrain`, which reads the measured Dutch terrain model AHN4 from PDOK in RD New and NAP heights. Gaps under buildings and on water are interpolated up to 100 m and reported; wider ones stay open. The worldwide context catalogue lists this terrain.

- [#15834](https://github.com/LTplus-AG/ifc-lite/pull/15834) [`9cd836a`](https://github.com/LTplus-AG/ifc-lite/commit/9cd836a552658a42b0c1b7b707d80babd1e66cc4) Thanks [@louistrue](https://github.com/louistrue)! - `loadEnglandContext` and `loadEnglandSurface` accept up to 1,120 m per side instead of 1,000 m. Terrain for an area over 1,000 m is read from the 2 m overview in the source files, and the issue `england-terrain-2m` says so. Smaller areas, and the surface model at any size, are read at 1 m as before.

- [#15834](https://github.com/LTplus-AG/ifc-lite/pull/15834) [`9cd836a`](https://github.com/LTplus-AG/ifc-lite/commit/9cd836a552658a42b0c1b7b707d80babd1e66cc4) Thanks [@louistrue](https://github.com/louistrue)! - Buildings in England whose source states no height can be measured instead of estimated. `loadEnglandSurface` reads the Environment Agency's first-return surface model in byte ranges, and `contextSnapshotFromFootprintIntermediate` takes it as `surface`: the height is the median of the surface inside the outline, less the ground. Measured buildings have the `height_provenance` `measured-surface-model`; stated heights stay as they are, and outlines that cannot be measured are estimated as before and say why. The snapshot counts both and credits the survey.

- [#15937](https://github.com/LTplus-AG/ifc-lite/pull/15937) [`25377ed`](https://github.com/LTplus-AG/ifc-lite/commit/25377edf50a3c0665188bfb573749759d0366f4b) Thanks [@louistrue](https://github.com/louistrue)! - Read mapped railway and urban rail lines as a separate site plan layer. Preserve bridge and tunnel grades without assigning ground heights.

- [#15932](https://github.com/LTplus-AG/ifc-lite/pull/15932) [`e88a995`](https://github.com/LTplus-AG/ifc-lite/commit/e88a9958c9ccfc2f1fcd90a91ae281f2a06e70a1) Thanks [@louistrue](https://github.com/louistrue)! - Read the City of Vienna's building block model (Baukörpermodell, LoD1.4) directly from data.wien.gv.at in Wiener Null (EPSG:8881) and Trieste heights (EPSG:5778), paired with BEV Austrian terrain.

### Patch Changes

- [#15755](https://github.com/LTplus-AG/ifc-lite/pull/15755) [`2b83bc3`](https://github.com/LTplus-AG/ifc-lite/commit/2b83bc37633b73cd7588facf40aab8052f54c3f2) Thanks [@louistrue](https://github.com/louistrue)! - Outside Switzerland, the roads of the 2D site plan are also drawn on the loaded terrain in 3D. They follow its surface and stop where it has a gap or ends. Only the outline of the road is drawn, not the borders between neighbouring road areas: dark grey on a plain ground, light with a dark edge on aerial images, in every theme. Buildings hide the roads behind them. Bridges and tunnels stay in the plan only. Where an area holds more than can be drawn, the roads nearest to the site come first, and the Site panel states how far they reach and what was left out.
  
  `Renderer.setLineOverlay` has a new independent channel, `roads`, which never changes the scene bounds. It is drawn 2 CSS pixels wide and 0.01 % of its distance in front of the terrain, 6 cm at 600 m.
  
  `Renderer.setOverlayTheme` takes the optional `roads`: the colour of the `roads` line channel (`line`) and, if wanted, of an edge of 1 CSS pixel (`casing`). Without `roads` the channel takes the overlay line colour and has no edge. The other channels do not change.
  
  `readOsmStreetscape` reads OpenStreetMap's `layer` too: a road above or below another one is reported as elevated or subsurface also where no bridge or tunnel is tagged.

- [#15821](https://github.com/LTplus-AG/ifc-lite/pull/15821) [`17acdf0`](https://github.com/LTplus-AG/ifc-lite/commit/17acdf0766431718ea3a2bf6011abfdd08397490) Thanks [@louistrue](https://github.com/louistrue)! - Reduce allocations during coordinate transforms and elevation sampling, and speed up terrain tile lookups and flood boundary searches.

- [#15805](https://github.com/LTplus-AG/ifc-lite/pull/15805) [`af06584`](https://github.com/LTplus-AG/ifc-lite/commit/af06584b38d9e3e43cdbe63b7b66d2268d06a5b4) Thanks [@louistrue](https://github.com/louistrue)! - Reduce temporary allocations and redundant buffer copies during terrain chunk and skirt meshing, building mesh welding and orientation, and site-context GLB encoding and decoding without changing outputs.
- Updated dependencies [[`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`17acdf0`](https://github.com/LTplus-AG/ifc-lite/commit/17acdf0766431718ea3a2bf6011abfdd08397490), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/data@7.6.0
  - @ifc-lite/geo@0.4.2

## 0.5.0

### Minor Changes

- [#15171](https://github.com/LTplus-AG/ifc-lite/pull/15171) [`4988e11`](https://github.com/LTplus-AG/ifc-lite/commit/4988e11be21471e4d0cc22302142a5a6624b2718) Thanks [@louistrue](https://github.com/louistrue)! - `readOvertureFootprints` now resolves with an explicit empty building footprint result carrying structured diagnostics (`overture-buildings-empty`, or `overture-buildings-underground-only` with `count`) when Overture Maps lists no above-ground buildings in the requested area instead of throwing an exception, and `contextSnapshotFromFootprintIntermediate` validates empty-feature snapshots and rejects invalid diagnostic counts. In the viewer, handled empty Overture areas complete cleanly in the activity tray with `published = false` and show a localized inline notice scoped to the requesting anchor without reporting an error or hiding a retained buildings layer ([#15131](https://github.com/LTplus-AG/ifc-lite/issues/15131)).

- [#15150](https://github.com/LTplus-AG/ifc-lite/pull/15150) [`e9de7e2`](https://github.com/LTplus-AG/ifc-lite/commit/e9de7e2f2fcb4207ae0f22c9b91c589a5f20bb19) Thanks [@louistrue](https://github.com/louistrue)! - New `readTerrainHeight` reads the terrain height at one WGS84 point from the finest published Mapterhorn tile. It returns the height, whether it comes from a detailed national or regional model, and the credit, or `null` where no terrain is published or a pixel around the point is damaged or transparent. Points at the date line are read from the tiles on both sides.

### Patch Changes

- [#15339](https://github.com/LTplus-AG/ifc-lite/pull/15339) [`d6eebe9`](https://github.com/LTplus-AG/ifc-lite/commit/d6eebe981128376d80fc36e2c5c3713c3571ed56) Thanks [@louistrue](https://github.com/louistrue)! - Detailed 3DBAG buildings load again in the Netherlands. The publisher now redirects `api.3dbag.nl` to `archive.3dbag.nl`, and the loader refuses redirects, so every request failed. Requests go straight to the current address.

- [#15213](https://github.com/LTplus-AG/ifc-lite/pull/15213) [`5e4044b`](https://github.com/LTplus-AG/ifc-lite/commit/5e4044b9656911b5593af75ec5532ca82665e95f) Thanks [@louistrue](https://github.com/louistrue)! - Worldwide terrain takes no height from a transparent or damaged pixel ([#14828](https://github.com/LTplus-AG/ifc-lite/issues/14828)). A pixel without a value was read as 32,768 m below sea level, which put a hole in the terrain and a wrong ground height under buildings near it. Such points are now marked as missing.
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`bf69a6c`](https://github.com/LTplus-AG/ifc-lite/commit/bf69a6c79b8318d965ac8abf3c2fbb9e0e0b52bb), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`5dc8d3f`](https://github.com/LTplus-AG/ifc-lite/commit/5dc8d3f02c384952c33ec843a66e66e090383d8b), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0
  - @ifc-lite/geo@0.4.1
  - @ifc-lite/solar@1.15.7

## 0.4.0

### Minor Changes

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded 3DBAG building-area queries with page-local transforms, stable BAG identities, source attribution, and explicit partial coverage. The single-building lookup remains available. Decoder notes on geometry that is in the model become one issue per kind.
  
  Expose the 3DBAG-specific display parser through the lazy WASM extras bundle.

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Add official Berlin LoD2 buildings and DGM1 terrain adapters with bounded area loading, native DHHN2016 heights, and explicit source coverage.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - Add `readBerlinStreetscape`, a bounded reader of the city's roads, water, bridge traces and street trees.

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Match a projected project envelope to a unique context building for reversible subject exclusion.

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Admit whole 3DBAG parent groups that fit the remaining snapshot budget.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - Add two Dutch readers for data of the Kadaster: `readBgtContext` for streets, water, bridges and trees, and `readDutchBagFootprints` for the outlines of standing buildings.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - Add `loadEnglandContext`, which reads the measured 1 m terrain of the Environment Agency in bounded ranges, in British National Grid and Ordnance Datum Newlyn. The worldwide context catalogue lists this terrain.

- [#14497](https://github.com/LTplus-AG/ifc-lite/pull/14497) [`f3dfb98`](https://github.com/LTplus-AG/ifc-lite/commit/f3dfb98411b1ec59ab88d03e9c3115e0fd46f10f) Thanks [@louistrue](https://github.com/louistrue)! - Compute cut and fill volumes for grading pads on a terrain mesh through the context WASM runtime, site-context API and CLI. Optionally return a graded mesh and export a LandXML 1.2 surface. The volumes cover the pads; the slopes around them are reported separately. When the context core refuses a request, the promise now rejects with an `Error` that carries the reason instead of a plain string.

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Add a bounded Helsinki elevation loader with catalogue discovery, N2000 height provenance and explicit partial coverage.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - Add `loadHelsinkiVectors`, a bounded reader of Helsinki's building outlines and street areas.

- [#14515](https://github.com/LTplus-AG/ifc-lite/pull/14515) [`09ab1d1`](https://github.com/LTplus-AG/ifc-lite/commit/09ab1d13d9ce1530cdd62d1692fd1c4ea8d7b9ab) Thanks [@louistrue](https://github.com/louistrue)! - `matchContextSubject` accepts any project outline instead of only a rectangle, and matches a context building together with its parts. Each match lists the features of the building in `indices`.
  
  The parcel at a footprint is now looked up at the exact centre of the footprint, also when it has many corners. Before, rounding could move that point by several metres.

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded mainland France site-context loading from IGN BD TOPO and RGE ALTI, preserving Lambert-93 and IGN69, courtyard openings, source attribution, and partial coverage.
  
  Improve dense-area coverage and cold loading with compact concurrent IGN queries and reusable viewport tiles. Add visual streetscape inputs from IGN roads and water surfaces, plus inventoried municipal tree locations for sites in and right beside Paris.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - Add `readOsmStreetscape`, a bounded reader of OpenFreeMap streets, water, bridges and vegetation for what municipal and national sources leave out.
  
  Add `streetscapeCredits`, which names the services a street-plan query contacts with the links their licences ask for, and `nearCountry`, a coarse outline check that keeps sites in neighbouring countries away from Dutch and French national services.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - Add `readViennaTrees`, a bounded reader of Vienna's municipal tree inventory.

### Patch Changes

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - The Berlin building layer no longer says it is complete when the CityGML decoder read no building in a page and marked that page as incomplete. The page is named in the coverage reasons and in the issues.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - The metadata limit of the Berlin building layer grows with the number of buildings, by the same rule as the snapshot validation, because more of their attributes are kept. The message for a page above the limit says that its metadata is too large.

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Bound individual 3DBAG pages and spread dense area queries across deterministic quadrants. Keep admitted building geometry with explicit coverage gaps when later requests fail or exhaust the query budget.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - City model import keeps more of a valid source file and says what it leaves out:
  
  - `parseCityGmlBytes` no longer refuses a CityGML file because it has more than 1,000 unsupported objects, such as trees, or more than 1,000 other problems. Unsupported objects are now one `unsupported_city_object` diagnostic per type, with their number. Unsupported objects in `gml:featureMember` and `gml:featureMembers` are reported too; `complete` used to stay `true`. A member that links to a building of the same file is no longer reported as unresolved. At most 1,000 problems are listed, and a last `diagnostics_not_listed` diagnostic gives the number of any others as `count`.
  - `parseCityGmlBytes` keeps every value of a repeated property. The attribute still holds the last value; the earlier ones are in a new `earlierValues` list. It also keeps `genericAttributeSet`, with its members in `attributes` and no `value`, and the unit (`uom`) of a `measureAttribute`. A generic attribute without a name or a value is reported as `attribute_refused`, with the members of a set without a name, and `complete` is then `false`.
  - `parseCityJsonBytes` reports a geometry without a `lod` that it leaves out, beside one that has a `lod`, as `missing_lod`, and `complete` is then `false`. It used to skip the geometry without a message. There is one diagnostic per object, with the number of geometries. A `GeometryInstance` is always reported as `unsupported_geometry`. `parseThreeDBagCityJsonBytes` follows the same rules.
  - `contextSnapshotFromCityModel` passes the `count` of a diagnostic on to the layer issue.
  - `encodeContextSnapshotGlb` allows more metadata for a snapshot with more features: what the snapshot validation allows, and 16,000,000 on top for names, IDs and issues. A large city that was valid could fail at a fixed limit of 16,000,000. `freezeContextSnapshot` no longer has that fixed limit either; its limits of 16 MiB of JSON, 100,000 objects and lists in it, and a manifest of 1 MiB are unchanged. The error for a limit on metadata or geometry says which of them is too large.

- [#14515](https://github.com/LTplus-AG/ifc-lite/pull/14515) [`09ab1d1`](https://github.com/LTplus-AG/ifc-lite/commit/09ab1d13d9ce1530cdd62d1692fd1c4ea8d7b9ab) Thanks [@louistrue](https://github.com/louistrue)! - The site context controls now show which regions have detailed terrain and buildings and which height reference they need, before you place a model. Swiss layers can be shown and hidden one by one, like the worldwide ones, and each layer shows its status, notes and credits.
  
  A large file that is only streamed, or a model that is still loading, is no longer described as not georeferenced.
  
  When map footprints have no usable heights, the panel says how many were left out and offers "estimated 3D" or "flat 2D" instead of failing the load. If a city's own source had failed first, that is shown too.

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - The Berlin building layer says how many remarks are not listed, including those that the CityGML decoder itself left out.

- [#14487](https://github.com/LTplus-AG/ifc-lite/pull/14487) [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9) Thanks [@louistrue](https://github.com/louistrue)! - Register the bounded Dutch, French, Berlin, Helsinki, Vienna and England datasets in the worldwide context catalogue.
- Updated dependencies [[`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c), [`f3dfb98`](https://github.com/LTplus-AG/ifc-lite/commit/f3dfb98411b1ec59ab88d03e9c3115e0fd46f10f)]:
  - @ifc-lite/tiles3d@0.4.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/geo@0.4.0
  - @ifc-lite/geodata-ch@0.4.1

## 0.3.0

### Minor Changes

- [#14486](https://github.com/LTplus-AG/ifc-lite/pull/14486) [`9c6427d`](https://github.com/LTplus-AG/ifc-lite/commit/9c6427dd344c02a4e045efe956a78f80b7e4ed33) Thanks [@louistrue](https://github.com/louistrue)! - Worldwide building footprints now stand in the right place for models in a national grid that needs a datum grid, such as RD New (EPSG:28992) or the British National Grid (EPSG:27700). Before, they were drawn with an approximate shift: about 170 m off in Amsterdam and 2 m in London. The viewer loads the datum grid, and refuses the layer with a reason when the grid is not available.
  
  `contextSnapshotFromFootprintIntermediate`, `createElevationGridSampler` and `readTerrainGround` take an optional CRS engine that can load the grid. Without one they refuse such a target instead of approximating it. `ifc-lite site-context --import-footprints` runs offline and refuses it too; use a UTM zone there.

- [#14364](https://github.com/LTplus-AG/ifc-lite/pull/14364) [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc) Thanks [@louistrue](https://github.com/louistrue)! - Share the bounded COG transport from `@ifc-lite/geodata-ch` and add schema-2 provider-neutral context snapshots, declarative worldwide provider planning (Swiss, 3DBAG, PLATEAU Japan, Copernicus DEM, footprints), dateline elevation mosaics, rights-gated frozen offline packages, corridor planning, solar shadow analysis, and geodetic control certification in `@ifc-lite/site-context`.

- [#14395](https://github.com/LTplus-AG/ifc-lite/pull/14395) [`63559ab`](https://github.com/LTplus-AG/ifc-lite/commit/63559abdc963bff346ec9a18fcc0542196c9c9f7) Thanks [@louistrue](https://github.com/louistrue)! - Add browser-direct worldwide terrain (`prepareTerrainTileSnapshot`, `readTerrainGround`, Planetary Computer Copernicus GLO-30 catalog fallback) and public Overture GeoParquet footprint (`readOvertureFootprints`) providers with bounded transfers, strict URL/redirect guards, and Esri World Imagery default-off attribution gating in the viewer.

### Patch Changes

- Updated dependencies [[`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc), [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a)]:
  - @ifc-lite/tiles3d@0.3.0
  - @ifc-lite/geodata-ch@0.4.0
  - @ifc-lite/geo@0.3.0

## 0.2.0

### Minor Changes

- [#13364](https://github.com/LTplus-AG/ifc-lite/pull/13364) [`7bc2e72`](https://github.com/LTplus-AG/ifc-lite/commit/7bc2e72e3808067106b77c618c66cf5ba7c5db8a) Thanks [@louistrue](https://github.com/louistrue)! - New `vegetation` site-context layer: VECTOR25 hedges and tree rows (`ch.swisstopo.vec25-heckenbaeume`, now `VECTOR_LAYERS.hedgesAndTrees` with `© swisstopo` attribution) as 1 m ribbons draped on the terrain. VECTOR25 records lines without width or species, so the ribbon width is a display width and nothing else is inferred; the layer states the data status (1998-2006) and builds at most 2 000 000 triangles, the buildings layer's default cap, reporting itself incomplete when it stops. `ifc-lite site-context --layers` accepts `vegetation`. `SiteContextGeodata.features` is optional; without it the layer reports an error issue. The viewer draws a vegetation layer it is given but does not offer it in the panel yet.

### Patch Changes

- [#13419](https://github.com/LTplus-AG/ifc-lite/pull/13419) [`f962255`](https://github.com/LTplus-AG/ifc-lite/commit/f9622553a354954641a91a927d02a0074b5cf328) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.
- Updated dependencies [[`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d), [`ea0511e`](https://github.com/LTplus-AG/ifc-lite/commit/ea0511e2ae73a48a6c8d48fd03a0492d60729048), [`fc7c990`](https://github.com/LTplus-AG/ifc-lite/commit/fc7c9901e9c83a29bfd1bc7a31ca03e66d088742), [`cd8ebfa`](https://github.com/LTplus-AG/ifc-lite/commit/cd8ebfa8ce4507a72f54adcef4dee75b2a8fe5b4), [`1a3a9ea`](https://github.com/LTplus-AG/ifc-lite/commit/1a3a9ea7ce071dd4793c12e5f76a6796b444e62f), [`094908d`](https://github.com/LTplus-AG/ifc-lite/commit/094908dddc57de5013dacdd1fdb1059bf252ddfd), [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382), [`7bc2e72`](https://github.com/LTplus-AG/ifc-lite/commit/7bc2e72e3808067106b77c618c66cf5ba7c5db8a)]:
  - @ifc-lite/geo@0.2.1
  - @ifc-lite/tiles3d@0.2.1
  - @ifc-lite/geodata-ch@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`40dd89f`](https://github.com/LTplus-AG/ifc-lite/commit/40dd89f534f021f5ebfa6dca0ede28274adf168a)]:
  - @ifc-lite/geo@0.2.0

## 0.1.0

### Minor Changes

- [#10480](https://github.com/LTplus-AG/ifc-lite/pull/10480) [`059dbfa`](https://github.com/LTplus-AG/ifc-lite/commit/059dbfaa246b52415b1a284b6ee282365207d7be) Thanks [@louistrue](https://github.com/louistrue)! - The site context's `buildings` layer: neighbouring swissBUILDINGS3D buildings around the site, read through `@ifc-lite/tiles3d`'s swisstopo preset (injectable `reader`, `fetch` and `cache` under the new `buildings` option), converted to the site frame, wound outward with flat normals, and split into `roof` and `wall` parts (`SiteContextMesh.parts`). Each building is an `IfcBuilding` feature with attributes in `IfcLite_SiteContextBuilding` (`BUILDING_SET`); the model's own building is marked `subject: true` by EGID or footprint overlap (`SUBJECT_MIN_OVERLAP`). Ids are unique (`building:egid:<EGID>`, with `:uuid:<UUID>` added where the tiles split one building into several objects), every object of the subject is marked and kept past the caps, and the height check covers the kept buildings only. Whole buildings touching the site are kept, capped with reported truncation. The GLB carries parts, the subject flag and layer provenance as optional format-1 extras, so older files still decode. `summarizeSiteContext` reports buildings. CLI: `--layers terrain,parcel,buildings`, `--subject-egid`, `--tile-requests`, a subject footprint from the model's element placements, an on-disk tile cache, and buildings in the JSON summary. The document states what H0 is (`originHeight`: the terrain height at the centre, or `null` with the reason when no terrain was read; H0 is then 0 as a frame offset), also in the GLB and the summary. The CLI's subject footprint for a model in another CRS (e.g. UTM) converts every corner to EPSG:2056 instead of adding offsets at the converted origin.

- [#10480](https://github.com/LTplus-AG/ifc-lite/pull/10480) [`059dbfa`](https://github.com/LTplus-AG/ifc-lite/commit/059dbfaa246b52415b1a284b6ee282365207d7be) Thanks [@louistrue](https://github.com/louistrue)! - New `@ifc-lite/site-context`: swissALTI3D terrain and the cadastral parcel around a georeferenced Swiss site as one document in a local frame stated in EPSG:2056 / EPSG:5728 (`buildSiteContext`), written and read back exactly as a self-describing GLB (`encodeSiteContextGlb` / `decodeSiteContextGlb`), with attribution, issues and completeness per layer. New CLI command `ifc-lite site-context <model.ifc> --radius M --out context.glb [--json]` takes the centre from the model's map conversion (or `--centre E,N` / `--egrid CH…`), caches responses on disk and supports `--offline`. Every request goes through `swisstopoOnlyFetch` (also exported with `isAllowedSwisstopoUrl`, `SiteContextHostRefused` and `SWISSTOPO_HOSTS`): only swisstopo hosts, https, no redirects. A map unit that reads as metres is reported as assumed, because an unreadable `MapUnit` reads the same.

### Patch Changes

- Updated dependencies [[`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`f78f7e0`](https://github.com/LTplus-AG/ifc-lite/commit/f78f7e0b7a346981030ad5a1d7b7c951fb0e1c27), [`cec09a0`](https://github.com/LTplus-AG/ifc-lite/commit/cec09a0d99e5c098b6c8cb07f3fe10aad9945758)]:
  - @ifc-lite/geo@0.1.0
  - @ifc-lite/geodata-ch@0.2.0
  - @ifc-lite/tiles3d@0.2.0
