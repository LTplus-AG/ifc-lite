# LandXML

ifc-lite loads LandXML surveying and infrastructure data natively and federates it alongside
IFC models and point clouds. LandXML records stay LandXML — **no `Ifc*` entities are invented
from them**.

This page describes what loads, what is kept but not drawn, what is refused, and what export
does in both directions: LandXML to IFC, and IFC terrain back to a LandXML surface. For the evidence behind interoperability claims, see the
[coverage ledger](../architecture/landxml-coverage-ledger.md); a capability being implemented
is recorded separately there from whether a given producer's export has been verified.

## Opening a file

Drop a `.xml` file into the viewer, or add it as a federated model. It goes through the same
`loadFile` path as every other format, so federation, selection, and the properties panel work
the same way.

Schema versions 1.0, 1.1 and 1.2 are recognised by namespace:

```
http://www.landxml.org/schema/LandXML-1.0
http://www.landxml.org/schema/LandXML-1.1
http://www.landxml.org/schema/LandXML-1.2
```

A file whose root element or namespace is not one of these is refused — a generic `.xml` is not
assumed to be LandXML just because of its extension.

Vendor profiles that merely reuse the LandXML namespace are **not** silently reinterpreted as
ordinary LandXML. InfraModel is refused explicitly rather than partially parsed.

## What is drawn

Triangulated surfaces (`Surfaces/Surface` with `Definition surfType="TIN"`) are meshed and
rendered, both when the producer authored `Faces` and when a boundary/breakline definition can be
deterministically triangulated.

Pipes (`PipeNetworks`) are drawn as meshes along a straight route between their two structures,
or as two straight segments through an authored pass-through point. Circular and elliptical pipes
become ten-sided tubes, rectangular ones keep their rectangle. A pipe end sits at the invert
elevation its structure gives for that pipe, else at the structure's centre elevation. Pipes
that cannot be drawn this way, such as egg-shaped ones or ones without a complete route, are
reported as warnings. At most 10,000 pipes are drawn. Structures themselves are not drawn.

The viewer also draws this linework, when the file declares `<Units>`:

- surface boundaries and breaklines with 3D points, and contours that are 3D or state `elev`
- horizontal alignments, in plan: their profile is not applied
- parcels and plan features
- COGO points and monuments, as small crosses

While a record is selected under **LandXML Source**, other linework is hidden.

## What is kept but not drawn

These are parsed, preserved with stable source identities, and inspectable in the properties
panel under **LandXML Source**, but the viewer does not draw them:

