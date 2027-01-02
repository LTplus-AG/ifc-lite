# Georeferencing

A georeferenced IFC model says where on Earth it is. In IFC4 and IFC4X3 that is an `IfcMapConversion` (where the project origin lies on the map, how the model is turned and scaled) onto an `IfcProjectedCRS` (which map: an EPSG code and its unit). IFC2X3 has neither entity; the buildingSMART convention puts the same values in two property sets, `ePSet_MapConversion` and `ePSet_ProjectedCRS`. ifc-lite reads those sets on the IfcSite, IfcProject or IfcBuilding and writes new ones on the IfcSite. It also reads the IFC4X3 operations carried the same way in IFC2X3 and IFC4 files, with the entity attribute names as property names: `ePSet_MapConversionScaled` (FactorX/Y/Z, beside or instead of `ePSet_MapConversion`), `ePSet_RigidOperation` (FirstCoordinate, SecondCoordinate, Height; read only when there is no conversion set) and `ePSet_GeographicCRS` (lon/lat, with an `AngleUnit` label; read only for an `ePSet_RigidOperation` and when there is no `ePSet_ProjectedCRS`). Any casing of the set names is accepted. These sets are read, not written: `update` refuses beside the ones the reader uses, and `remove` or `set` with `replace` deletes every copy. When an export writes `IfcMapConversion` / `IfcProjectedCRS` for a georeferencing edit in a file that also has `ePSet_MapConversion` / `ePSet_ProjectedCRS`, those existing sets take the same values; none is created. The export keeps the earlier values and warns if the sets cannot hold the new georeference, or if a georeferencing property uses a list or carries its own `Unit`. A model can also carry an approximate site point, IfcSite `RefLatitude` / `RefLongitude` / `RefElevation`; it may be missing, as may the IfcSite itself.

For custom projected CRSs in IFC2X3, ifc-lite reads the IfcOpenShell convention where `ePSet_ProjectedCRS.Name` is `WKT` and `ePSet_ProjectedCRS.Description` contains the definition. The viewer uses the definition to place the model in World View.

ifc-lite reads, writes, checks and fixes all of these, from the CLI, the MCP server and the SDK.

| Task | CLI | MCP tool | SDK |
|---|---|---|---|
| Read | `ifc-lite georef show` | `georeferencing` | `bim.georef.get()` |
| Write | `ifc-lite georef set` / `update` / `remove` | `georeferencing_write` | `bim.georef.set()` / `update()` / `remove()` / `setSite()` |
| Check | `ifc-lite georef check` | `georeferencing_check` | `bim.georef.check()` |
| Fix | `ifc-lite georef fix` (= `check --fix`) | `georeferencing_fix` | `bim.georef.planFixes()` + `fix()` |

## Place a model in the viewer

Open **View → Site**. The **Site** panel opens on its **Location** tab. For a model without a position, choose **Add Georeferencing**. You can start without opening the Model workspace first.

The same controls are in the **Properties** panel: select the model and choose **Location & context**.

1. Search for a city or a projected EPSG code. **Paris** previews the Eiffel Tower in Lambert-93. **Manhattan** previews Times Square in UTM zone 18N. Each shortcut shows its projected coordinate system.
2. The 3D globe opens (**Place on 3D globe**). Click a region to zoom in, then click the site to preview the **model centre**. Confirm with **Place and refine in 3D**. Close the globe to use a map or surveyed coordinates instead.
3. On the map, place the **project origin** at the suggested pin, search for an address, or click a point on the map. For surveyed coordinates, expand **Enter exact origin coordinates** and enter **Easting**, **Northing** and **Elevation** in the displayed map unit. City pins offer the ground height for local Z = 0. Disable it to start at zero, which is also the start when there is no terrain data; the panel then says why. Check the height and vertical datum before using the placement for analysis.
4. Confirm the position. This writes it to the open model and opens the Model workspace. Cancelling the preview leaves the file untouched. A single Undo removes the new placement.
5. Choose **Adjust placement in 3D** to move and rotate the model in World View. From Site, the panel changes to its **Placement** tab. From Properties with Site closed, the standalone **Placement** panel opens on its **Georeference** tab. Refine the values under **Georeference** and choose **Set as georeference**.

In the open globe or the Location map search box, paste decimal degrees in **latitude, longitude** order and select the result. For example, `40.7128, -74.0060` places a pin in New York. The viewer resolves a complete pair locally. The map and terrain can still make network requests.

To load terrain and neighbouring buildings around a positioned model, open **Site → Layers**. Loading sends a box around the site to the listed providers. See [Site Context](site-context.md) for the available data, its limits and the messages in the panel.

