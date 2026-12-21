# Solar analysis in the web viewer

Design proposal for the existing Sun study branch. The [reference experiment](README.md) establishes the calculations and their limitations. This plan covers the production workflow, integration contracts and release decisions. No Python runtime, parallel model loader or separate solar application is proposed.

## 1. Keep two questions easy to answer

| User question | Entry | Behaviour |
|---|---|---|
| Where does the shadow fall at 15:00? | View → Sun study | Keep the existing Environment panel, clock, scrubber, scene shadows and Cesium dome. Add an **Analyse exposure** action carrying the resolved site and current selection. |
| Which roofs get the most sun over a year? | Analyze → Solar analysis | Open one dockable panel beside the existing model. Start with geometry alone. Offer weather, energy and layout once the user wants them. |
| Why does this patch get so little sun? | Result cell → Inspect shadows | Offer a selected date and instant, frame the patch in Sun study and provide **Return to results**. Do not imply a cumulative map describes a single instant. |
| Would moving panels help? | Solar analysis → Panels → Compare | Hold module count, weather and camera constant. Compare original positions first, then offer repositioning as a distinct scenario. |

Register one built-in side panel `solarAnalysis` in the existing Site group. It belongs with Environment and Placement in Browse panels. Feature it as a small Analyze ribbon command and support the palette terms “roof”, “exposure”, “sun hours”, “shadow”, “irradiance” and “PV”. Use the existing ribbon overflow rules. Avoid an additional permanent rail pin, top-level ribbon tab, bottom dock or requirement to enable world context.

Opening analysis does not turn on live sunlight or run a calculation. Closing the panel leaves a visible result or running job accessible through a compact viewport control. **Hide map** restores the underlying scene. **Cancel** stops a job. **Clear result** removes the current unsaved result. Keep those actions separate.

## 2. Panel and viewport contract

Use the standard icon/title/close header, narrow scroll body, segmented control and sticky action footer. **Setup**, **Results** and **Panels** share one panel. Saved studies open from the header. Compare and Export are result actions. Keep the site, source models and coverage visible even when their editors collapse.

### Setup

1. **Site** shows the resolved anchor, true north source, coordinates, time zone and any assumptions. Reuse the live study resolver without depending on an active renderer. Share explicit overrides, never overwrite IFC. Prefer projected placement, then IFC site and orientation, then manual input. Require confirmation for assumed north. If unresolved, allow face selection but explain why Run is unavailable.
2. **Surfaces** defaults to selected eligible faces, otherwise offers **Find roofs** and **Pick faces**. Show highlighted candidates, net area, model, pitch, aspect and exclusions before running. Resolve roof assemblies, roof slabs, coverings and manual faces. Deduplicate overlapping top finishes. Permit removing a face without hiding its geometry from the shadow calculation.
3. **Obstructions** defaults to all participating IFC geometry. Show a checklist of included models and blockers. Selection, isolate, section cuts, lens colours and display opacity never silently remove blockers. Offer an explicit alternative scope with a coverage warning. Show “Surroundings excluded” when only IFC is analysed, even if Cesium is visible.
4. **Period** defaults to a full site year, with month and custom range. Show grid spacing, time step, estimated cells and memory before Run. Start evaluation at 0.5 m and 10 minutes. Offer a clearly marked coarse preview for large scopes. Keep actual settings in every result. Never silently coarsen a study.
5. **Weather** is optional. Sun and shadow hours work without a file. When energy is requested, show **Choose EPW**, detected station, distance, elevation, source period, time offset and coverage. Explain invalid intervals with row and field. Let users retain the geometry run if weather fails.

The primary action names its output, such as **Calculate sun hours** or **Calculate irradiation**. During a run show preparation, surface count, ray progress, integration, elapsed time and Cancel. A new run keeps the last completed result visible with a label until the replacement is complete. Never show partial values as final.

### Results

- Use the existing result header, coverage status and source components. Lead with the selected metric and area-weighted mean. Provide a keyboard-navigable surface table with name, area, sun hours, blocked hours and optional irradiation. Show pitch, aspect and component totals on expansion. Clicking a row highlights the face. An explicit Frame action moves the camera. A pick in the model selects the matching row and reports the cell value.
- Draw one spatial layer at a time. **Sun hours** and **Shadow hours** use hours. **Direct**, **Sky diffuse** and **Total irradiation** use kWh/m² over the selected period. Show reflected energy in the breakdown. Reserve W/m² for instantaneous irradiance, kWp for installed capacity and kWh AC for estimated electricity. Never interpret “no data” as zero.
- Provide an accessible continuous legend with units, range, period and coverage. Lock the range across comparisons. Use distinct no-data hatching and numeric readouts. Equal-area means suffice only on full cells. Weight clipped boundary cells by true surface area.
- Display the compact legend where the live solar toolbar currently appears. The two overlays are mutually exclusive. On entering a map, pause playback and preserve its instant. Keep the map independent of light and shadow shading. On exit restore the previous visual state without overriding changes explicitly made while inspecting. Resume animation only on Play.
- Use a dedicated analysis layer with depth testing, clipping and selection outlines. Never write results into IFC styles, material colours, Lens rules or global entity colour overrides. Respect current visibility when drawing. Hiding a rendered face does not invalidate numbers. Show an explicit hidden-face hint on selection.
- Provide a face-local plan with numeric results whenever a 3D overlay is unavailable, including initially in Cesium mode. Switching back to model view must be explicit. Map backgrounds, camera shadow textures and partially streamed tiles are unsuitable for annual analysis.