- stationing, cant and superelevation (IFC export writes horizontal alignments as
  `IfcAlignment` and station equations as station referents, see [Export](#export); cant and
  superelevation are not exported)
- profiles, vertical curves, roadways and cross-sections (IFC export writes an alignment's
  design profile as `IfcAlignmentVertical`)
- pipe network structures
- a surface with more than one `Definition` (the schema allows up to three). It is reported as
  unsupported with a warning, keeps the first `Definition`'s attributes and every TIN
  definition's points and faces, and the file's other surfaces still render

This is deliberate. A preserved record is honest about what the file said; a fabricated one is
not. Alignments can also be probed numerically (station, offset, elevation).

A cross-section record that cannot say what it describes refuses the whole file: a
`CrossSectSurf` whose `name` is missing or blank, or a `CrossSectPnt` with neither coordinates
nor a non-blank `pntRef`. `CrossSectPnt` text is split on XML whitespace only, so text such as a
lone `&#xA0;` is refused as a non-numeric coordinate rather than read as "no coordinates".

## Units are required for anything renderable

LandXML 1.2 makes `<Units>` mandatory. ifc-lite enforces that for any surface it would otherwise
render:

```
LXML009: a numeric, renderable TIN surface requires a LandXML/Units element
         with a linearUnit attribute
```

The rule is applied identically on every parse path, streaming and non-streaming (all of them run
one XML driver), so a file cannot render on one path and be refused on another. The one difference:
a streaming parse that already emitted its header with an assumed unit, because a surface that draws
to scale completed before `<Units>`, refuses a `<Units>` that arrives afterwards (the surfaces it
already drained were scaled by the assumption); a non-streaming parse has read the whole document
and uses the declared units, with a warning.

A unitless file is **not** rejected outright: surfaces that would only ever be preserved-only
remain inspectable. Only a numeric surface that would be drawn to scale needs a declared unit,
because drawing it to scale is precisely what cannot be done without one.

!!! note "Producers that omit `<Units>`"

    Some exporters emit no `<Units>` element at all, which makes their output invalid against the
    LandXML 1.2 schema. The unit is never guessed from coordinate magnitude. If you control the
    exporter, emitting `<Units>` is the fix.

## Resolving plan references in Rust

Use `LandXmlPlanResolver::for_document(&plan)` to share the same work limit as
the streaming and WebAssembly adapters. Reuse the resolver across lookups so
that aliases are cached. With a custom limit (`LandXmlPlanResolver::new`),
allow one work unit per COGO point to rebuild the index after deserialization
or point replacement, plus the cost of following the references. A failed
rebuild leaves the index empty. Parcel topology has its own per-parcel limit.

## Coordinate order

LandXML point text is **northing, easting, elevation** — not X, Y, Z. ifc-lite reads it that way.

A file that writes easting first still loads and still produces a well-formed mesh, because a
transposition is a reflection. It will be placed and oriented wrongly against any correctly
georeferenced model, and no count-based check will notice. If terrain appears mirrored or lands
in the wrong place relative to a federated IFC model, compare a point's coordinates against the
file's declared CRS before assuming a renderer fault.

## Georeferencing and federation

A declared `CoordinateSystem` is carried through the format-neutral georeferencing contract, so
LandXML, IFC and point-cloud sources can be placed in one coordinate frame. Horizontal and
vertical references are tracked separately, and an unresolvable reference is an explicit refusal
rather than a silent identity transform.

To be aligned with a georeferenced model, the LandXML `CoordinateSystem` must declare its
horizontal CRS (`epsgCode`, or an `EPSG:<n>` `horizontalDatum`) and an `EPSG:<n>`
`verticalDatum`. The anchor must declare a vertical datum too; for IFC that is
`IfcProjectedCRS.VerticalDatum`, which can be set in the Georeferencing panel. A display `name`
such as `name="EPSG:31467"` is not read as a declaration unless you choose to (see below).
Without alignment the surface keeps its map coordinates, and next to a model in local coordinates
that is usually far outside the shared render frame. The load is then refused, and the message lists each missing or conflicting
declaration.

### Assumptions you can choose

Two of those missing declarations are common in real files, so the viewer lets you assume them.
Both are **off by default**: without your choice, a file that does not declare them is refused as
described above. Neither is ever applied silently.

| Assumption | What it assumes | If the assumption is wrong |
|---|---|---|
| **Assume a shared height system** | The LandXML, the anchor model, or both declare no vertical datum. Heights are placed as written, as if both used the same height system. | The surface sits too high or too low by the difference between the two height systems. |
| **Read an EPSG code from the coordinate system name** | The `CoordinateSystem` declares no `epsgCode` and no `EPSG:<n>` `horizontalDatum`, but its `name` is exactly `EPSG:<n>`, for example `name="EPSG:31467"`. That code is used as the horizontal CRS. No other name is read: `CH1903+ / LV95` or `EPSG 31467` is still refused. | If the name was only a label, the surface lands in the wrong place. |

An assumption is used only where it is needed. If the file declares the datum or the code
itself, the declaration wins, and enabling an assumption changes nothing for that file. A real
conflict is never covered by an assumption: two different declared vertical datums, or two
horizontal CRSs that cannot be reprojected onto each other, are still refused.

You can choose them in two places:

- **When a load is refused.** If one or both assumptions would let the file line up, the refusal
  appears as a prompt over the viewport. It shows the refusal message, then one checkbox per
  assumption that would help, each with what it assumes and what goes wrong if it does not hold.
  All are checked to start with. **Load with these assumptions** reloads the file with exactly
  the checked ones, for this load only. **Always assume this** also turns the checked ones on in
  Settings for every later file, then reloads. **Cancel** loads nothing. A refusal that no
  assumption would fix, such as a CRS mismatch or a surface that is genuinely too far away, shows
  only the message.
- **In Settings.** Open Settings, then **General → LandXML georeferencing**. The two switches
  apply to every LandXML you add to a georeferenced model from then on. They are saved in this
  browser.

A model placed using an assumption is marked **Assumed** in its model information panel (select
the model in the hierarchy). Each
assumption it used is listed in words, for example "Heights assumed to share the anchor model's
height system: no vertical datum is declared" or "EPSG:31467 read from the CoordinateSystem name:
no EPSG code is declared". A model aligned on declared CRSs alone has no such mark, even if the
assumptions are switched on.

## Imagery on terrain

LandXML has no raster element, so imagery always comes from a separate georeferenced file or a
map service. To drape a file, drop the image together with its sidecars onto the viewer while a
LandXML terrain is loaded: it is draped onto the loaded terrain and creates no model.

| Source | Placement and CRS | Exported to IFC |
|---|---|---|
| GeoTIFF | its geotransform tags, else a world file beside it (`.tfw`, `.tifw`, `.tiffw`, `.wld`); its EPSG geokey, else a `.aux.xml` or `.prj` naming an EPSG code | can be, as a lossless PNG |
| PNG or JPEG | a world file beside it (`.pgw`, `.pngw`, `.jgw`, `.jpgw`, `.jpegw`, `.wld`) and a `.aux.xml` or `.prj` naming an EPSG code | can be, as the original bytes |
| XYZ tiles or WMS | the EPSG:3857 tile grid, or a WMS 1.1.1 `GetMap` in the terrain's CRS over the terrain's extent | never: the viewer drape only |

Sidecars are matched by the image's name: `ortho.png` pairs with `ortho.pgw` (or `ortho.wld`) and `ortho.prj`, and a GDAL sidecar must carry the full image name, `ortho.png.aux.xml`. A `terrain.prj` next to `ortho.png` is not attached, and the drape is refused.

Map tiles are draped from the **Terrain Imagery** card in the terrain's model information panel
(select the model in the hierarchy); the card offers the service form once the terrain declares a
CRS. Pick **XYZ tiles** and give an http(s) URL template containing `{z}`, `{x}` and `{y}` and a
zoom from 0 to 24, or pick **WMS** and give the endpoint, at least one layer and a ground distance
per pixel, then choose **Drape tiles**. A mosaic wider than 16 tiles per side, or a WMS image
above 4096 pixels per side, is refused rather than truncated.

The drape is refused, never guessed, when the terrain declares no EPSG code, the image has no
placement or no EPSG CRS, the image CRS cannot be reprojected exactly onto the terrain's, the
image is not planar in the terrain's CRS to within half a pixel, or the image covers no vertex.
A decoded image above 64 megapixels is refused. Where the image does not reach, the terrain
keeps its flat colour. The full contract is §15 of the
[LandXML → IFC mapping](../architecture/landxml-to-ifc-mapping.md).

## Export

There are two separate exports, one in each direction. Neither is a round trip of the other.

### LandXML → IFC

A LandXML model can be converted to IFC4X3, under the reviewed mapping in
[LandXML → IFC mapping](../architecture/landxml-to-ifc-mapping.md) (v1.4). The conversion is
derived: it does not replace the source records, which remain the authoritative model in the
viewer. From code, the converter is `landXmlToIfc` in `@ifc-lite/create`;
`LANDXML_IFC_MAPPING_VERSION` names the mapping version it implements.

What v1.4 writes:

| LandXML record | IFC4X3 |
|---|---|
| A renderable TIN `Surface` | `IfcGeographicElement` / `.TERRAIN.` carrying an `IfcTriangulatedIrregularNetwork` |
| A `CgPoint` | `IfcAnnotation` / `.SURVEY.` with a property set |
| A horizontal `Alignment` (lines, circular arcs, clothoid spirals) | `IfcAlignment` with its horizontal layout, geometry and start station |
| A written alignment's design profile (`Profile/ProfAlign`: grades, `ParaCurve`, `UnsymParaCurve`, `CircCurve`) | `IfcAlignmentVertical` and an `IfcGradientCurve` along the horizontal curve |
| A written alignment's station equations (`StaEquation`) | `IfcReferent` / `.STATION.` with `Pset_Stationing` |
| A declared `CoordinateSystem` | `IfcProjectedCRS` + `IfcMapConversion` |
| Imagery draped from a file (see [Imagery on terrain](#imagery-on-terrain)) | `IfcImageTexture` on the TIN, packaged as `.ifcZIP` |

Draped file imagery is written only when the terrain surface it covers is itself written and the
appearance planner can texture every written surface without rewriting other entities. When it
cannot, the terrain is exported untextured as plain `.ifc` and the imagery is reported as refused
with the reason.

An alignment is written only when **every** segment is a line, circular arc or clothoid, each
segment reproduces its authored end point, and consecutive segments meet. Anything else (an
`IrregularLine`, another spiral type, an unresolved point reference, a gap) refuses that alignment
whole, naming the segment and the reason. A gap would make every later station wrong, so a partial
alignment is never written.

A profile is written only for a written alignment that has exactly one design profile. A sampled
ground profile (`ProfSurf`), a profile whose alignment is refused or not in the file, and a
profile station that station equations place nowhere or in more than one place are refused by
name. An alignment's station equations are written all or none; when they are refused, the
alignment is still written with its start station only.

Everything else — cant, superelevation, cross sections, roadways, parcels, monuments, plan
features, pipe networks, the refused profiles and station equations above, and a surface's
breaklines, boundaries and contours — is **named in the export dialog before you commit**, by
record family and count. A partial export is allowed; a silent partial is not.

The dialog refuses outright when nothing in the file is covered, rather than producing a valid,
empty, useless IFC. It also refuses when the target schema is not IFC4X3: the mapping derives
IFC4X3 STEP only (declared as `IFC4X3_ADD2`, the ISO 16739-1:2024 identifier), so IFC5/IFCX is not
a conversion target.

Two things the dialog states because the geometry cannot:

- **An assumed linear unit.** If the source declares no `<Units>` and you supplied one at load
  time, every coordinate is at that operator-chosen scale. The IFC records the assumption in a
  `LandXML_Conversion` property set on the site.
- **The coordinate reference system.** With no declared CRS, no georeferencing is written at all
  (rather than a placeholder). With one, `IfcProjectedCRS.Name` is, first match wins: the
  declared EPSG code as `EPSG:<n>` (from `CoordinateSystem@epsgCode`, or an `EPSG:<n>` id in
  `horizontalDatum`), because IFC asks for an EPSG-qualified name where one exists; else
  `CoordinateSystem@name` verbatim (for example `CH1903+ / LV95`); else `horizontalDatum`
  verbatim. A file that writes both a name and a code (3D-Win's `name="GK21" epsgCode="3875"`)
  is therefore named `EPSG:3875`. ifc-lite never resolves the name to an EPSG definition, and
  the coordinate-order plausibility check still cannot run, because it needs that CRS's
  coordinate bounds. A source whose point text was written easting-first produces a mirrored surface that
  still renders and still passes every count check, so verify the source before relying on the
  position.

Also available, and still the recommended route when a downstream tool can read the source:

- **Download the original LandXML.** The export dialog offers the source file back, unchanged.
- **Changes only (JSON delta)** export. Mutation deltas are source-independent JSON, not synthesised IFC, so
  the mapping does not apply to them.

### IFC terrain → LandXML

An IFC terrain can be exported as a LandXML 1.2 TIN surface for civil and survey tools. Select
one or more terrain products in one IFC model and choose **LandXML (terrain)** in the export
menu or the command palette. The viewer checks the selection with the real exporter before you
commit and downloads `<model>_terrain.xml`. Terrain selected across several federated models is
refused; export one model at a time. From code, the exporter is `GeometryProcessor.exportLandXmlTerrain` (see
[Exporting](exporting.md#landxml-terrain-export)).

This export writes a terrain triangulation that was already authored. It is not a general
geometry converter. Nothing is re-triangulated, repaired or sampled from the rendered mesh. The
contract follows openBIM-surveyor's `IFC_TERRAIN_TO_LANDXML.md`, with three differences: an
`IfcSite` is accepted as well as an `IfcGeographicElement`; a flag-free
`IfcTriangulatedIrregularNetwork` is accepted; and an omitted `MapUnit` means the project length
unit, as IFC defines it, instead of being refused.

| IFC | LandXML 1.2 |
|---|---|
| Each selected `IfcGeographicElement` or `IfcSite`, in selection order | One `<Surface>`, `<Definition surfType="TIN">` |
| Product `Name` (else `GlobalId`), or the name typed in the dialog | `Surface@name`. A repeated name gets a ` (2)`, ` (3)` … suffix |
| Product `GlobalId` | `Surface@OID` |
| `IfcTriangulatedFaceSet.Coordinates`, through `PnIndex` when present | `<Pnts>`, one `<P>` per vertex in authored order, ids from 1 |
| `CoordIndex` | `<Faces>`, one `<F>` per triangle, unchanged |
| Vertex, through the product placement and then the context's `IfcMapConversion` / `IfcMapConversionScaled` | `<P>` text as **northing easting elevation**, in the chosen unit (metres by default) |
| `IfcProjectedCRS.Name` | `CoordinateSystem@name`, plus `epsgCode` when the name is `EPSG:<n>` |
| `IfcProjectedCRS.GeodeticDatum` / `VerticalDatum` | `CoordinateSystem@horizontalDatum` / `@verticalDatum` |
| `IfcProject.Name` (else `LongName`) | `Project@name` |

The dialog has three options, applied when you export (#7618):

- **Units**: metres (`<Metric linearUnit="meter">`, the default), international feet
  (`<Imperial linearUnit="foot" elevationUnit="feet">`) or US survey feet
  (`<Imperial linearUnit="USSurveyFoot" elevationUnit="feet">`). LandXML 1.2 has no US survey foot
  for elevations, so in that mode heights are written in international feet. Both units are
  declared, so any reader converts them exactly.
- **Decimal places** in the written unit: 3, 4 or 6. The default 6 rounds to a micrometre in
  metres, far below survey precision; 3 is millimetres in metres, as machine-control files usually
  carry. Trailing zeros are trimmed and numbers are never in exponent form. A precision so coarse
  that a triangle collapses onto a line or point is refused, naming the face; choose more decimal
  places.
- **Surface name**, per surface. It starts as the IFC name; a blank name keeps it.

The map conversion is found through the representation's own context, following `ParentContext`
from a subcontext. `MapUnit` and the project length unit are both converted to metres first, and
the chosen unit is applied once, when the file is written. For how ifc-lite reads the map
conversion elsewhere, see
[map units](exporting.md#map-units-for-interoperability) and
[map rotation and scale](exporting.md#map-rotation-and-scale-for-interoperability).

The export fails closed. It writes nothing, and the error (`TERRAIN_REFUSED`) names the product or
attribute at fault, when:

- a selected product is not an `IfcGeographicElement` or `IfcSite`;
- the product has no `IfcTriangulatedFaceSet`, or more than one;
- the face set is an `IfcTriangulatedIrregularNetwork` with any non-zero `Flags`, because
  breaklines, voids and hidden faces have no place in a plain LandXML face list;
- a coordinate is not finite, a face is not three distinct existing vertices, or a face is
  degenerate in map coordinates;
- the representation's context has no `IfcMapConversion`, or more than one, or the conversion
  is numerically invalid. Local coordinates are never treated as map coordinates;
- the map conversion's source context has a non-identity `WorldCoordinateSystem`;
- `TargetCRS` is not an `IfcProjectedCRS`, or has no `Name`;
- the model has no single `IfcProject` with exactly one length unit, or a length unit cannot be
  converted to metres exactly;
- `Scale` is omitted while the map unit and the project unit differ;
- the product's placement chain fails the same checks map normalization applies;
- the selected terrains are in different coordinate systems. One LandXML file carries one
  `CoordinateSystem`, so their `IfcProjectedCRS` declarations must agree exactly on `Name`,
  `GeodeticDatum`, `VerticalDatum`, `MapProjection`, `MapZone`, `MapUnit`, and the IFC4X3
  `IfcWellKnownText` (a WKT on only one terrain's CRS also counts). `Description` is free text
  and only counts when both state a compound as their whole value (`EPSG:<h>+<v>`,
  `EPSG:<h>+EPSG:<v>` or the OGC compound URN) and the codes differ. The same `Name` in another UTM zone, or Descriptions `EPSG:2056+5728` and
  `EPSG:2056+5703`, are refused. The error names both terrains and the attribute; export them separately. Their map
  conversions may differ, since each terrain's own is applied before writing.

## Diagnostics

Parse failures carry a stable code:

| Code | Meaning |
| --- | --- |
| `LXML001` | input exceeds the configured byte limit |
| `LXML002` | `DOCTYPE` is not allowed |
| `LXML003` | unknown XML entity reference |
| `LXML004` | a bounded resource ceiling was hit (depth, text, attribute, token) |
| `LXML005` | ingestion cancelled by the host |
| `LXML006` | malformed or undecodable XML |
| `LXML007` | root namespace is not a recognised LandXML namespace |
| `LXML008` | recognised namespace with an unknown `version` |
| `LXML009` | a required attribute or element is missing, or content is semantically invalid |

Two refusals apply to every parse path alike. A numeric field (`<P>`, `<F>`, a point list, a
`<CgPoint>`, an alignment point) that contains a child element is refused (`LXML009`) rather than
read as the text around the element, and a character reference to something that is not an XML
character (`&#0;`, `&#xB;`, `&#xFFFE;`) is malformed XML (`LXML006`), in text and in attribute
values.

Terrain triangulation refusals use a separate `LXMLT###` family, and alignment numeric evaluation
uses `LXMLA###`. Both are reported as diagnostics on the model rather than as load failures, so a
file that cannot be triangulated still opens with its source records intact.

## Out of scope

Native LandXML authoring, exporting anything other than an authored IFC terrain triangulation
(alignments, points, breaklines and other records), survey adjustment, hydraulic analysis,
cadastral certification, and corridor reconstruction from unsupported records.
