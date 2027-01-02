# Shared context metadata

> **Internal crate for maintainers (not published to crates.io).** Powers [`@ifc-lite/tiles3d`](../../packages/tiles3d/README.md) metadata and context processing.

`ifc-lite-context` owns numerical/string `EXT_structural_metadata` property-table
interpretation for native and browser hosts. It depends on serde/serde_json and an
optional wasm-bindgen facade, without IFC geometry/processing dependencies.

The native entry point accepts bounded extension JSON and resolved bufferView
slices. `decode_context_metadata` (feature `wasm`) accepts the same JSON, packed
bytes and JSON `[offset,length]` spans. It returns tables in original index order,
row properties, explicit issues and completeness. Hosts join attribute-based
`EXT_mesh_features` IDs and retain source identity/surface membership. Unsupported
schema encodings preserve geometry in the host and reduce completeness.

Run `cargo test -p ifc-lite-context --features wasm` and
`cargo clippy -p ifc-lite-context --all-targets --features wasm -- -D warnings`.
`packages/tiles3d/scripts/build-metadata-wasm.mjs` generates the separate lazy
browser runtime. Generated JS/types are committed for wasm-free builds; generated
WASM is ignored and included in the package build output on Rust-capable hosts.
The separate module keeps standalone tile consumers independent of the IFC WASM.

