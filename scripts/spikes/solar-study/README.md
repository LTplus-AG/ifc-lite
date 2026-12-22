# Annual solar studies — feasibility spike and delivery plan

**Decision** — proceed with a geometry-only exposure tool first. The reference experiment demonstrates the nine workflows on a real roof. It also shows why irradiation, placement and estimated electricity must remain distinct layers. Keep the Python harness outside the shipped viewer. Do not add Python or weather downloads to the browser startup path.

## Reproduce the experiment

Run from the repository root with uv. This uses a local copy of the Archicad sample from the repository fixture catalogue. Run `pnpm fixtures` if missing. Inputs stay local. The example downloads an external weather archive once. Keep the source archive and model outside Git.

```sh
lab=scripts/spikes/solar-study
out=$(mktemp -d)
curl -fLsS https://climate.onebuilding.org/WMO_Region_6_Europe/DEU_Germany/BW_Baden-Wurttemberg/DEU_BW_Karlsruhe.107270_TMYx.2011-2025.zip -o "$out/weather.zip"
unzip -p "$out/weather.zip" '*.epw' > "$out/karlsruhe.epw"
# With workspace dependencies and Playwright Chromium installed, check HTML bookmark round trips.
node --test scripts/solar-study-report.test.mjs
uv run --no-project --python 3.12 --with-requirements "$lab/requirements.txt" python -B "$lab/test_study.py"
uv run --no-project --python 3.12 --with-requirements "$lab/requirements.txt" python -B "$lab/study.py" \
  tests/models/ara3d/AC20-FZK-Haus.ifc "$out/karlsruhe.epw" "$out" \
  --box -2 -7 6 9 7 12 --step 0.5 --panels 12
echo "$out/study.html"
```

Open the generated HTML directly in a browser. The first three box values give the centre in IFC world metres, the last three the dimensions. The volume is hypothetical. No surrounding map data was used. The comparison deliberately introduces an obstruction over the southwest portion of the sky. Choose **Keep original panels** for a controlled comparison or **Re-optimise** to change the layout. Use **+ Save view** to collect camera and layer settings, then **Save HTML with views** to persist them. The report also exports cell CSV and prints to PDF. The sibling JSON contains world-space face origins and axes, IFC GlobalIds, grids, placements and input SHA-256 digests. A cell centre is origin + u × (column + 0.5) × width/nx + v × (row + 0.5) × height/ny.

### What was actually measured