If the model names no height reference, the panel can offer to declare one, for example **Declare EPSG:5709**. Do this only if the model's heights already use that reference. It writes the name of the height reference into the model. It converts no elevation and moves nothing. **Regional coverage** lists the regions with detailed layers and the height reference each one needs.

If a source building overlaps the project, select it and choose **Hide context building** in Properties. **Restore hidden context buildings** in the Buildings layer brings back only those you hid this way.

### Where the ground height comes from

Every ground height the viewer suggests is read from the open terrain tiles of [Mapterhorn](https://mapterhorn.com/attribution), the source of the worldwide terrain in the Site panel. It does not depend on what the 3D view shows. The panel names the source and its height system next to the value:

- **Detailed national or regional model**: a bare-earth model in most countries that publish one. The height is in that model's own height system, for example LN02 in Switzerland or NAP in the Netherlands.
- **About 30 m detail**: the worldwide model, with heights in EGM2008. It includes roofs and trees, so the value can be too high in a city or a forest. A few national models are equally coarse and keep their own height system.

IFClite does not convert the height to the model's vertical datum; national systems can differ from EGM2008 by a metre or more. If you marked the model's heights as ellipsoidal, the EGM96 geoid height is added when you apply the value. The mark applies to that model only and goes when the model is removed. Refreshing the model from its file or cloud source keeps the mark. The suggestion is not survey data.

The 3D world does not wait for this height. The model is placed first, and the suggestion appears in the panel when the terrain service has answered. A height you entered in the meantime stays as it is. If the ground turns out to lie above the camera, the camera rises to it over one second. If you move the model, the old suggestion disappears and the height at the new place is read. After a move of less than about two kilometres, the 3D view keeps the ground it had until the new height arrives, also when the service gives none. That height is not offered as a suggestion. After a longer move, only the camera stays where it was until the new height arrives. If there is none, a camera that was raised goes down to its own height over one second.

### Georeferencing rotation and scale

The model information panel's **Location** pin and **Origin Lat/Lon** show
the declared georeference origin: `IfcMapConversion.Eastings` and
`Northings` transformed from `IfcProjectedCRS` to WGS84. Picking or searching
for a new origin writes that position back to Eastings/Northings. The origin
does not depend on the geometry bounds, RTC rebasing, model rotation, or Scale.
For files whose geometry is already in absolute map coordinates, editing a
nearby origin can leave the footprint stationary under the existing
double-georeference correction; relocate that geometry through source placements.

If terrain elevation is available for a picked origin, applying it also sets
the model base at that sampled elevation. This derives `OrthogonalHeight`
using the geometry elevation; the sampled height is not copied directly to
`OrthogonalHeight`. The elevation label explains this behavior.

The footprint, 3D world and geometry exports also apply the element placements
and map conversion. They can differ from the declared origin. A geometry
centre at least 100 km from the origin raises a distance message; check the
source model's placements before treating a correct origin pin as evidence
that the geometry itself is correctly georeferenced.

For a model with one usable `IfcSite`, a Location warning reports disagreement
between `RefLatitude`/`RefLongitude` and that site's placement origin transformed
through `IfcMapConversion`. It allows five metres plus the rounding uncertainty
of the authored angles; whole-second angles therefore have a larger tolerance
than angles with millionths of a second. Neutral map conversions, zero-coordinate
placeholders, ambiguous sites and unresolved placements are skipped. Omitted
optional directions use IFC defaults; explicit unreadable or invalid directions
make the comparison unavailable. Check the source coordinates and datum when this warning appears.

The georeferencing field **Model rotation in map coordinates** is the
counterclockwise angle from map East to the model's local X-axis, viewed from
above in IFC's Z-up coordinates. Positive values rotate counterclockwise;
negative values rotate clockwise. It is derived as
`atan2(XAxisOrdinate, XAxisAbscissa)`, converted to degrees.

`IfcMapConversion.XAxisAbscissa` and `XAxisOrdinate` store a direction vector,
rather than an angle. Its length need not be 1: `(2, 2)` and `(1, 1)` both mean
`+45°`. IFC-Lite uses the direction without adding scale from the vector's
length. Editing the angle writes `XAxisAbscissa = cos(angle)` and
`XAxisOrdinate = sin(angle)`. An omitted `Scale` has an effective value of 1;
**Default: 1** distinguishes that default from an explicitly authored value.
[IFC map conversion definition](https://standards.buildingsmart.org/IFC/RELEASE/IFC4_3/HTML/lexical/IfcMapConversion.htm).

When comparing with Bonsai/IfcOpenShell, check which direction the angle
describes. IfcOpenShell's grid-north convention describes the inverse rotation,
from project north to grid north, so its sign is opposite. For example,
`XAxisAbscissa = 0.995644` and `XAxisOrdinate = +0.093239` give approximately
`+5.35°` model rotation here and `−5.35°` under the grid-north convention.
[IfcOpenShell angle convention](https://docs.ifcopenshell.org/autoapi/ifcopenshell/util/geolocation/index.html#ifcopenshell.util.geolocation.xaxis2angle).

To validate georeferencing, compare transformed model points with independently
known survey coordinates, including units and the complete placement chain.
Cancellation between a placement rotation and a map-conversion rotation is
only expected when the model's original map alignment is known; it is not a
general validity requirement.

## Show

```bash
ifc-lite georef show model.ifc          # CRS, map conversion, rotation, site point
ifc-lite georef show model.ifc --json   # the bim.georef shape (EXPRESS attribute names)
```

On IFC2X3, an omitted ePSet offset reads as zero. A missing or blank `ePSet_ProjectedCRS.Name` falls back to `ePSet_MapConversion.TargetCRS`. If both labels are absent and the offsets are zero, the site location applies when available. `bim.georef.get()` uses the same rules after editing the property sets.

When converting IFC4 to IFC2X3, the exporter checks the name of a conversion-based map unit against its length before writing `ePSet_ProjectedCRS.MapUnit`. For example, Clarke's link is 0.201166195164 metres and a link is 0.201168 metres. The exporter refuses a file that names one and declares the length of the other. The project length unit stays unchanged.

## Set

```bash
ifc-lite georef set model.ifc --out geo.ifc --epsg 2056 --map-unit METRE \
  --eastings 2600000 --northings 1200000 --height 400 --rotation 12.5
ifc-lite georef update geo.ifc --out geo2.ifc --height 401
```

Writes fail closed: no CRS, map unit, scale or factor is ever guessed, an existing georeferencing is replaced only with `--replace`, and the written bytes are read back before the file is saved. In IFC2X3, an update can preserve an existing unnamed CRS, and a replacement can preserve it when at least one offset is nonzero. The write API retains its IFC2X3 host behavior: new sets use IfcSite and updates preserve their host. Property-set host migration is outside the doctor. The [CLI guide](cli.md) lists every option.

## Check

```bash
ifc-lite georef check model.ifc
ifc-lite georef check model.ifc --json --fail-on warning
```

The check reports the Level of Georeferencing found (LoGeoRef 10 to 50), every finding with a stable code, a severity and a plain-language message, and for each finding the fixes it suggests. The exit code is 1 when a finding at or above `--fail-on` exists (`error` by default; `warning`, `info` or `none`).

The check runs offline. It uses the bundled EPSG catalogue (area of use, native unit) and the `@ifc-lite/geo` CRS engine. A CRS outside the bundled index, and the datum-shift grids some CRSs need for an exact datum shift, are only fetched with `--allow-network` (epsg.io and cdn.proj.org). Checks that could not run without them are listed under "Not checked", with what would enable them.

## Fix

```bash
ifc-lite georef fix model.ifc --out fixed.ifc
ifc-lite georef fix model.ifc --out fixed.ifc --dry-run          # show the plan only
ifc-lite georef fix model.ifc --out fixed.ifc \
  --value ProjectedCRS.Name=EPSG:2056 --value MapConversion.Eastings=2600000
ifc-lite georef fix model.ifc --out fixed.ifc --apply EASTING_ZONE_PREFIX.2
```

Every suggested fix gets an id (`<CODE>.<n>`) and a status:

| Status | Meaning |
|---|---|
| will apply (`ready`) | It goes through the georeferencing write API and every value is known. `fix` applies it. |
| needs a value (`needs-value`) | Only you know a value it needs. The output names the `--value PATH=VALUE` to pass, with the current value when there is one. |
| review | The checker marks the fix uncertain (it carries a caveat), or a derived site position fails the plausibility rules below. Never applied; the output shows the command to apply it yourself if you decide to. |
| manual | The write API cannot carry it (placements, IfcRigidOperation). Do it in the authoring tool. |
| alternative | Another fix for the same finding. Each finding's first fix is applied unless `--apply <id>` chooses another. |
| conflict | It would set a field another chosen fix sets differently. Run `fix` again after the first pass. |

`fix` prints exactly which fields change from what to what, writes `--out` (never the input file), reads it back, and checks the written file again to show what remains. When nothing can be applied, no file is written.

### Site position

IfcSite `RefLatitude` / `RefLongitude` are written as `IfcCompoundPlaneAngleMeasure` (degrees, minutes, seconds, millionths of a second; every component negative south or west of the origin). `fix` derives them from the map conversion, through the CRS engine, only when existing checker plausibility rules pass: no error-level finding, the checker's area-of-use check ran and passed, not at the false origin or at 0°/0°, and an unambiguous map unit. For exact (`as-defined`) CRSs whose WKT (if any) declares supported axes, this behaviour is unchanged. WKT definitions declaring unsupported axis directions (such as west/south horizontal axes or downward vertical axes) are withheld from site derivation (non-overridable even with `--accept-approximate-datum`) regardless of datum-shift status, including `as-defined` explicit `TOWGS84` and `BOUNDCRS` definitions. For approximate-datum CRSs (`datumShift !== 'as-defined'`), `fix` additionally verifies the derived position against the effective CRS's catalogue area of use (with a `0.5°` border margin; out-of-area positions are non-overridable even with `--accept-approximate-datum`), and automatically derives and writes `IfcSite` coordinates with a clear warning (in CLI text, CLI JSON, and SDK results) when all of the following hold: the plausibility checks above and that catalogue area-of-use check pass, the known error (the larger of measured sample error and stated accuracy) is at most `5 m`, and the approximate CRS has a supported placement operation (no missing downloadable or required datum grid, no unmapped compound CRS such as `EPSG:5707`, and supported WKT axes). Otherwise, for approximate-datum CRSs (known error `> 5 m`, unknown accuracy, missing downloadable or required grid, `grid-unavailable` / unshifted datums such as `EPSG:6190`, `EPSG:7405`, and `EPSG:9920`, or unsupported approximate placement), `fix` withholds derived site coordinates (while still applying other independent ready fixes) unless you pass `--accept-approximate-datum` or `--allow-network` loads the grid. Refused CRSs (`EPSG:2000`, `EPSG:9311`) are never overridden even with `--accept-approximate-datum`. `RefElevation` is derived only when the CRS states its vertical datum. Otherwise you supply the values: `--value IfcSite.RefLatitude=46.948 --value IfcSite.RefLongitude=7.447`.

### MCP and SDK

`georeferencing_check` returns the report and the plan as JSON; it takes `model_id` (which loaded model; optional), `apply`, `values`, `accept_approximate_datum` and `allow_network` (the MCP counterpart of `--allow-network`). It reads the session's unsaved edits as they would be saved. `georeferencing_fix` takes the same inputs, applies the ready fixes in the session (saved by `export_ifc` / `model_save`) and returns the check after them. When no fix is ready it changes nothing and returns the report and plan with `after: null`. In a script:

```typescript
import { readFile, writeFile } from 'node:fs/promises';
import { openModel } from '@ifc-lite/sdk/headless';

const model = await openModel(await readFile('model.ifc'));
try {
  const report = await model.bim.georef.check();
  const plan = model.bim.georef.planFixes(report, { values: { 'ProjectedCRS.MapUnit': 'METRE' } });
  for (const fix of plan.fixes) console.log(fix.id, fix.status, fix.reason);
  const result = model.bim.georef.fix(plan); // only the `ready` fixes
  if (result.applied.length > 0) await writeFile('fixed.ifc', model.bim.export.ifc());
} finally {
  model.close();
}
```

A check of a session with unsaved edits checks the model as it would be saved.

The viewer's Georeference panel runs the same check offline on the model as edited, lists the findings by severity, and offers **Apply fix** for `ready` fixes that write fields the panel edits, IfcSite RefLatitude / RefLongitude / RefElevation included (one undo step). The panel also shows the site location as editable rows. It warns when the map position lies outside the CRS's EPSG area of use, and the EPSG lookup shows each code's area of use. A host that holds its own edits can do the same with `@ifc-lite/sdk/georef-doctor`: `collectGeorefFacts(store)`, lay the edits over the facts, then `checkGeorefFacts(facts)` and `planGeorefFixes(report)`. `planSiteWrite(store, view, input, ownedEdits)` plans a site fix as `setSite()` writes it (positional edits of IfcSite slots 9 to 11); pass `'all'` as `ownedEdits` when the host's undo history holds every edit of the view.

## Finding codes

What each finding means and what to do. Codes are stable; `--json` carries them with their evidence.

| Code | Severity | What to do |
|---|---|---|
| `NO_GEOREFERENCE` | warning | Nothing says where the model is. Fine for a product or a furniture model; otherwise `georef set` the EPSG code and the map position of the project origin. |
| `CRS_WITHOUT_OPERATION` | warning | A CRS is declared but nothing places the model in it. Supply the map position of the project origin (`--value MapConversion.Eastings=…` etc.); when the geometry is already in map coordinates the fix is a zero-offset conversion. |
| `SITE_LOCATION_ONLY` | warning | Only the approximate IfcSite point. Add a map conversion (`georef set`). |
| `SITE_LOCATION_DEFAULT` | warning | The site point is an authoring-tool default (Revit's Boston location) or 0°/0°. Set the real location in the authoring tool, or let `fix` derive it from a plausible map conversion. |
| `SITE_LOCATION_CONTRADICTS_OPERATION` | warning | The site point and the map conversion disagree. The message names the suspect side; the fix only goes the plausible way. |
| `MAP_POSITION_APPLIED_TWICE` | error | The placements (or the geometry) already sit at the map position the conversion adds again, so tools that apply the conversion put the model hundreds of kilometres off. Move the site back to the local origin in the authoring tool, or zero the conversion's offsets (shown as a command; the checker marks it for review, because large coordinates in placements jitter in single-precision viewers). |
| `MAP_COORDINATES_IN_PLACEMENTS` | warning | Map coordinates in the placements and no CRS. Declare the CRS with a zero-offset conversion, or better, move them into a conversion in the authoring tool. |
| `SCALE_UNIT_MISMATCH` | error / warning | Scale does not convert the project unit into the map unit (a power of ten or a foot ratio). `fix` sets it. |
| `SCALE_DOES_NOT_BRIDGE_UNITS` | warning | Scale unset while project and map units differ. `fix` sets it. |
| `SCALE_INVALID` | error | Scale or a factor is zero, negative or not a number. `fix` sets it. |
| `EASTING_ZONE_PREFIX` | error | The UTM zone number is written in front of the Easting. `fix` strips it; `--apply EASTING_ZONE_PREFIX.2` declares the zone-prefixed CRS instead. |
| `EASTING_ZONE_PREFIX_MISSING` | error | A zone-prefixed CRS (EPSG:4647, 5649, 5650) without the prefix. Declare the plain UTM CRS, or add the prefix. |
| `LV03_LV95_MIX` | error | LV95 declared with LV03 numbers (or the reverse). `fix` declares the grid the numbers are in once you restate the CRS fields that belonged to the other grid; shifting the numbers instead is for review (the grids also differ locally by up to 1.6 m). |
| `OUTSIDE_CRS_AREA` | error | The map position is outside where the EPSG code is used. Check the code, the unit and the order of Eastings and Northings; `fix` offers a swap or a rescale when one lands inside. |
| `CRS_NOT_RESOLVABLE` | warning / info | The CRS Name is not an EPSG code. Write it as `EPSG:<code>`. |
| `CRS_CODE_NOT_LISTED` | warning | The CRS Name is an EPSG code missing from the bundled copy of the register: mistyped, withdrawn or very new. Check it, and correct it with `--value ProjectedCRS.Name=EPSG:…`. |
| `OPERATION_WITHOUT_CRS` | error | A map conversion onto a CRS with no name. Supply `ProjectedCRS.Name`. |
| `MAP_UNIT_MISSING` | warning / info | No MapUnit; readers disagree on the unit. `fix` sets it when the CRS unit is known. |
| `VERTICAL_DATUM_MISSING` | info | No height system. Supply `ProjectedCRS.VerticalDatum` (an EPSG vertical CRS code). |
| `ROTATION_INVALID` / `ROTATION_NOT_UNIT_LENGTH` | error / warning | The turn vector is zero, half set or not unit length. `fix` normalises it. |
| `TRUE_NORTH_CONTRADICTS_ROTATION` | warning / info | TrueNorth and the conversion's turn disagree (often a reversed turn). Check which is right in the authoring tool. |
| `ORTHOGONAL_HEIGHT_IMPLAUSIBLE` | warning | A height that is not a real place, usually millimetres. `fix` writes it in the map unit. |
| `SOURCES_DISAGREE` | warning | The IFC4 entities and the ePSets, or two map conversions, say different things. Remove the stale one (`georef set --replace`). |
| `IFC2X3_NO_EPSET` | info | An IFC2X3 model without the property-set convention. Add it with `georef set`. |

The checker's own catalogue, with every threshold and its rationale, is in the [`@ifc-lite/georef-check` README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/georef-check#findings-catalogue).

When another selected fix changes the map conversion, the doctor marks derived site fixes as `review` because they describe the previous conversion. Apply the map conversion fix, then rerun the check and plan to derive updated site values; the doctor does not rerun automatically. An unreadable site placement is unknown, so it cannot supply a derived position. Hand-built doctor plans support nested `ProjectedCRS` / `MapConversion` fields; use `bim.georef.set` or `update` directly for `replace` and `rotationDegrees`.