The conformance contract follows
[EXT_structural_metadata](https://github.com/CesiumGS/glTF/tree/3d-tiles-next/extensions/2.0/Vendor/EXT_structural_metadata)
and [EXT_mesh_features](https://github.com/CesiumGS/glTF/tree/3d-tiles-next/extensions/2.0/Vendor/EXT_mesh_features).
The German explicit-tree integration was also exercised against the public
[basemap.de LoD2 sample](https://sgx.geodatenzentrum.de/gdz_basemapde_3d_gebaeude/lod2_4326_dgm5_data/content/11_244_965.glb):
its repeated `gml_id` rows group surface geometry under building identity while
retaining `surface` attributes. This is a metadata integration check, not a
qualification of its geographic coverage, height datum or use permissions.
Implicit tiling remains outside this slice.

`decode_wkb_footprint(bytes, max_vertices)` admits bounded 2D OGC WKB Polygon
and MultiPolygon coordinates, closed exterior/interior rings and mixed member
endianness. Coordinates stay exact f64 longitude/latitude; EWKB/SRID/Z/M, trailing
bytes, nonfinite coordinates and budget overflows are refused. No projection,
height or terrain placement is inferred. The local server preparation command
uses these rings with the existing `ifc-lite-city-model` tessellator, preserving
original WKB and nullable source heights in a footprint intermediate.

## Massing and earthworks

`massing::extrude_footprint_massing` extrudes footprint rings into walls, a roof
and a floor. Add the returned `MassingMesh.origin` to each local f32 position to
recover source coordinates. The origin uses the normalized exterior ring's first
XY and `base_elevation_m`. A positive foundation depth extends walls down to at
least that depth below the base. Zero preserves the source minimum height.
The solver refuses shapes that would collapse during rounding.

`earthworks::compute_earthworks` grades pads into a terrain mesh and
returns cut and fill volumes, the graded surface and LandXML.

- Volumes, areas and totals cover the pads only. The ground moved for the slopes
  around them is in the separate `batter_*_volume_m3` and
  `total_batter_*_volume_m3` fields.
- All pads share a budget of 50 million clipping and adjacency checks.
  Each ring reserves up to its closed point count minus three triangles
  against all terrain triangles, earlier pads and itself before triangulation.
  Looking faces up by place, grading and wall construction use the remaining
  allowance.
- The graded surface covers the terrain exactly once. Terrain that covers the
  same ground twice, pads that leave it, and cut batters that cover the same
  ground as fill batters are refused. This also holds for requests that only ask
  for the volumes. Where another pad is in the way of a batter, the pad's edge
  stands vertical.
- An outline that covers the same ground twice, two pads with one id, a negative
  `batter_slope_ratio` and unknown field names are refused.
- A batter ends where it first meets the ground along its slope. Its toe turns at
  every terrain edge that it crosses. Where the slope never meets the ground, the
  pad's edge stands vertical and `vertical_batter_length_m` reports how much of
  the outline that is. An edge that two pads share gets no batter and is not part of
  that length, also with a step between them. `vertical_batter_corners` counts the
  outer corners with no slope of their own and a step beside them, down or up to
  the ground or another pad's slope. Neither counts a place where the slope of a
  deeper pad (cut) or a higher pad (fill) cuts off the pad's own slope right at
  the edge or corner.
- Around an outer corner the slope is made of faces at most 30 degrees apart, and
  every face keeps the requested ratio. `batter_footprint_width_m` is the farthest
  real reach, and `batter_edge_width_m` the farthest straight out from an edge. On
  a hillside a corner may reach much farther than the edges.
- A cut that joins a courtyard to the outline is no edge of the pad: it gets no
  slope and is not part of `perimeter_m`.
- Where two cuts meet, the lower batter wins; where two fills meet, the higher
  one. A cut batter that meets a fill batter is refused.
- A vertical face closes every step between two neighbouring parts: around pads
  without a batter, between terraces, and beside a batter that ends next to
  another pad or where the toe jumps past a hump in the ground. Partial
  shared edges split the adjoining pad faces at the ends of the step.
- Positions are f32 relative to the request's origin. A request is refused if f32
  would move a vertex by more than 5 mm sideways or 1 mm up or down, or change the
  depth of a pad or the ground under its batters by more than 5 %.
- Parts of the surface thinner than 0.01 mm are left out of both outputs.
- LandXML holds every face of the graded mesh, with as many decimals (4 to 9) as
  that needs. `landxml_date` and `landxml_time` are required with
  `include_landxml`: the schema asks for both, and the caller owns the clock.

`src/plan_check.rs` of `ifc-lite-city-model` provides the ring checks and the spatial index.
This crate compiles the same file, so that it stays free of the geometry crate.

## Finite corridor planning (P5, qualification still open)

`corridor::plan_corridor` samples a retained numeric axis in physical horizontal
metres, splitting at primitive, equation and explicit source-distance boundaries.
The optional `corridor-adapters` feature consumes the existing LandXML numeric
probe and verified `AlignmentAxis` IFC evaluator. It refuses assumed/missing
LandXML units, irregular/unsupported primitives, approximate IFC axes,
discontinuities and excessive axis complexity. Station-equation back/ahead labels
are preserved separately from geometric distance; IFC station labels remain
unqualified (`null`). Quarter controls adapt to the requested chord tolerance;
`max_step_m` additionally caps each interval. This is a sampled error contract,
not a mathematical continuous-error certificate for arbitrary evaluators.

One request owns all source windows, evaluation count/work and window limits.
Limit/cancellation results report their stop reason and omitted physical distance
range. One `CorridorFilter` spans all windows, checks closed exterior footprints
against buffered route segments (including edge crossings and route containment),
deduplicates source identities and charges repeated candidates to aggregate
candidate/vertex limits. Its inclusion is conservative by the chord tolerance.
`CorridorReceipt` separately records received, partial, unavailable and omitted
chainage by source, including planned-but-unqueried windows and an unplanned tail.
A received empty provider response is valid coverage, not a missing building.

The host must supply source/frame qualification evidence, nonpolar
geographic applicability and metric applicability including the buffer. These
bounds and the qualification reference are retained in the plan. This module
does not infer a CRS or verify the referenced external evidence. Source intervals
must cover the finite requested range without gaps in that same verified frame.
Southern frames down to 80°S are accepted; polar, antimeridian-crossing and
frame-changing requests fail explicitly. A route that crosses a CRS boundary
needs one request per frame, each with its axis already expressed in that frame.

A bounded offline CLI consumer is available without changing the metadata WASM:

```sh
cargo run -p ifc-lite-context --features corridor-adapters --example corridor-plan -- \
  landxml path/to/qualified-source.xml 0 path/to/request.json
# IFC uses `ifc`, the source file, and the IfcAlignment express ID instead.
```

The request JSON is the serialized `CorridorRequest`: `frame` contains `id`,
`qualification`, `geographic_bounds` [W,S,E,N] and `metric_bounds`
[minX,minY,maxX,maxY]; `distance_range_m`, `half_width_m`, `chord_error_m`,
`max_step_m`, `max_evaluations`, `max_work_units`, `max_windows` and `partitions`
complete it. Each partition names `source`, `frame_id`, and `distance_range_m`.
The CLI caps source/request reads at 32 MiB/1 MiB, writes an inspectable JSON plan,
and exits unsuccessfully on an incomplete result. It plans finite queries;
it does not claim provider data was received or fetch it automatically.

`cargo test -p ifc-lite-context --features corridor-adapters` exercises independent
circle sagitta, crossing buildings, source seams, aggregate limits, cancellation,
foot station equations, discontinuities, IFC primitive boundaries and chainage
receipt gaps. Manifest-pinned OpenRoads US-survey-foot real controls run when
`pnpm fixtures` has supplied that file. Its CRS is undeclared, so it cannot qualify
a geographic corridor. The real 3D-Win EPSG:3875/N2000 file is explicitly refused
by the existing parser's ISO-8859-1 encoding boundary. These controls expose
release gaps: no permissioned real supported source crosses a verified geographic
provider/frame seam yet, and continuous chord-error bounds/automatic source
partitioning remain unqualified. P5 is not declared passed by these tests.
