# ifc-lite-city-model

Owned CityJSON 1.1/2.0 parsing and tessellation shared by native and wasm callers.
`parse_cityjson(bytes, &ParseOptions::default())` returns serializable `CityModel`.

Each source CityObject survives with its exact ID, type, parents, children and
attributes. Its other members, such as `address` and `geographicalExtent`, are not
read, and `complete` says nothing about them. Highest numeric LoD is selected per
object; `preferred_lod` selects an exact alternative. A geometry without a LoD is
used only if no geometry of the object has one and none is preferred; otherwise it
is left out, and one `missing_lod` diagnostic per object gives their number.
MultiSurface, CompositeSurface, Solid, MultiSolid and CompositeSolid boundaries use the IFC geometry crate's production polygon
triangulator with holes, dominant-plane projection and independent area coverage
validation. Solid shells are rendered as authored surfaces; this is not a solid
validity or watertightness certification.

Feature origins are f64 source XYZ after CityJSON scale/translation. Mesh
positions are f32 source XYZ relative to that origin; normals are source XYZ.
One feature mesh contains contiguous semantic parts with original geometry and
boundary paths. No CRS conversion, coordinate-axis change or vertical-datum
inference occurs. Metadata, including referenceSystem, remains verbatim.

Input bytes, JSON depth/value count, objects, vertices, reference expansion,
surfaces, vertices per polygon, emitted vertices/indices and repeated semantic
metadata all have explicit caller-configurable limits. Budget overflow rejects
admission. Malformed input rejects admission; individual untessellatable surfaces
emit `surface_refused` and set `complete = false`. Unsupported geometry types,
GeometryInstance/templates, extensions, and appearance have explicit diagnostics.
Nonplanar surfaces outside a relative tolerance of 1e-6 are refused, unless the
rounding of the source explains the bend (see 3DBAG and CityGML below).

Output vertices are f32 relative to the feature origin, and the emitted geometry
is checked against the source. Each surface is judged in its own plane, so a gap
counts with its width in space, and distances are measured in units of how far
rounding moved the vertices. A surface is refused if:

- a hole, a slit or any other gap in its rings is narrower than 50 movements,
- its area or that of one of its rings changes by more than 5 %, heights included,
- rounding moves a ring out of its plane by more than 5 % of its area sideways,
- two of its triangles cover each other, or one of them turns over,
- rounding moves a vertex up or down by more than 0.001.

The slope of a surface depends on the unit of the horizontal axes, which a source
need not state. A surface within 0.02 units, whose coordinates fit degrees, has to
pass both in metres and in degrees (as about 111 km each).

A detail whose outline is shorter than 0.001 % of its ring along each axis, such
as a 0.1 mm bevel on a building, is invisible and may be lost. Height grids and
seams pass the same overlap check on their emitted vertices, and one failure
rejects the whole grid or seam.

A long seam is returned as several features with their own origins:
`height-grid-seam`, `height-grid-seam-2` and so on. Iterate over all `features`;
the first one is only the first part of the seam. The parts draw their common
vertices at exactly the same position. To make that possible, seam vertices lie on
a lattice of powers of two, at most 0.0003 % of the sample spacing sideways and
0.07 mm in height away from the borders that the two grids draw.

A refused surface does not count towards the output or metadata limits. Copied
ids, types, part names, semantics, LoDs and diagnostics count towards the metadata
limit each time they are copied, also in height grids and seams. Materials, textures, implicit geometry and streaming CityJSONSeq are unsupported.

Native inspection:

```sh
cargo run -p ifc-lite-city-model --example inspect_cityjson -- source.city.json [LOD]
cargo test -p ifc-lite-city-model
cargo clippy -p ifc-lite-city-model --all-targets -- -D warnings
```

The optional real-source test uses `CITYJSON_DELFT_FIXTURE` pointing to
`cityjson/cjio` commit `35728539127f71b1d5ae458169ff84050e5e20ad`,
`tests/data/delft_1b.json`, SHA256
`801108bbd09fa0e62bceeaeaf3cf15c379041ae11489828190584914841e0cda`.
It checks every emitted vertex against an independently transformed source ring.
The fixture is research-only and not redistributed; without it the test prints
an explicit skip message. Synthetic invariant tests always run.

