# @ifc-lite/geo

## 0.4.3

### Patch Changes

- [#16001](https://github.com/LTplus-AG/ifc-lite/pull/16001) [`1d17720`](https://github.com/LTplus-AG/ifc-lite/commit/1d177203b38152686b12755a6eac945e03f31a7e) Thanks [@louistrue](https://github.com/louistrue)! - Add Montréal official CityGML 2.0 LoD2 buildings (`montreal-lod2`) and 2015 bare-earth MNT terrain (`montreal-mnt`) site-context providers in NAD83(CSRS) MTM zone 8 (`EPSG:2950`) / CGVD28 (`EPSG:5713`) with bounded HTTP Range reads, explicit datum verification, honest partial-coverage reporting, and CC BY 4.0 Ville de Montréal / Données Québec attribution.
  
  These readers are for code that uses the package. The Site context panel in the IFClite viewer does not offer or request either source: the worldwide catalogue marks both as `degraded` until a `montreal-download-transport` exists. Only a context source file that names one makes the viewer ask `donnees.montreal.ca`.
- Updated dependencies [[`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf)]:
  - @ifc-lite/data@7.6.1

## 0.4.2

### Patch Changes

- [#15821](https://github.com/LTplus-AG/ifc-lite/pull/15821) [`17acdf0`](https://github.com/LTplus-AG/ifc-lite/commit/17acdf0766431718ea3a2bf6011abfdd08397490) Thanks [@louistrue](https://github.com/louistrue)! - Reduce allocations during coordinate transforms and elevation sampling, and speed up terrain tile lookups and flood boundary searches.
- Updated dependencies [[`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/data@7.6.0

## 0.4.1

### Patch Changes

- [#15299](https://github.com/LTplus-AG/ifc-lite/pull/15299) [`bf69a6c`](https://github.com/LTplus-AG/ifc-lite/commit/bf69a6c79b8318d965ac8abf3c2fbb9e0e0b52bb) Thanks [@louistrue](https://github.com/louistrue)! - Reprojecting terrain and surrounding buildings compiles each coordinate system once per transformer instead of re-reading its definition for every point.
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0

## 0.4.0

### Minor Changes

- [#14501](https://github.com/LTplus-AG/ifc-lite/pull/14501) [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72) Thanks [@louistrue](https://github.com/louistrue)! - Each entry of `PRECISION_GRIDS` names the credit and licence of its datum grid. `projCdnGridLoader` downloads grids without sending a referrer.

### Patch Changes

- Updated dependencies [[`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20)]:
  - @ifc-lite/data@7.4.1

## 0.3.0

### Minor Changes

- [#14197](https://github.com/LTplus-AG/ifc-lite/pull/14197) [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a) Thanks [@louistrue](https://github.com/louistrue)! - Add explicit source-to-target CRS operations and cryptographically pinned IFCG vertical shift grids.

### Patch Changes

- Updated dependencies [[`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82)]:
  - @ifc-lite/data@7.4.0

## 0.2.2

### Patch Changes

- [#14019](https://github.com/LTplus-AG/ifc-lite/pull/14019) [`01859c9`](https://github.com/LTplus-AG/ifc-lite/commit/01859c993d05d98973e7e6569d935eadcbe915b2) Thanks [@louistrue](https://github.com/louistrue)! - Narrow extension inputs through the existing validators, use the Yjs and proj4 declarations directly, and document how storage and socket cleanup handle failures.
- Updated dependencies [[`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1)]:
  - @ifc-lite/data@7.3.1

## 0.2.1

### Patch Changes

- [#13475](https://github.com/LTplus-AG/ifc-lite/pull/13475) [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#13649](https://github.com/LTplus-AG/ifc-lite/pull/13649) [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382) Thanks [@louistrue](https://github.com/louistrue)! - Replace avoidable `as unknown as` casts and an unannotated promise swallow with typed guards and explicit decoders. Public signatures are unchanged. Stored BCF publication records now decode to fresh records, and fields that must be strings (`state`, failure `code`, receipt `evidence`, check `result`) are no longer accepted as single-element arrays. `parseTagRules` and `parseCheckJobs` in `@ifc-lite/flow-nodes` now return fresh objects with only their declared fields: undeclared keys on rules, jobs and sources are dropped, including `filename` on an embedded source and `name` on a slot source, which `ResourceSource` does not declare for those kinds. Validation is unchanged, so the same inputs are accepted and refused as before.
- Updated dependencies [[`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c)]:
  - @ifc-lite/data@7.2.1

## 0.2.0

### Minor Changes

- [#10481](https://github.com/LTplus-AG/ifc-lite/pull/10481) [`40dd89f`](https://github.com/LTplus-AG/ifc-lite/commit/40dd89f534f021f5ebfa6dca0ede28274adf168a) Thanks [@louistrue](https://github.com/louistrue)! - Load site context in the viewer: for a model georeferenced in Switzerland, the Georeference panel's new "Site context" section fetches swissALTI3D terrain, the cadastral parcel and neighbouring swissBUILDINGS3D buildings (neutral grey massing, roofs darker, the model's own building hidden) straight from geo.admin.ch (only on click, through `@ifc-lite/site-context`'s swisstopo host allowlist, shared with the CLI, and an IndexedDB response cache) and loads each category as its own federated model, placed in the model's frame through the federation spatial reference, selectable, with its attributes in the properties panel (the parcel as `IfcSite` with `Pset_LandRegistration`). SWISSIMAGE can be draped on the terrain. Attribution shows in the viewport while any context model is visible and on each context model's card with every issue the data carries. A site-context GLB written by `ifc-lite site-context` and dropped on the viewer loads the same way.
  
  Federation: an `IfcProjectedCRS` named by a well-known alias ("CH1903+ / LV95", "LV95", ...) now resolves to its EPSG code, marked as assumed from the name in the Georeference panel, and `LN02`/`LHN95` vertical datum names resolve to EPSG:5728/5729. Site context placed against a model that states no vertical datum takes its heights as LN02 and says so; one that states another datum is refused rather than mixed. A model whose map unit reads as metres is told metres are assumed, because an unreadable `MapUnit` reads the same.
  
  `@ifc-lite/geo` exports `wellKnownCrsCode`, the name-alias lookup it already used internally.

## 0.1.0

### Minor Changes

- [#10385](https://github.com/LTplus-AG/ifc-lite/pull/10385) [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89) Thanks [@louistrue](https://github.com/louistrue)! - New package `@ifc-lite/geo` (first release 0.1.0): the CRS engine the viewer places models on a map with, now usable from Node. `resolveCrs({ epsg, name, wkt })` returns a transformer that converts points to and from WGS84 (projected coordinates in metres, with the CRS's own unit reported as `linearUnit`), reads grid convergence and point scale factor, and says how its datum shift is done (`datumShift`); `egm96Undulation` gives the EGM96 geoid height. The package makes no network request and writes no log by itself: the epsg.io lookup and the cdn.proj.org datum grids are loaders the host installs with `configureCrsLoaders` (one configuration per process) or gives to an engine of its own with `createCrsEngine`, and diagnostics go to a handler installed with `configureCrsDiagnostics`. `@ifc-lite/geo/wkt` reads what a CRS WKT states without resolving it. The viewer installs both loaders and a console handler, and behaves as before except as follows.
  
  Behaviour change in the viewer: an `IfcWellKnownText` WKT2 map-projection parameter written without a unit (`PARAMETER["central_meridian",9]`) is now read in decimal degrees, as ISO 19162:2019 9.3.4 and PROJ read it. It used to be taken as radians, so a central meridian of 9 put an ETRS89 / UTM 32N site near Munich at 158.2° E, about 10,900 km away. A WKT whose projection lacks a parameter it needs after reading (a central meridian or scale factor for transverse Mercator) is refused instead of placed on the wrong meridian (also when the IFC CRS name names an EPSG code; a WKT that cannot be read at all still falls back to the name), the precision-grid badge shows a failed grid download as failed instead of loading indefinitely, and a WGS84 position outside the extent a WKT declares no longer converts back to map coordinates either. proj4 is updated to 2.23.0 with `wkt-parser` 1.9.0, which reads WKT1-style parameter names in WKT2 itself, so the local `wkt-parser` patch is gone.

### Patch Changes

- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b)]:
  - @ifc-lite/data@7.0.0
