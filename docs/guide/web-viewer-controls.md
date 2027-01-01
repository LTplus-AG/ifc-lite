# Web viewer pointer controls

These controls apply to the first-party web viewer, with one model or a federation of models.
For [large local IFC files](parsing.md#opening-large-ifc-files-in-the-web-viewer),
the read-only streaming banner explains which tools are unavailable, including measurement snapping.

In a streamed IFC file, a missing `ObjectPlacement` leaves the object's
position unknown until the viewer loads its geometry. A placement explicitly
set to the origin stays there. Empty tiles cannot frame the camera. If eight
consecutive searches for tiles with unknown positions bring nothing into view,
move the camera to resume the search. The viewer rebuilds saved indexes from
before this change on the next open.

| Gesture | Action |
| --- | --- |
| Left drag | Orbit, except when the active tool claims the drag |
| Shift + left drag | Pan in every tool, including Measure (except to finish a pending distance) |
| Middle drag | Pan in every tool |
| Right drag | Fly mode: look around while the button is held; use WASD and Q/E to move, and the wheel to change fly speed |
| Wheel without right drag | Zoom |

The Select tool uses Ctrl/⌘ + left drag for rectangle selection. In the Measure
tool, Distance takes two clicks: the first sets the start, the second finishes
(press-drag-release also works). While a start is pending, Shift + click
finishes on an axis and Esc cancels; Alt + left drag orbits instead.
In polyline, angle, and radius measurement modes, a left drag orbits and clicks
place points.

In the Model workspace, plain left movement and dragging update the active
command preview without moving the camera. Placement commands commit on
click; polygon placement still closes on double-click. A floor slab's top sits
at the level and the slab extrudes down, so walls and columns drawn at that
level stand on it, and a thickness edit keeps its top there. Room shape editing
grabs a corner on press, previews its movement, and commits on release as one
Undo/Redo operation. A lost capture, focus loss, or command change cancels the
owned room drag. A captured drag can finish outside the canvas. Shift + left,
middle, and right-button navigation keep the controls above.

**Roof** on the Model rail (Shift + Y) draws a roof at the top of the storey's
walls: the plane rises there while the tool runs, the roof sits on it, and the
plane comes back down when the tool ends. The **Plane** chip on the 3D view and
in the plan header shows how far above the storey floor new elements land, and
sets it for any drawing tool: type a height, or pick Top of walls. A height you
type, 0 included, stays until you change it or move to another storey. Floor
puts the plane on the floor and hands the height back: a roof drawn now lands
there, and the next time Roof starts it raises the plane again.

A plain click on a surface above or below the workplane lands on the point you
see, so you can draw on top of a slab. Hold **Alt** (⌥ on a Mac), or turn
snapping off with **S**, to ignore snaps and surfaces: the point lands where
the pointer's ray meets the workplane, through whatever stands in front, and
the HUD marks it **On workplane**. Typed locks and Shift still apply. Commands
that pick an element from the point (doors, windows, openings, trim, split,
align, push/pull) keep reading the surface, so Alt only suspends their snapping.

While you orbit, a small accent marker shows the fixed point the camera is
rotating around. The marker follows that point on screen and fades when you
release the pointer. Panning does not show a pivot marker.

![Orbit pivot marker on building-architecture.ifc](../assets/orbit-pivot-marker.png)

An embed with camera controls disabled does not fly or navigate. Right-button
fly is the viewer's established behavior (#4868); it takes priority over the
ordinary right-button pan mapping used when fly is unavailable.

## Properties quantities

The selected element’s Quantities tab shows occurrence quantities first and inherited type quantities in a separate section, including Length, Area and Volume. Search and copy use the displayed physical value and unit. A readable explicit member unit remains usable when the current project unit context is unavailable; implicit values retain their raw amount without an assumed unit. Unreadable inherited coverage displays its reason.

## Navigation presets

Choose a preset in **Settings → Display → Navigation**. The choice is saved in
this browser and applies to every loaded model.

| Preset | Pointer difference | Wheel or trackpad |
| --- | --- | --- |
| Default | The mapping above | Vertical wheel movement zooms; horizontal movement pans |
| Navisworks-like | Shift + middle drag orbits; middle drag pans | Wheel zooms |
| Trackpad | The default pointer mapping | Two-finger scroll pans in both directions; pinch or Ctrl + wheel zooms |

Right-button fly remains available in every preset when camera controls are
enabled. Shift + left drag pans in every preset and tool.

### Wheel zoom

Wheel zoom follows the pointer and, in 3D, stops short of the surface under
it. In the 3D view, the Drawing panel and plans, a wheel notch zooms about 10%
and eases in over roughly 0.2 s instead of jumping; a trackpad scroll or pinch
follows your fingers directly. A fast spin or trackpad momentum queues at most
about three notches, so one flick cannot fly the camera through the model.
Reversing the wheel, orbiting or panning stops the zoom. Hold Ctrl or Cmd for a
finer step, or Shift to dolly straight ahead. With the system's reduced-motion
setting on, each notch applies at once.

**Settings → Display → Navigation → Wheel zoom speed** sets how far a notch
zooms: Slow (about 5%), Normal (about 10%) or Fast (about 20%). The choice is
saved in this browser and applies to the 3D view, the Drawing panel and plans.
Line and page wheel deltas (some Firefox and device setups) zoom as far as the
pixel deltas other browsers report.

## Walk mode

**Walk** (C) starts a first-person walk from the current view. **Walk from
point** on the Home ribbon (also in the command palette) starts it from a spot
you pick: orbit or pan to it, then click it. You stand there at eye height,
facing the way you looked at it. A click on a wall stands you on the floor in
front of it. A click on empty space cancels the pick.

**Walk** keeps you on the side of the walls you are on. Started outside the
building at or below roof height, it puts you on the ground at that spot, or on
the nearest edge of the terrain. Without terrain in the model you stand level
with the model's lowest point. Started indoors, it puts you on the floor below.
Started from higher up, it takes you into the building where the view points.
Zooming or choosing a preset view while you walk follows the same rule, except
that once you are outdoors, zooming up above the roof does not take you inside
unless the camera ends up over the building.

| Key | Walking | Floating (G, collision off) |
|-----|---------|-----------------------------|
| W A S D, arrows | Move | Move |
| Shift | Run | Up |
| Space | Jump | Up |
| Z or C | Crouch while held | Down |
| G | Collision and gravity off | Collision and gravity on |

Drag to look around.

## Zone volume results

Each zone-set volume report states its cached processed entity outcomes and the native proved-split and refusal counts. Whole-set runs and incremental per-element cache updates have distinct coverage; cached counts describe the evaluated boundary-crossing entities. Missing geometry, unproved solids and volumes invalidated by federation alignment retain separate reasons. Captured model names and IFC `GlobalId` evidence stay with older rows through later updates and panel remounts; unknown cache history shows **Outcome unknown**, and older native revisions show **Stale**. Evidence samples show their displayed and total counts. The native split, authoring, writeback and export controls remain available in their existing locations.

Declared volume totals use each quantity’s explicit native unit before project units, consistently in Properties, zone tables and CSV exports. A present unresolved or dimensionally incompatible unit leaves that physical basis unavailable; it does not inherit project cubic metres or promote a later inherited total. Independently resolved explicit units remain usable when project units are unavailable. Mesh volume stays in SI and is unchanged by declared quantity display units.

Zone writeback requires a readable current project volume unit for physical quantity output. If that target unit is unavailable, readable explicitly unit-bearing totals remain available in cards, tables and CSV, but writeback records a refusal and zone labels without physical quantities. Rewriting also removes that zone set’s earlier owned physical quantities, so they cannot survive as stale unitless totals.

## Alignment sections

Open **Section → Alignment**, select the model and its `IfcAlignment`, then
change **Horizontal distance from start** to move the cut along that axis.
The cut follows the evaluated 3D tangent, including grade and curvature.
Distance is geometric horizontal metres from the physical start; it is neither
authored chainage nor 3D arc length. Approximate supported curves are labelled.
Unresolvable units, invalid placements and unsupported curves report an error
instead of substituting a straight line.

The plane uses the selected model's frame and workspace placement. Moving that
model updates the cut; pending IFC edits rebuild the selected evaluator. Removing
the owner disables its bound cut. Closing the tool releases its worker and detaches the cut into an ordinary
custom plane. Select the alignment again to resume station control.

Dragging the plane handle makes it an ordinary custom cut and detaches it from
the alignment. Choose **Alignment** and select the axis again to resume station
control. Flip, cut visibility, cap style, cardinal cuts, face picks and section
boxes retain their ordinary behavior.

Acceptance was exercised in the production viewer with the original OIP 2017
`844_terrain_and_alignment.ifc` fixture (`IfcAlignment` #39). The distance field
moved its section through 0, 10 and 20 m; flipping the cut remained active at
20 m. An independent circular-arc calculation using the authored radius and
start heading matched the displayed horizontal station coordinates within
0.000001 m. The viewer screenshot records the rotated cut and active controls;
this check uses an original authoring-tool model, not a fabricated screenshot.

## Finding a panel

The right-hand activity rail and **Analyze → Browse panels** in the ribbon use
the same task groups. A panel can be opened from either place. Customize mode
can hide or reorder rail icons; Browse panels still lists every available panel.

| Group | Use it for |
| --- | --- |
| Coordinate | Model hierarchy, properties, Cloud storage, the Layer stack, the Assistant, Linked records, Review, and the Collaboration room |
| Check | Topics, validation, IDS Studio, lenses, clashes, model comparison, and the Load report |
| Quantify | Measurements, lists, charts, zones, costs, schedules, and Life cycle assessment |
| Publish | Drawings, documents, presentations, Render, and appearance |
| Automate | Scripts, flows, and extensions |
| Site | The Site panel, point clouds, environment, placement, and InfluxDB 2 time series |
| Author | The Model inspector, changes, and change sets of the Model workspace |

The Point Clouds panel remains available before a scan loads; it explains what
to load. The Collaboration room panel appears only when collaboration is enabled.

### The Site panel

Open it with **View → Site**, from the **Site** group above, or with **Site** in the
command palette. It has five tabs:

| Tab | Use it for |
| --- | --- |
| Location | The model's coordinate system and map position. See [Georeferencing](georeferencing.md#place-a-model-in-the-viewer). |
| Placement | Moving and rotating the model |
| Layers | Terrain, buildings and a 2D site plan around the model, and the Swiss surface runoff check. See [Site Context](site-context.md#in-the-viewer). |
| Base map | The map or 3D tiles drawn in the 3D World |
| Environment | Sun, sky and shadows |

With several models open, **Model** at the top selects the one the panel works on. In
the ribbon, **Site context** and **Runoff** open the **Layers** tab at that section. A
deployment can switch off tabs. Without the `privacy.third-party` feature, **Layers**
and **Base map** are not available.

### Viewer terms

| Term | Meaning |
| --- | --- |
| Collection | A saved working set of selected model objects. Older guides call it a basket. |
| Session | A shared live workspace with other people. Older guides call it a room. |
| Profile | A saved viewer setup, including layout and analysis settings. Older guides call it a flavor. |
| Edge shading | Point-cloud depth enhancement. Technical settings may call it EDL (Eye-Dome Lighting). |
| Spatial index | A structure that speeds up finding nearby objects. Technical material may call it a BVH. |
| Tolerance | The permitted measurement difference in a spatial check. Technical material may call it epsilon. |
| Boundary-crossing element | An element that intersects more than one location zone. Technical material may call it a straddler. |
| Write zones to model | Create IFC `IfcSpatialZone` entities for the zones; older controls said “emit zones.” |
| Validation | Checking model information against rules, including IDS requirements. |
| Clash | A spatial conflict between model objects, with clearance settings when applicable. |
| Placement | The model's position and orientation, including georeferencing. |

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

## API keys

Open **Settings → API keys** to add, replace or remove a key. A check mark beside a provider means a key is saved. Saving a key does not test it or start a request. The key buttons in Render, Chat and Assistant open the corresponding provider directly.

- **Gemini** is for IFCRender. Its key stays in memory in this tab until you remove it, reload or leave the page. Changing it resets consent for paid generation.
- **Anthropic** and **OpenAI** keys stay in this browser's local storage. You can also manage an Anthropic workspace ID here.

## IFCRender

1. Open **Render** and use **Local** to set up lighting, materials and the camera. Switching tabs keeps the local renderer mounted.
2. In **AI Generate**, choose **Capture view** for the viewport. When tracing is active, choose **Use local Render** for a traced still or **Use viewport** for the model view. Remove external imagery and site layers first. For a selection guide, select visible objects and use the viewport.
3. Check the framing. Move the camera and retake the shot if needed. Describe the scene, adjust lighting or finishes, and optionally add a reference photo. **Review inputs** shows the numbered images and a brief preview. Choose **Show full prompt** to inspect the exact text before sharing.
4. **Gemini API** is selected by default. Use **Add Gemini API key** to open **Settings → API keys → Gemini**. Save a restricted personal key and close Settings to return to your shot. Select a model, resolution and image count, and review the [pricing](https://ai.google.dev/gemini-api/docs/pricing). Confirm permission and costs, then click **Generate**. Each image makes one paid request, in sequence. Cancel or close the panel to stop remaining requests. Google may still bill accepted requests. Check **Results** before retrying.
5. To use the app without an API key, select **Gemini app · manual** to show the sharing, copying and import controls. **Copy brief** copies the entire prompt even when the preview is collapsed. Choose **Share images and brief** if available and select Gemini if your device lists it. Check image order and whether the brief arrived before sending. You can also **Open Gemini**, copy and paste each numbered image in order or attach the downloads, then **Copy brief** and paste it. If clipboard access fails, select the text or use the downloaded brief. To bring the result back, focus **Import generated image** and paste, drag a single PNG or JPEG onto it, or choose a saved file.
6. In **Results**, compare the concept with the source, download a comparison or save the image in this browser. **Refine** includes the previous image and the source. **New variation** starts from the source alone. Reusing or restoring the camera requires the original model session. AI may alter architecture and unselected surfaces, so verify details against the model.

### If Gemini API generation stops

A valid key can still hit a project limit. In [AI Studio](https://aistudio.google.com/rate-limit), select the project that owns the key and check the requested image model, usage, billing and daily limits. App subscriptions and API limits are separate. A 429 alone does not identify the limit. Expand **Model and quota details** to inspect the requested model and recognized quota metrics when available. **Change key** selects the current key for replacement and keeps your shot and brief. You must approve any new request. A wait hint does not guarantee quota will be available. For a daily limit wait for reset. For zero quota check model availability and billing first.

For access errors, verify that the project allows the model and that the key is restricted to the Gemini API. If the outcome is unclear, check **Results** and project usage for a possible charge. Render stops at the first failure, keeps completed images and never retries automatically. Return to **AI Generate** with the panel open to use the same reviewed inputs in the app or approve another request. The count resets to one after submission.

See [privacy](./privacy.md) for what gets shared and stored.

## Storeys

With multiple models loaded, **Building Storeys** groups floors by relative
elevation rounded to the nearest half metre. The height beside a row can
include a geographic offset. Two floors can therefore show the same height
and name yet occupy separate rows.

To see one kind of element on one floor, point at the floor in the hierarchy and
click **Show only…** (the funnel), then **Walls**, **Doors** or another kind.
**Whole storey** shows the floor with everything on it. The chips below the tree
name what is filtered, and each can be removed by itself.

While **Solo** shows one floor, a click on another floor in the hierarchy shows
that one instead.

To isolate floors manually, expand each building in **Models**. Choose
**Solo storey** on the first floor, then **Add to Solo** on another floor.
**Remove from Solo** drops one floor and **Stacked** clears the floor filter.
You can also Ctrl-click (⌘-click on Mac) multiple floors and choose
**Solo selected storeys** on a selected row before entering Solo.

In the Model workspace, the storey chip and the plan's storey picker list the
storeys of the model you are drawing in. Each list ends with **Add storey
above** and **Manage storeys…**. **Add storey above** adds a storey above the
current one, with the next name and the neighbours' floor-to-floor height. The
new storey becomes the one you draw on at once: the workplane, plan and tools
move to it, and the storeys above it hide or ghost as usual.

**Manage storeys…** opens the storey manager in the Model inspector. Storeys
are listed highest first, each with its name, elevation, floor-to-floor height
and element count. The storey you are drawing on is the checked one. Click a
row, or use the arrow keys on the checked one, to switch storeys. Edit a name,
elevation or height in place. Lengths can be typed as `3`, `3,5`, `+3.50 m` or
`3500 mm`; **Enter** applies the value and **Escape** cancels it. If a value
can't be applied, the reason appears under the field and nothing changes.

The two edits behave differently:

- **Elevation** moves that storey only. The storeys above stay where they are.
- **Floor to floor** sets the gap to the storey above, and shifts every storey
  above by the same amount.

Geometry follows storeys. Everything a storey holds moves with it, including
hosted doors, windows and openings. Walls drawn with **To storey above** (the
Wall tool's default, also set from the inspector's **Top** row) follow the
storey above and resize. Walls with **Fixed height** keep their height. A stair
whose top tread lands on a storey is refit, so it still lands there exactly.
While you type, the model shows the result in 3D and the plan, with a summary
such as "Moves 1 storey · moves 24 elements · resizes 8 walls · refits 1 stair".
The summary also lists anything the edit leaves as it is, with a way to select
those elements. The whole edit is one Undo/Redo step.

To delete a storey, use its bin button. An empty storey is deleted straight
away, with Undo. A storey that holds elements first asks whether to move them
to another storey (they keep their identity and position) or to delete them
with it. A model always keeps one storey.

## Space floors and ceilings

Select a created `IfcSpace`, enter the Model workspace, and choose **Edit space
envelope** in the command palette or the Room tool's bar. Use a front view or
an active vertical section along the roof slope. Choose **Flat**, **Sloped**,
or **Pitched** for the ceiling. Click a floor, eave, or ridge handle, move it
to a roof edge or vertex, and click again to apply the snapped elevation.
Eaves move vertically; a pitched ridge can also move between the eaves.
**Alt** suspends snapping. You can also type the storey-local floor, eave, and
ridge elevations in metres and press **Enter**. **Escape** cancels the edit.

Each applied envelope is one Undo/Redo operation. It keeps the space's
`GlobalId`, name, properties, surface styles and spatial aggregation. The exported IFC contains planar clipping solids, so sloped and
pitched ceilings survive saving and reopening. Floor areas stay unchanged;
`Height` is retained only for constant-height spaces, as required by IFC.
Gross and net volumes are updated only when their source floor areas and
volumes identify the edited body; otherwise those quantities are cleared.
Ceiling, wall and finish quantities that require construction boundaries are
also cleared, so an edit does not leave stale measurements.

Editable sources are upward vertical rectangle or simple polyline extrusions
with at most 256 footprint vertices, directly placed on their storey, plus
supported envelopes previously saved by this tool. Mapped bodies, mesh bodies,
profiles with holes, tilted extrusions, extra placement parents, explicit
quantity units, and unreadable geometry refuse before writing. Horizontal,
tilted, and box sections cannot be used for this edit. A source model that was
reprojected into another CRS is also refused.
Spaces carrying `ElevationWithFlooring` allow ceiling edits, but refuse floor
moves until the building elevation frame can be resolved.

## Selection quantity results

Open **Measurements → Qty** to read quantities for the selected elements. The
results header identifies the selected models and population. Authored IFC
quantity rows, proved enclosed volumes and triangulated mesh areas keep their
separate bases and display units; the source inspection remains in the evidence
region.

Coverage reports unavailable model data, unproved or alignment-invalidated
volumes, missing or incomplete mesh areas and withheld derived mass. A usable
mesh area remains visible when the model's quantity tables or volume proof are
unavailable. Empty selection asks for elements; selected elements with no usable
measurements report Partial. Finite zero-valued measurements remain results.

## Autodesk cloud sources

Open **Cloud storage** from the Coordinate group and select **Autodesk Forma / Data Exchange**. The viewer administrator configures either a public APS application ID for static sign-in or a same-origin hosted session service. Hosted mode keeps Autodesk tokens on the server. Static mode keeps tokens in memory and requires sign-in after a reload. A cancelled sign-in cannot complete the pending transaction.

Browse account projects and choose **Forma Data Management files** or **Data Exchanges**. For Forma Site Design, paste a Forma site link in the project entry. IFC, IFCX/IFC5 and GLB files download through the normal loader, pinned to the listed revision. Unsupported resources show an explanation. **Cancel download** stops the active batch; completed models remain loaded.

The hosted service includes a Rust Forma proposal importer and a Windows Autodesk SDK Data Exchange exporter. Enable them with absolute executable paths in the service configuration. The details panel offers file/proposal version selection; whole-exchange IFC export supports the current version only. Generated resources remain disabled when their native importer is not configured. Configuration, deployment limits, current capabilities and the live-account verification checklist are in [Autodesk source setup](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/source-autodesk/README.md) and [the session service guide](https://github.com/LTplus-AG/ifc-lite/blob/main/apps/autodesk-service/README.md).

## Deviation result sources and coverage

The BIM ↔ scan deviation result identifies the scan assets represented by its held distance readback. Its population counts scan points, with finite measured points shown separately from unmeasured and compute-limit-clipped points. The native summary, tolerance band, colour range, histogram and CSV retain their existing behavior. Source evidence lists captured scan GlobalIds and classes; loaded IFC models are not presented as scan sources.

Incomplete point measurements or unavailable scan identity show Partial. A summary without recorded source provenance shows Outcome unknown. Missing readback statistics show Running while they are derived. No finite measured distances produce a partial readback state, rather than claiming no findings or an absent scan population. Captured source identity remains attached through native tolerance recounts and panel remounts.

## Layout migration and saved-artifact links

When an older saved layout is upgraded, **Review your updated layout** lists renamed, added and unavailable panels. **Show changes** keeps that list scrollable so **Keep layout** and **Reset layout** remain reachable. Keep acknowledges the migrated layout; Reset uses the workspace's normal reset. Both retain unavailable extension placements, their anchors and hidden state, and the original stored layout in a local rollback backup. Importing a legacy layout also backs up the current layout before replacing it. If that backup cannot be written, the original stored layout is not overwritten. These controls are available on desktop and mobile.

Older builds can read the common mode, width, order and hidden fields. A separate local placement record preserves panels omitted by an older sidebar writer, including their anchors and hidden state; the older writer’s current order and widths still take precedence. Portable layout captures include unavailable placements. The local backup retains the pre-migration or pre-import value for recovery.

Review controls remain visible on mobile and with a collapsed sidebar. Importing a legacy profile captures the current layout before queuing its review. A separate placement record survives saves by older builds, so re-upgrading restores unavailable panels and their anchors while retaining the older build's width and ordering changes. Portable profile captures include those preserved placements.

Panel links use `?panel=<panel id>`; retired panel IDs resolve to their current panel. Saved artifacts can be opened with `?conversation=<id>`, `?receipt=<id>` or `?bcfDraft=<id>`. These refer to saved Assistant conversations, reviewed model-change receipts and BCF draft batches in this browser's own library. A link does not transfer the artifact to another browser. Missing or unreadable artifacts open their owning panel with an explanation. Conflicting destinations and invalid IDs are refused.

A saved conversation opens read-only, without turning its archived evidence into permission to act. Another archive can replace the displayed archive; an unsaved conversation or active request is preserved. Links created by the viewer omit collaboration room invites and tokens.

### Portable saved scripts

The native Script panel offers **Export saved script** and **Import script file**. Export includes the selected saved script's complete name, code and timestamps in a versioned `.ifc-script.json` file. Save editor changes first to include them. Import appends a new saved copy; it preserves the active editor and any unsaved changes. Open the copy in the script selector and press **Run** separately. Import never executes code or installs an extension.

The reader accepts version 1 portable files and the original single native saved-script JSON record. It refuses unsupported versions, corrupt metadata, code over 100,000 characters and files over 1 MB. Unreadable, partially corrupt or future-version browser libraries are preserved rather than overwritten by import. Export your readable session scripts before repairing damaged storage. If the session library already differs from browser storage, export session scripts and reload before importing; import cannot overwrite another tab with a stale session. A storage refusal keeps the file available for explicit **Retry import into current library**. Changes to saved scripts or browser storage while the file is read revoke that import; retry intentionally appends to the current library without replacing an existing script. Pending reads are cancelled when the panel closes. Existing extension promotion, profile conversion and whole-library backup are separate routes.

### Parametric definitions

Choose **Author → Parametric** or search for **Parametric** to open the definition editor.
The Script panel also edits [ifcx-param](https://github.com/LTplus-AG/ifcx-param)
definitions. Choose **Parametric definition** at the top of the panel, then open a
JSON file, or use **Copy from model** to edit a copy of a definition that a loaded
IFCX model embeds. Errors are underlined in the text, including inside `=`
expressions, and listed below it; select a message to go to its place. Features
the evaluator does not support yet are listed as notes.

A definition opened from a file is checked on its own, so a pin to another
definition is reported as unresolved. Definitions larger than 4 MiB are not
opened. **Save as file** downloads the text. The loaded model is never changed.

### Parameters of an object

Try [changing the length of a handle](parametric-products.md#try-a-change-in-the-viewer).

Select an object of an IFCX file that was made from an
[ifcx-param](https://github.com/LTplus-AG/ifcx-param) definition. The
**Properties** tab then starts with its **Parameters**: the inputs of the definition with
their units and limits, in the groups and the language the definition gives them.

Change a value and the 3D view shows the result. It is a preview: the file, exports,
drawings, zones and clash detection keep the stored geometry. **Restore the values
of the file**, another selection or closing the section ends the preview.

For a locally loaded model, **Apply to draft** becomes available once the
3D view shows the current values. It keeps the edit in a private draft in this
tab. Nothing is published or written to the source file. Reopen the object's
parameters to see the applied values again. Closing the model or reloading
the page clears the draft. Shared room sessions only support preview here.

**Cancel** stops a pending application. **Restore draft values** drops changes
made since the last application. To undo the most recent application, select
the object you last edited and choose **Undo last apply**. Only one model
can have a pending parameter draft at a time.

Clearing an optional value set by the file restores its type value or default.
If neither exists, enter a replacement value or reset the edit. A private
draft cannot remove the value from the underlying file.

- Typed numbers are taken over after a short pause or with <kbd>Enter</kbd>. The up
  and down arrow keys move by the step of the input.
- Inputs with a lock belong to the type of the object. They apply to every object
  of that type and cannot be changed on one of them.
- Where the definition has a table of sizes, choose a row by its article number,
  its name or its sizes. A row that needs other type values names the type it
  belongs to, if the file has one.
- An error stands at the input it is about. The 3D view then keeps the last valid
  geometry, and the panel says that it does not show the entered values.
- An evaluation that takes too long is stopped. That says nothing about the values.

## Presentation layers

Choose **Layers** in the left hierarchy to browse `IfcPresentationLayerAssignment`
and `IfcPresentationLayerWithStyle` from authoring tools such as Archicad. Expand
a layer to see its products, click to select them, or use its eye and isolate
actions. Search also finds products inside collapsed layers. Assignments with
the same name remain separate for each model and assignment.

These controls act on whole products. A product whose representations or items
are assigned to several layers can appear in each; the viewer does not split
its faces by layer or automatically apply authored layer visibility/style flags.
Presentation layers are separate from the IFCX layer stack.

Hiding a presentation layer also hides its curve-only IFC annotations. Annotation
overlays follow isolation and section clipping. Click an annotation curve, filled
region or label in 3D to select its owning `IfcAnnotation`, including in large
models. Thin curves have a four-pixel click tolerance; hidden and clipped portions
do not select. Where an annotation is drawn over a building part, the first click
selects the part and a second click on it selects the annotation. Grid references remain a separate, unpickable overlay.

### Orthophoto backgrounds

Load a georeferenced IFC model and wait for all models to finish loading, then
drop a **GeoTIFF** onto the viewer. Placement requires usable geometry bounds;
if geometry is incomplete or unavailable, the viewer asks you to retry. A PNG
or JPEG also works when selected together with its world file (`.pgw`, `.jgw`,
or `.wld`) and EPSG-bearing `.prj` or `.aux.xml`. The image is placed beneath
the model automatically using its committed `IfcMapConversion` and
`IfcProjectedCRS`. Differing coordinate systems are reprojected per pixel;
missing coordinate systems or unavailable exact datum transformations produce
an error instead of a guessed placement.

The **Appearance → Place as reference** workspace lists the background under
**Registered drawings**. Use its eye, opacity and remove controls to compare
imagery with the model; removal supports Undo. The pencil opens calibrated
placement controls, including **Point A · Z (m)** under **Alignment** for the
background elevation. The background is a flat display plane just below the loaded geometry, not a terrain elevation measurement or
an IFC object. Loaded LandXML terrain retains its existing imagery-draping
behavior instead.

Backgrounds are resampled to at most 2048 pixels on the longest side. The
existing raster reader accepts images up to 64 megapixels and 8-bit TIFF
imagery. A change to the workspace coordinate system hides an old registration
rather than silently moving it; load the image again after realignment.

The Roof HUD offers Hip, Gable, Mono-pitch and Flat; a preset's pitched edges start
at 30°. Numbered edges in the preview match the Edge selector. Set Edge slope to 0
for a gable end, or enter an angle up to 85°. Each edge can have its own slope. Pitch applies one angle to all sloped edges,
keeping gable ends at 0°. Overhang sets the eave extension in metres. Both update
the preview without closing the footprint; finish drawing to commit it as one
undo step.
Changing the preset, switching the outline mode, or finishing a roof clears
individual edge slopes; the next roof keeps the preset. The preview uses the same
planes as the IFC builder.

## Large IFC load warnings

Before local IFC processing, the viewer estimates the memory needed from the source size and, for an uncompressed IFC, a small sample of the file (triangulated-mesh files need more). A browser without WebAssembly SIMD cannot process IFC locally, so the load is refused or, when eligible, goes to the processing server. If that estimate exceeds the budget and the browser reports less than 8 GiB of device memory, the viewer refuses the local load. At a report of 8 GiB, or when no valid memory report is available, it asks whether to **Continue loading**: browsers cap the report, so a workstation can have more memory than the reported value. Continuing can still exhaust memory and crash the tab. The estimate cannot predict every model's geometry complexity.

The choice applies only to that load. A later file asks again, and cancelling or superseding a pending warning does not authorize loading it. Eligible native-server processing remains available; a server failure must pass the same local decision before falling back to WASM. The independent wasm32 source-size limit remains enforced for local processing.

For IFC ZIPs, the estimate includes the declared expanded model size when bounded metadata inspection can certify it. Archives with Unicode-path or ZIP64 metadata can still load locally when the input is at most 1 MiB, with a hard 64 MiB expanded-model limit checked before and during extraction. This compatibility path never uploads an uninspected archive, and its 64 MiB allowance must pass the device-memory decision first. Larger uninspectable archives require extracting the IFC first or using the native CLI/server.