## 3DBAG display meshes

Use `parse_3dbag_cityjson(bytes: &[u8], options: &ParseOptions) -> Result<CityModel, CityError>`
after establishing 3DBAG provenance. Pass one normalized CityJSON page at a time,
with the page's original transform and EPSG:7415 declaration. When flattening
3DBAG's feature collection, reindex each feature's boundaries against that
page's merged vertex array. `ParseOptions::default()` selects the highest
available LoD per object, including LoD 2.2 parts and LoD 0 parent footprints.
For native replay use `inspect_cityjson --3dbag page.city.json`.

Source coordinates are easting, northing and NAP height in metres. Add each
feature's f64 origin to its local XYZ positions in f64 and apply the consumer's
placement and axis mapping once. Use exact source IDs for identity and
`geometry_index`, `surface_index` and `boundary_path` for face provenance.

The provider path requires integer grid coordinates and a positive transform
scale no coarser than 1 mm per axis. It tests the signed distance range over
the exterior and all holes against the grid cell width projected onto the
exterior's Newell normal, with a 1 nm allowance for floating-point roundoff.
This bound applies even to long faces. It uses the existing area check and, for
faces outside the strict tolerance, requires preserved ring edges and valid
triangle winding after f32 conversion. Vertices stay at their source positions.
The grid bound is a conservative test with a fixed normal and cannot determine
whether an individual deviation came from rounding. The CityJSON
entry point keeps the strict relative tolerance.

- `surface_quantization_accepted` identifies each face admitted outside the strict
  tolerance and records its measured band and limit in metres.
- `surface_refused` identifies each omitted face and sets `complete = false`.
- `parent_footprint_suppressed` identifies a retained Building record whose LoD 0
  footprint mesh was removed because a reciprocally linked BuildingPart had
  drawable solid geometry. A parent keeps its footprint when no linked part
  draws a solid. A part with some refused faces still makes the page incomplete.

These meshes are for display. Page admission does not establish acquisition
completeness, shell closure, or suitability for quantitative shadows. Preserve
diagnostics and the page's incomplete status when moving the data downstream.

## CityGML building subset

`parse_citygml(bytes, options)` returns the same owned `CityModel`. The native
inspection example auto-detects XML and can inspect `.gml` inputs too.

The bounded quick-xml namespace reader supports CityGML 1.0/2.0 Building and
BuildingPart, polygonal surface/solid containers, inline closed LinearRing
boundaries, exterior/interior rings, `pos` and `posList`, numeric LoD selection,
and local geometry XLinks. Solid references and boundedBy definitions of one
source polygon produce one mesh part. Long local reference chains use an explicit
stack, cycle tracking, visited source identities and a shared work budget.
Geometry outside any `lodN` property has no LoD: it is emitted without one, and
an explicit `preferred_lod` leaves it out with a `missing_lod` diagnostic.
Attributes retain scalar properties, units, codeSpace and generic attributes; a
generic attribute that repeats another property's name, `sourceId` or `sourceNode`
is stored as `generic:<name>`;
object hierarchy and polygon/source identities remain available.

Each source attribute is a record with its `value`. If a name repeats, the record
holds the last value, and its `earlierValues` lists the records before it in
document order. A `genericAttributeSet` is a record with `type`, its members in
`attributes` and no `value`; sets can hold sets. Generic attributes without a name or
a value are left out with an `attribute_refused` diagnostic that gives their number,
including the members of a set without a name.

Structured properties, such as addresses and external references, and the attributes
of boundary surfaces, doors, windows, rooms and installations are not read. They have
no diagnostic, and `complete` says nothing about them.

Metadata includes `format: "CityGML"`, raw `referenceSystem`, `axisLabels`,
`uomLabels` and all explicit coordinate declarations with source XML node indices.
Dimensions inherit through ancestors, with a CityModel envelope fallback; without
any `srsDimension` they are three, unless `axisLabels` says otherwise, which is
refused.
Coordinates remain in declared order and units; mixed CRS/axis/unit declarations
reject admission. Missing declarations are never filled with an inferred CRS or
vertical datum. XML 1.0 and quick-xml's supported input encodings are accepted;
DTDs, custom entities, remote XLink fetching and duplicate gml:id are refused.