### Panels, comparison and reports

- Start with a module preset, editable size, power, quantity or capacity target, usable polygons, exclusions and margins. Group electrical and thermal assumptions under Advanced. Show provisional constraints and reasons for rejected locations. Allow pin, move, remove and recalculate. Keep proposed modules in a separate overlay. Creating IFC objects requires a distinct future authoring action.
- Compare two saved runs or a saved run and the current result. First deliver A/B switching in the current camera plus linked side-by-side roof plans. This avoids a second full renderer. Add synchronised 3D panes only after a memory and interaction test. Offer a delta layer only for equivalent units, periods, matched surfaces and aligned samples. Flag differing weather, geometry, capacity and resolution. Separate the impact of changing context from changing the layout.
- **Save study** stores a named recipe, results, assumptions and thumbnail. **Save viewpoint** adds a camera, layer, scale, selected faces, visibility, sections and comparison layout to that study. Restoring a view must not mutate the IFC or silently start a run.
- Export printable PDF, portable offline HTML, roof and cell CSV and versioned JSON. Include input fingerprints, coverage, units, uncertainty, weather provenance, actual resolution, module assumptions and labelled scenarios. Default to local export with no raw model or weather file embedded. Make location and model identifiers explicit export choices. A stale report can be exported as a dated snapshot with a warning.
- On phones use the normal sheet and a compact legend. Tap a roof to open its row, collapse the sheet for face selection and switch A/B instead of shrinking two models. Reuse theme tokens, standard icons, local number formatting, keyboard control, reduced motion and all five existing viewer locales.

## 3. Integration map

Paths below are relative to `apps/viewer/src` except where marked. Proposed additions are identified explicitly.

| Concern | Existing integration | Proposed work |
|---|---|---|
| Discovery and access | `lib/panels/registry.ts`, `availability.ts`, `renderPanelBody.tsx`, `lib/features/catalogue.ts`, `components/viewer/surface-command-registry.ts`, `surface-command-features.ts`, `ribbon/tabs/AnalyzeTab.tsx` | Add one panel, one command and a separately gated analysis capability. Route every entry through it. Respect hosted, embedded, export and external-data restrictions. Gate model-dependent actions and retain access to saved reports. Test mobile discovery and layout restoration. |
| Live study | `EnvironmentPanel.tsx`, `solar/SolarStudyControls.tsx`, `SolarStudyActive.tsx`, `hooks/useSolarEnvironment.ts`, `useSolarLocation.ts`, `store/slices/solarSlice.ts` | Factor a shared, renderer-independent site resolver. Keep live time, playing and sky controls in their existing slice. Do not sample the year by driving the viewer clock. |
| Results | `components/viewer/result/ResultView.tsx`, `ResultState.tsx`, `DeviationResultChrome.tsx`, `hooks/useAnalysisStaleness.ts` | Add a lazy SolarAnalysisPanel and a small analysis slice holding draft, active job ID, result handle, active layer and selected face. Use existing coverage and status patterns. |
| Geometry | `utils/instancedExport.ts`, `lib/geometry-backing/`, `lib/model-placement/` | Consume geometry already loaded by `useIfcLoader.loadFile`. Use `withReleasedExportGeometry` and `withInstancedMeshes` as initial reference paths. Copy only owned chunks within their lifetime. Preserve instance transforms and avoid detaching live renderer buffers. Validate streamed, released and federated paths. |
| Compute | `lib/workers/one-shot-worker.ts`, repository `packages/solar`, `rust/clash/src/tri_bvh.rs` | Start with one cancellable worker per job and bounded tiles. Use the existing ephemeris for direction schedules. Evaluate factoring reusable Rust BVH traversal before adding another acceleration structure. Keep geometry, visibility and energy kernels in Rust/WASM with explicit buffer ownership. Retain the Python spike as an independent test reference. |
| Rendering | Repository `packages/renderer`, viewport lazy hosts, `lib/viewport-capture.ts` | Prototype a face-local texture atlas on clipped overlay triangles. Preserve source entity and instance picking. Test seams, z-fighting, cut planes, device loss and capture. Keep raw values independent of the colour scale. |
| Save and export | `store/slices/savedClashReportsSlice.ts`, `lib/clash/saved-report-persistence.ts`, `store/slices/pinboardSlice.ts`, `lib/analysis/export-csv.ts`, `lib/export/download.ts`, `components/viewer/ifcrender/GalleryCompare.tsx` | Reuse content-library lifecycle, CameraViewpoint and existing download/capture conventions. Add a separate validated solar schema. Keep large grids in quota-aware binary storage with explicit backup and deletion behaviour. Load PDF and chart code only on demand. |