Fixture SHA-256 `d42ab0dee01173106c16cd823b4614efe188fa15dd65195d95b9879bec59acc5`. [Karlsruhe TMYx 2011–2025](https://climate.onebuilding.org/WMO_Region_6_Europe/DEU_Germany/index.html) EPW SHA-256 `2f78dc3aa8fe41a35d618fffb22a953013bb0e04da299d855da28e2bdb541e2d`. The station is 9.05 km from the site. The representative year uses a 2025 calendar. This is neither a measured production year nor a forecast.

The house has 21,620 triangles and two 82.56 m² roof faces tilted 30°. The trial used 338 equal-area cells per face, 8,760 standard-time hourly midpoints and 256 sky directions per cell. Values below are area means. Direct and sky exclude ground reflection. The total includes it.

| Roof and context | Sun h | Blocked h | Beam kWh/m² | Sky kWh/m² | Total kWh/m² |
|---|---:|---:|---:|---:|---:|
| Dach-1 · 310° · IFC | 3,157 | 0 | 499 | 435 | 951 |
| Dach-1 · 310° · with box | 3,125 | 32 | 499 | 435 | 951 |
| Dach-2 · 130° · IFC | 3,802 | 0 | 848 | 435 | 1,299 |
| Dach-2 · 130° · with box | 3,154 | 648 | 694 | 379 | 1,090 |

For 12 × 430 W (5.16 kWp) the IFC case gives 5,702 kWh AC/year. With the same positions the box reduces this to 4,357. Re-ranking positions gives 5,247. In the unobstructed case candidates tie and the first grid positions win deterministically. The recovery depends on that starting layout. These are screening estimates for this example only.

- Halving spacing to 0.25 m changed the two obstructed results to 4,361 and 5,249 kWh. This tests spatial convergence on this model only.
- Holding the 0.5 m grid and testing rays every 10 minutes changed obstructed geometric sun hours to 3,167 and 3,136. The hourly biases of −42 and +18 hours are larger than the grid effect. This test changed geometric sampling only. It did not invent subhourly weather.
- Across all 8,760 midpoints the largest angle between the existing `@ifc-lite/solar` and pvlib geometric sun vectors was 0.0165° rounded up. Unblocked plane totals agreed with pvlib `get_total_irradiance` to 0.01 kWh/m² using matching inputs. This checks projection and units, not field accuracy.
- The analytic tests cover box shadow edges, sky factors, night and backface exclusions, irradiance components, rectangular boundaries, sloped slabs with upward-facing sides, hourly module clipping, panel spacing and capacity, EPW chronology, missing data and station distance. Browser checks covered all layers, panel layout switching, saved HTML reload, phone width, CSV row count and a single-page PDF.

## Model and scope boundaries

1. **Sunlight and shadow** — cast rays from 3 mm above the receiver to avoid self-hits. A sample counts only for sun above the horizon and positive incidence. Sun hours + blocked hours = eligible hours. Night, back-facing periods and cloud cover never count as geometric shade. Treat the geometry as static and opaque. The spike accepts one explicit site, model true north and rectangular `IfcSlab` roof tops represented by two triangles. Where side faces also point upward, identifying the cap requires one extruded area solid, optionally nested in up to 32 single-item mappings. A sloped faceted B-rep with upward-facing sides has no such cap metadata and is rejected as ambiguous. The spike relies on local-scale coordinates. It does not infer roof suitability or detect all rooftop exclusions.
2. **Weather and flux** — use the [EPW dictionary](https://bigladdersoftware.com/epx/docs/22-1/auxiliary-programs/energyplus-weather-file-epw-data-dictionary.html) and [pvlib EPW reader](https://pvlib-python.readthedocs.io/en/stable/reference/generated/pvlib.iotools.read_epw.html). Accept complete non-leap hourly files in fixed standard time. Reject gaps, sentinels, implausible fields and stations beyond a provisional 50 km. A distance check alone cannot establish representativeness. DNI × positive incidence × visibility gives beam. DHI uses an [isotropic sky](https://pvlib-python.readthedocs.io/en/stable/reference/generated/pvlib.irradiance.isotropic.html) reduced by cosine-weighted sky visibility. GHI supplies an unshaded reflected term at albedo 0.20. One-hour energy in Wh/m² is numerically equal to its hourly mean W/m². No anisotropy, multiple bounces or horizon weather correction.
3. **PV and layout** — [Faiman](https://pvlib-python.readthedocs.io/en/stable/reference/generated/pvlib.temperature.faiman.html) module temperature serves as a cell proxy. Use [PVWatts DC](https://pvlib-python.readthedocs.io/en/stable/reference/generated/pvlib.pvsystem.pvwatts_dc.html) at −0.35%/°C, 10% lumped loss and 96% conversion. For each hour, average the resulting power over the module footprint, weighted by the area it covers in each cell, then apply the 400 W AC cap. Sum the capped hourly output for annual yield. The yield map shows a module under uniform conditions at each cell. Compare two centred flush grids with 1.134 × 1.722 m modules, 20 mm gaps and 400 mm edge margin. Fit as many modules as the budget and roof geometry allow, then maximise yield at that fixed count in both scenarios. This ignores string mismatch, bypass diodes, mounting, access, local setbacks, structure and snow. No installation recommendation or financial claim follows.

## Production architecture and sequence

The following are proposed acceptance gates. No viewer features are enabled by the spike.

| Stage | Deliverable and implementation | Exit evidence |
|---|---|---|
| 1 · Geometry and site | Extend the existing Sun study with an Analysis tab. Freeze the anchor, true north, placements and selected roof faces. Reuse loaded geometry through `withReleasedExportGeometry` and `withInstancedMeshes`. Preserve model identity and GlobalId. Work in metre-scale local ENU after composing RTC offsets, IFC Z-up, viewer Y-up, grid convergence and user rotations once. | Match real Archicad and Revit faces, transformed instances and federations of 1 and N. Triangulate concavities, holes and dormers with clipped cell areas. Reject uncertain units or north until confirmed. |
| 2 · Exposure, hours and shadow maps | Build an immutable Rust triangle BVH and tiled CPU reference exposed to a cancellable WASM worker. Use the existing solar ephemeris. Stream area-weighted sun, blocked and eligible durations into face-local grids. Render overlay textures in WebGPU and a selectable roof table. Support date ranges, 10-minute defaults and finer edge refinement. | Compare an analytic box, an unobstructed plane, a courtyard, polar days and a rotated federation. Require per-cell duration conservation, zero night leakage, area error below 1% and convergence against a finer run. |
| 3 · Weather and irradiance | Parse local EPW in a worker. Show station, offset, distance, elevation, year type, missing fields and file hash. Keep civil display time independent from weather intervals. Integrate substeps with energy preservation. Add beam, sky, ground and total layers. Evaluate Perez separately after isotropic parity. | Validate 24:00 and half-hour offsets, DST boundaries, leap inputs, missing values, polar sites and horizon crossings. Compare matched unblocked hourly and annual components with pvlib. Target annual agreement within 1% before supporting alternate sky models. |
| 4 · Placement and PV | Collect module dimensions, rating, orientation, exclusions, access corridors, mount height, tilt and user-defined margins. Clip candidate polygons to usable regions. Evaluate fixed positions before re-ranking. Model temperature, inverter curves and explicit loss categories. Allow pin, remove and rerun. | Prove containment and non-overlap, show excluded regions and reasons, compare identical arrays with pvlib at matched assumptions. Flag partial shading and unsupported strings. Never present automated layout as installation approval. |
| 5 · Views and reports | Extend the existing basket `CameraViewpoint` pattern with a versioned study reference. Persist camera, visibility, section planes, layer, legend, period, comparison mode and selected layouts. Add linked cameras, a shared scale, delta views, HTML/PDF, summary and cell CSV, and portable JSON. | Reopen after reload, resolve model identities, mark mismatched revisions stale and preserve a frozen historical report. Confirm printable units, legends, assumptions, hashes, attribution and identical table/export totals. |

### Delivery boundaries and decisions

- **Run model** — version a study by geometry/placement digest, receiver masks, context coverage, site/time grid, algorithm version and options. Keep geometry BVH, sun visibility, sky factors, weather and PV results separately keyed. Changing the camera never recomputes energy. Changing a module rating reuses irradiance. Changing an obstacle invalidates both beam and sky occlusion.
- **Capacity** — 1,000 m² at 0.25 m spacing is about 16,000 cells. A 10-minute year has 52,560 intervals, about 841 million potential rays before horizon and incidence culling. Stream tiles and time blocks. A dense float32 cell × time array alone would exceed 3 GB. Keep summary arrays, bounded caches and optional selected-cell histories. Measure peak memory, cancellation latency and cold/warm runs on laptop and integrated GPU before choosing WebGPU acceleration. Preserve CPU parity.
- **World context** — the current Cesium shadow texture is camera-dependent. Do not use it to accumulate energy. Start with IFC and explicit local blockers. Add terrain and OSM only with reproducible, permitted geometry, a fixed extent and resolution, attribution and a coverage warning. Missing neighbours must show as unknown coverage.
- **Release order** — stages 1 and 2 can ship without weather. Weather ingestion and the study schema can proceed independently once coordinates and interval contracts are fixed. PV depends on validated irradiation. Reports can start with geometry-only results. Keep the initial implementation behind a feature gate and separate reviewable changes by stage.
- **Before committing to a production estimate** — choose supported hardware and model size, context data rights, tolerances, weather markets, module catalogue and electrical model. Benchmark a multi-building block and validate against an independent measured or engineering reference. The single house cannot establish those limits.