A surface outside the strict tolerance is kept if the rounding of its coordinates
explains the bend. The most decimals written in the polygon give the step: with
three decimals a vertex moved by up to 0.0005 along each axis. The surface is kept
if some plane has all its vertices within that distance, measured per axis, and
is then noted as `surface_quantization_accepted`. Its vertices stay where the
source has them. Fewer than three decimals or an exponent are no evidence, and only
the strict tolerance applies. A sliver along a straight edge of such a surface may
face away from it or be left out; it is at most a few steps wide.

This is a building-focused subset, not general CityGML conformance. Non-building
city objects (including relief TINs), ADE, appearance, OrientableSurface, implicit
geometry, curved geometry, unsupported GML elements and unsupported reference
targets produce explicit incomplete diagnostics. Unsupported city objects in
`cityObjectMember`, `gml:featureMember` and `gml:featureMembers` are counted per
type, one diagnostic each, listed before unresolved members. A member that links to
a building of the same file is resolved. At most 1,000 problems are listed; a last
`diagnostics_not_listed` diagnostic gives the number of any others, in its message
and in JSON also as `count`. LinearRing references and old
`gml:coordinates` representations are refused. Solid validity and watertightness
are not certified. A configurable XML node limit supplements byte, depth, event,
reference, source-vertex, polygon, metadata and output budgets.

Set `CITYGML_SOURCE_DIRECTORY` to the local research corpus directory to run the
three real XML controls (`building-v1.gml`, `building-v2.gml`,
`building-lod2.gml`). They remain outside git because redistribution rights are
unreviewed. The OGC LoD2 control is
`https://schemas.opengis.net/citygml/examples/2.0/building/Building_LOD2-EPSG25832.gml`,
SHA256 `dab44af4b1b2bab21ac2607a7e7feb65fa99d23bdd6a7e3ca82e5d24257075d0`.
It has seven building polygons referenced by its solid and independently declared
by boundary surfaces; tests require seven emitted parts and its known source
bounding box. Its relief and address-point content is explicitly unsupported.

## Georeferenced height grids

`build_height_grid(&HeightGrid, &Limits)` converts an already georeferenced,
row-major grid into one `TINRelief` feature with a `ground` render part.
`parse_height_grid(bytes, limits)` adds bounded JSON byte/value/nesting admission
before serde allocation and calls that same primitive. `HeightGrid` contains
`width`, `height`, source-XYZ projected-metre `positions`, a sample `valid` mask
and raw `metadata`. Metadata is retained verbatim; the caller supplies its source,
CRS, vertical datum and operation provenance. There is no vertical conversion.

Every cell is split along the same diagonal, except where one end of it has no
data: the other diagonal then draws the three samples that are left. Only triangles
whose three source samples are valid are generated. No-data samples are never interpolated, inserted in the output or bridged
by filling. Missing samples produce an explicit diagnostic and `complete=false`.
All-missing grids produce an explicit empty mesh. Coordinate positions determine
positive-Z winding for either raster row/column sign, but the whole grid must turn
one way: a grid that folds back over itself is refused. Area-weighted normals use
f64 source coordinates and shared nalgebra operations; output vertices use the
existing f64 feature origin/local-f32 mesh contract. Only referenced samples are
compacted into the mesh. Degenerate projected triangles, nonfinite coordinates
(including masked placeholders) and f32-overflowing local spans are refused.

Checked dimension products, source/output vertex counts, attempted triangle work,
triangle/index counts and known aggregate source/output/scratch bytes are bounded
before their allocations. Metadata value count, nesting and serialized bytes are
bounded too. `max_surfaces` serves as the triangle cap; its shared default is
500,000, so a fully valid 512-by-512 grid requires a different explicit profile.
These are known-buffer/serialized-data bounds, not a whole allocator-heap claim.

Raster decoding, pixel-center/corner semantics, coordinate operations, compatible
vertical references, resampling and border halos belong to the producer.
Adjacent windows preserve their shared supplied samples; independently smoothed
edge normals for nonplanar windows require producer-provided halos or another
explicit seam policy. No global DEM coverage or accuracy is implied by this
synthetic-invariant-tested topology primitive.