## 4. Data and execution rules

**Draft → immutable run → results → saved views.** The draft is editable. Freeze a versioned input snapshot at Run. A study references model content fingerprints plus IFC GlobalId, stable face identity, placement, time basis, context coverage and algorithm versions. Runtime global IDs are for selection only. Rebind using existing entity resolution. If face matching is ambiguous, display the saved snapshot and ask for remapping before attaching it to the current model.

Capture `captureAnalysisStamp(true)` at launch and attach it to the report. The existing in-memory stamp catches model and placement edits. Add explicit digests for site, weather, scope, geometry, time, resolution and PV inputs for persistence and comparison. Validate both the run ID and stamps before publishing. Abort on teardown or model replacement. Discard late worker messages. Free WASM handles and release textures, listeners and object URLs on cancellation, failure and replacement.

| Change | Work required |
|---|---|
| Camera, palette, layer, legend, selection, display visibility | Redraw only |
| Module count, position or rating | Reuse exposure and weather. Re-evaluate affected panels and electrical totals. Recompute visibility if mounts cast new shadows. |
| Weather, albedo or temperature assumptions | Reuse matched visibility and sky factors when available. Reintegrate energy. Otherwise announce the required ray pass. |
| Period, north or site | Rebuild the sun schedule and affected visibility. Reuse unchanged geometry. |
| Geometry, placement, receiving mask or context | Mark the previous result stale. Rebuild affected acceleration data, masks, sky factors and occlusion. Preserve the historical snapshot. |

Compute geometric durations in elapsed time with explicit site day boundaries. EPW uses fixed standard-time interval ends. Map both to instants, split energy conservatively across substeps and never apply daylight saving twice. Set an explicit leap-day policy before accepting mismatched years. Keep sun-visible and blocked durations complementary over above-horizon, front-facing intervals. Record clipping, missing geometry and sky coverage. A full cell-by-time float matrix is too large for normal browser use. Stream aggregates, cache only bounded reusable masks and recompute a selected cell on demand.

Treat analytical surroundings as a separate data source. The first version accepts loaded IFC blockers and explicit study volumes. Later evaluate a bounded, attributed, reproducible terrain/building snapshot with permitted data use, coverage extent, acquisition date and height uncertainty. Do not claim inclusion based on a Cesium toggle.

## 5. Delivery order and acceptance

| Increment | User-visible outcome | Evidence required before enabling |
|---|---|---|
| A · Interaction and geometry proof | Choose one existing roof face, display a real calculated sun-hours map, select cells and leave the viewer unchanged on exit. | Archicad roof and a known blocker, true north rotation, single and federated models, resident and released geometry. Demonstrate aligned colours, correct cell picks, cancellation and restoration. |
| B · First usable release | Multi-face roof detection and manual picks, sun and shadow durations, editable period, saved recipe and roof CSV. | Independent 10-minute reference, analytic shadow edges, clipped holes and duplicate finishes, no night leakage, area-weighted totals, stale-run rejection, measured memory and responsiveness on a building block. |
| C · Weather and irradiation | Validated local EPW and direct, diffuse and total maps. | Match unblocked pvlib reference, check obstructed sky convergence, fixed offset, DST, missing data and hourly energy conservation. Show station and reliability warnings. |
| D · PV and scenarios | Constrained placement, fixed versus repositioned arrays, estimated AC output. | Identical-input electrical comparison, non-overlap and exclusion tests, fixed-position control and documented limitations for partial shade. |
| E · Study library and publishing | Named views, linked comparisons, complete report bundle and restore. | Round-trip across reload and changed models, portable offline report, export parity, mobile and keyboard tests, reduced feature configurations, storage failure and startup bundle checks. |

Design the saved schema and export metadata in A. Save a minimal recipe in B. Complete the library in E. Weather and report work can proceed in parallel once surface identity, units and intervals are fixed. Keep OSM ingestion and GPU acceleration behind separate evidence gates. The first decision point is whether a roof map remains correctly registered, selectable and responsive on real viewer geometry. If it fails, resolve that before expanding into yield or layout features.
