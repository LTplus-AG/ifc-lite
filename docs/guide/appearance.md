# Images and PDF pages on IFC objects

Open **Author → Appearance** to use an image or a PDF page across surfaces in a
loaded IFC4 or IFC4X3 model. The panel is also available from the activity rail
and command palette.

Choose the target model, then choose the whole model, selected objects, an IFC
class, an exact type, or a saved Search filter. Types with the same name remain separate. If some
objects are unsupported, the panel explains the exclusions and offers an
explicit supported-objects selection.

## Saved-filter scopes

Save a named filter in Search, then choose **Saved filter** in Appearance. Use
**Refresh filters** to refresh the catalog. Selecting a filter copies its rules
into the draft; changing the Search preset later does not alter that draft.
**Use updated filter** explicitly adopts a changed definition.

Rules run against the effective IFC, including unsaved property and attribute
edits, and only the chosen model's captured surface owners. Preview and Apply
share that snapshot and exact membership. An intervening IFC edit invalidates
the preview. Saved assignment recipes retain the filter definition and reviewed
GlobalIds; restoring them re-evaluates the definition and reports membership
changes before use.

Queries support at most 32 rules, 10,000 candidate objects and an effective IFC
of 128 MiB. Invalid predicates
are refused as a whole query. Exact hierarchy storey selections contain session
IDs and are unavailable here; save a filter using storey names instead. Named
storey filters retain Search's name-matching semantics, including duplicate names.

## Image appearance

Upload a PNG or JPEG, or reuse a source already in the panel. Use **Existing UV
coordinates** to retain an existing layout, or choose **Planar projection** or
**Box projection** with physical tile sizes in metres. Rotation, offsets and
repeat controls update the preview across the chosen scope.

**Compare original** temporarily restores the committed appearance. **Discard**
removes the draft. **Apply** saves one IFC edit with the normal Undo/Redo history.
During preparation, Discard cancels before publication; closing the panel also
cancels pending work. Broad changes can still pause briefly during final
validation and publication.

## PDF page projection

1. Choose **Apply to IFC** if you want the drawing on the surfaces of the
   chosen objects. Use **Place as reference** for a separate drawing you can
   move later. For this example, stay in **Apply to IFC** and upload a PDF in
   the source picker. Enter its password if prompted.
2. Choose the page and rotation. Drag a crop on the full-page preview, or enter
   its paper margins. Image quality changes raster resolution, not drawing scale.
3. Under **Drawing scale**, click two grid intersections on the cropped page.
   The first click places A and the second places B. For a dimension marked
   6,000 mm, enter `6` in **Distance A–B (m)**. To fix one point, choose
   **Point A** or **Point B** and click its new position. The points must be
   distinct and the distance positive.
   With the page focused, use the arrow keys to move the cursor by 1% of the
   image width or height. Hold `Shift` for 10% steps. Press `Enter` to place
   the active point.
4. Choose a horizontal or vertical projection plane. Under alignment, enter the
   model coordinates of point A and the rotation of the A–B direction. These
   coordinates use the IFC model's Z-up axes.
5. Check that both grid intersections line up with the model and that a
   line crossing two objects continues across their boundary. Choose
   **Compare original**, then **Show preview** to switch back. Select **Apply**
   when the alignment is correct.

If A lines up but B misses, check the distance in metres and the direction
from A to B. If both points are displaced by the same amount, check the
model coordinates of A. If the model changed during setup, refresh the
preview and check the alignment again before applying.

The page has finite bounds. It does not repeat or stretch separately to each
object. The bake combines the page with the existing surface colour or texture
outside its bounds; transparent page pixels reveal the previous appearance.
Existing textures are resampled into the baked output. The compositor retains
at least their sampling density and refuses a bake that cannot fit its image
budget, rather than silently lowering that density. Reduce the selected scope
when a high-resolution surface exceeds the budget.

Landmarks stay in native page coordinates when crop, rotation or quality changes.
Selecting a different page clears its calibration. A PDF source keeps its
original document during the session; replacing its page releases unused raster
images while committed results and Undo/Redo retain the images they need.

## Several scopes and models together

Use **Add this scope** to capture the current model, image or PDF page, object
scope and mapping. Add further assignments with different sources or settings.
The list shows each saved scope; reorder rows to choose which wins on overlapping
objects. **Review objects and exceptions** lets you search by name or IFC GlobalId
and exclude individual members. An exclusion leaves any earlier assignment in
place for that object.

Choose **Preview all assignments**, compare the originals, then **Apply**. The
whole operation is saved together. One Undo from any participating model restores
all targets; Redo reapplies them. If another model has a newer edit, undo that
edit first before undoing the grouped appearance change. Identical model filenames
show a Model 1 / Model 2 cue in target and export selectors.

**Save recipe** retains the logical scopes and mappings. After **Restore recipe**,
choose the loaded models and original sources, review membership changes, and
accept the new scope before previewing. Source choices for several rows in one
model can be staged together. The recipe does not include source images or PDF
files; load those separately. Unchanged scopes can resume without repeated
confirmation while their original models and sources remain loaded.

## Export and sharing

Use the normal IFC export. A model with retained images exports as **IFC + images**
(IFCZIP). This portable archive contains the baked images, not the original PDF
or an editable drawing recipe. Reopening the archive keeps IFC object identity,
selection and appearance.

A finished model can be shared for viewing. Appearance editing is unavailable
inside an active shared room; leave the room to edit and share the finished
result. IFCX export from a shared model preserves textured fragments through the
versioned appearance extension described in the [export guide](exporting.md).

PDF projection changes surface appearance only. To turn a PDF page's vectors
into IFC geometry, register it as a drawing and use **Save into model** with
the **PDF vectors** representation (see below). Text is not recognised. To
derive elements from a scan, see
[Scan to BIM](federation.md#scan-to-bim-detect-and-review-elements).

## Drawing references in 2D and 3D

The Drawing panel's **Underlays → Import PDF/image...** opens this same
workflow with reference intent and the current cardinal section plane suggested.
It does not change IFC surface appearance. Choose the source, calibrate it, then
explicitly place the reference; the Underlays list controls the resulting
registration alongside imported DXF references.

Choose **Place as reference** in the same Appearance panel to place an image or
PDF-page raster independently of IFC surfaces. Calibrate two image points and
enter their measured distance, then choose the projection plane and point A’s
IFC world coordinates. **Place reference** adds the drawing to the workspace and
its Undo/Redo history; an IFC target is not required.

Registered drawings stay visible when the panel closes. Select an unlocked
drawing in the viewport or its library row. The library provides visibility,
lock, opacity, and removal controls. A changed source does not repaint an already
placed drawing. Coordinate-frame mismatches leave the registration unavailable
until it is registered for that frame; renderer origin rebasing preserves its
engineering position.

The existing 2D drawing canvas also shows visible registered rasters beneath
the cut geometry. Plan, elevation, mirrored, custom-plane and sheet views project
the same four engineering corners as 3D; they do not resize the image to its
screen-aligned bounding box. An edge-on reference has no visible projected area.
Hide, opacity, frame checks and relinking the original image apply to both views.
SVG, PDF and Print exports include the committed raster at its registered
four-corner placement and opacity. Raw section PDFs keep vector cut strokes;
sheet PDFs use the existing raster-sheet output. DXF export reports visible
raster references as omitted before continuing.
These workspace underlays do not become vector drawing entities; use
**Save into model** for a portable textured IFC annotation.

**Export drawing registration** saves positions, image digests, and calibration
recipes as JSON. Keep the original raster images alongside it: registration JSON
does not embed images. **Import drawing registration** restores the records
from a file of at most 2 MB;
**Relink original image** verifies the exact image digest for any missing raster.
Independent references are currently local to the workspace, not room content.

### Editing a drawing registration

Choose **Edit** beside an unlocked registered drawing. The same source and scale
controls restore its exact raster and measured landmarks, even when the original
PDF has been removed or moved to another page. The restored image is a reusable
source; it does not reopen or change the PDF document.

Adjust the measured span or placement and choose **Save registration**. This
replaces the drawing in one Undo step, retaining its visibility and opacity.
**Discard** leaves the committed drawing unchanged. Choosing another source while
editing is an explicit image replacement; subsequent source edits never repaint
saved drawings. Concurrent changes to the drawing prevent a stale Save.

Relink a missing original image before editing. Imported registrations without a
calibration recipe, or with a custom plane that the planar controls cannot
represent, retain their existing placement and report why editing is unavailable.

### Saving a registered reference into IFC

Expand **Save into model** on a registered drawing. Choose an editable model,
its spatial container, and the annotation’s **Name**, then choose **Create annotation**.
The new textured `IfcAnnotation` is selected in the viewer.

For a PDF page, set **Representation** to **PDF vectors** instead of **Image**.
**Prepare vector preview** converts supported fills and straight strokes into
coloured IFC geometry. Curves are flattened within **Geometry tolerance (m)**,
measured in model metres after calibration. The page is checked first: text,
images, clipping, transparency, patterns and other unsupported content are
listed, never silently dropped. To proceed anyway, accept the partial
conversion; the omissions are recorded in the annotation's
`IfcLite_PdfVectorConversion` property set. A page with no vector content stays
a raster reference. A user crop clips the vector conversion to the registered area. **Cancel creation**
cancels preparation before publication. Use normal Undo/Redo and IFC + images
export for the created object.

The viewer command `createAnnotationFromReference` preserves the original encoded
image and plans IFC rows and geometry through the native annotation planner.
Storey, building and space targets retain their actual spatial containment through
creation, Undo, Redo and export; a space or building is never treated as a storey.

The registration remains a separate workspace reference. Its raster is captured
by digest; later source edits cannot silently repaint the IFC annotation. Saving
requires IFC4 or IFC4X3, a rectangular calibrated plane, and a stable coordinate
frame. Finish any active model reposition operation first. Realigned federated
models currently require choosing the workspace anchor model until inverse
federation registration is available; the command reports this explicitly.

## Create an IFC object from a scan surface

Open **Author → Appearance → Create from scan**, then open or **Add scan** a
textured source: a GLB, a glTF bundle (`.gltf` + `.bin` + textures), or an IFC
with a supported base-colour texture. Choose its surface in **Source surface**. The preview uses the original image;
drag to orbit and scroll to zoom without moving the main view.

Use **Select region** and drag a rectangle to keep part of the surface. The
rectangle selects whole triangles by their projected centres, through both the
front and back of the surface. It does not cut new edges at the rectangle border.
The preview shows exactly the retained textured region and its triangle count.
**Entire surface** restores the complete source surface.

Choose an editable IFC4 destination model (or **New IFC4 model**), spatial
container, and Name, then click **Create IFC object**. The resulting `IfcBuildingElementProxy` is selected
and participates in Undo/Redo. The original scan remains available. Completed
workspace repositioning is respected; finish an active repositioning operation
before creating the region. Semantic classification remains future work.

Export **IFC + images** to keep the original encoded image with the authored
geometry. Source UV seams and sampler repeat flags are preserved. Each capture
is limited to 200,000 triangles and 200,000 position/UV rows. The source surface
preview is also limited to 200,000 triangles. UVs must lie within `[0,1]`; tinted
or translucent material factors must first be baked into the source image.
Creation is available outside shared rooms; the saved IFC can then be shared.

## Appearance on evaluated occurrences

Select an image or PDF page, choose the IFC scope, and enable **Convert supported
objects to mesh** when the chosen objects use mapped type geometry or supported
swept geometry with openings. The option is
off by default and requires planar or box mapping. The preview lists the objects
whose current shape will become mesh geometry instead of using their type's
parametric geometry. **Compare original** temporarily restores the original;
**Discard** publishes no IFC changes. **Apply** saves the texture and conversion
in one operation, and Undo restores both together.

Conversion preserves each product's identity, placement, properties and semantic
relationships. Shared type geometry and sibling occurrences stay unchanged.
Supported metre-unit opening hosts retain their already-cut shape. Their opening
relationships remain, while the opening Body becomes a Reference representation
and stops rendering or cutting again. Preview, Discard and Undo include these
opening objects, even when their type is hidden. Shared type geometry is preserved
by replacing only the occurrence Body; ambiguous ownership, layered slicing and
unsupported materials remain excluded. Use **Use supported objects** to explicitly narrow a
partially supported scope, then inspect the refreshed preview before applying.
Export **IFC + images** to retain portable appearance on reopening or sharing.
GPU-instanced occurrences use the same workflow: preview replaces only the chosen
occurrence, and Undo restores its original shared instance. Finish any model
placement preview and return to stacked levels before preparing a conversion.
Models requiring CRS reprojection are excluded from this initial conversion path.

Some readers, including IfcOpenShell 0.8.2 with its default subtraction setting,
incorrectly subtract Reference openings again; see the
[independent interoperability evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/evaluated-openings/README.md).

Native `planAppearance` and `planPageAppearance` requests accept
`representationPolicy: "evaluatedOccurrence"`; the omitted policy is `"preserve"`.
Returned `conversions` identify the original item and corner provenance and the
replacement item. Renderer integrations pass validated global original/replacement
IDs in `AppearancePreview.begin(owner, { geometryItemRemaps })`; each pair has
`from` and `to` fields. The renderer freezes these explicit pairs, retains exact
triangle-corner and ownership checks, and records the pairs in `AppearanceChange`
for reversible history. Unlisted item-ID changes remain invalid. Opening conversions
also carry bounded `sourceRemovedMeshes` in canonical native `MeshData` form.
After validating product/item identity and placement, renderer integrations pass
`companionOriginals` to `AppearancePreview.begin`; the only permitted transitions
are those exact untextured originals and an empty mesh list. `sameCompanionParts`
compares that restoration contract. `companionHidden: true` additionally requires
the host to prove current hidden visibility and exact canonical source inventory;
it preserves nonresident originals without uploading or exposing them during
preparation. Retain the source resources through command history and release them
when that history is disposed. See the
[evaluated-occurrence contract](../architecture/appearance-evaluated-occurrences.md).

Renderer integrations preparing an occurrence replacement can call
`scene.retainInstancedOccurrence(globalId, modelIndex)` after geometry is resident.
The returned lease has `valid`, `setSuppressed(boolean)`, and `release()` members.
Suppression removes that occurrence from drawing, picking, and CPU instance
geometry enumeration while retaining its shared template, current placement,
selection, and colour override state. Releasing it restores the current user
hide/isolate state. Model removal or a scene reset invalidates the lease.
Retained leases prevent CPU geometry release until history releases them.

This resource operation does not create IFC geometry or canonical UV provenance.
An appearance integration must separately validate the native evaluated mesh and
its model frame, publish a replacement, and retain the lease for Undo. It must
release the lease if preparation fails or the preview is discarded.

Opted-in native occurrence plans include canonical `sourcePositions`,
`sourceNormals`, `sourceOrigin`, `sourceColor`, and `rtcOffset` alongside
`sourceIndices` in each `conversions` entry. Renderer integrations use that bounded
IFC Z-up snapshot to prepare one occurrence; reconstructing a GPU instance does
not supply equivalent source provenance. See the
[evaluated occurrence contract](../architecture/appearance-evaluated-occurrences.md)
for units, frame restoration, and eligibility limits.

The viewer passes that canonical source in renderer Y-up coordinates through
`scene.placeAppearanceSource(mesh)` and then
`AppearancePreview.begin(owner, { materializedOriginals, geometryItemRemaps })`.
`getParts(owner)` includes retained canonical originals when the GPU instance is
visible. Before committing, each history command calls `retainSource(owner)` and
keeps the returned release function until that command is disposed. Multiple
commands share one original occurrence; disposing an older command cannot restore
it beneath a newer edit. `scene.appearanceSourceMesh(mesh)` recovers model-local
geometry for publication without applying the registered model translation twice.
These methods are optional on custom renderer adapters; the viewer refuses
instance conversion if its frame conversion API is unavailable.

For a flat-geometry rebuild, `scene.clearFlatGeometryForRebuild(visibleGeometry,
loadedModelIndices, sourceGeometry)` validates every retained owner against the
full loaded source geometry before disposing GPU buffers. Pass hidden models in
that source inventory to retain their appearance history across hide/show.
Changed or removed owners lose their old instance lease; ordinary
`clearFlatGeometry()` and full scene reset still invalidate all such leases.

Authored annotation/captured-object `Name` values and appearance image paths
must not consist of a reserved mutation wire token (`$`, `*`, `#123`, or
`.ENUM.`, including surrounding whitespace). Native planners refuse these
values before returning a plan because the current STEP mutation protocol has
no unqualified literal-string marker. Ordinary names, including Unicode and
punctuation, remain unchanged. Preserved page material names use the same rule.

### Texturing only some faces

Each converted object in the preview has a **Select faces** editor. Turn on
**Pick faces**, then drag a rectangle to add whole faces by their centres or
click one face to toggle it; hold Alt to remove. **Pick in model** picks faces
in the main view instead. **All faces** clears the selection. Selected faces
receive the image and the rest of the surface keeps its current style. A
selection is bound to that exact evaluated surface, lasts for the session only,
and is spent by Apply. Face selections need **Convert supported objects to
mesh**; see [face masks](../architecture/appearance-evaluated-occurrences.md#face-masks-in-the-viewer).

### Point-cloud sources

**Align scan** lists every completely streamed point cloud beside textured GLB
surfaces. Its landmarks are picked on a local point preview; its transfer fits
a small plane to the retained points around each sample (support radius,
surface band and neighbour bounds are sampling controls) rather than copying
the nearest point's colour, and the coverage report says which orientation
source decided each plane's facing side. A PLY whose every retained row supplies
a finite, nonzero `nx`/`ny`/`nz` normal uses those oriented normals. A partial
normal declaration, or a declared zero/non-finite row, is refused instead of
silently falling back. Other currently loaded point-cloud formats carry no
normals or scanner stations through this path, so their planes are oriented
toward the IFC face and the object's own geometry decides the side: a scan
point beyond another face of
the same object is refused as behind the surface, a capture inside the object
counts for its nearest face only (the behind limit is capped at half the
object's thickness), and a capture in front of the face is preferred over one
inside it. A capture deeper inside the object than its midplane therefore
belongs to the opposite face. PLY source normals can say otherwise; scanner
station retention remains future work. Supports too thin to fit are reported as
**too sparse**. The
retained sample is a uniform reservoir of the whole scan (up to 2,000,000
points), so a small object in a large scan may have fewer points than a dense
atlas needs — lower the pixel density or widen the support radius.

### Scan transfer capacity

Registered scan transfer keeps the entire selected IFC object as its target.
Preview reports observed and unknown coverage; unreliable observations keep the
object’s previous appearance. Unknown counts name the reason: too far, an
incompatible normal, an ambiguous near-tie, or a same-facing scan surface deeper
than the **Maximum depth behind the IFC surface** limit, or (point clouds) too
sparse to fit a surface. That limit keeps the far
side of a thin wall, or objects beyond it, from painting the near face. Its
default equals the default project tolerance (10 mm); raise it only to the
accepted registration error plus modelling tolerance. Increasing atlas density can improve visible
detail but also increases memory use. If a request exceeds the bounded memory
or work allowance, reduce the chosen density or explicitly narrow the source
extent, then preview again. The viewer never silently removes target triangles.

The complete selected boulder capture is covered by the
[full-target acceptance evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/docs/architecture/evidence/mesh-transfer-full-target/README.md),
including export, fresh import, selection and an independent IFC reader. This
known-derived control does not establish automatic alignment of unrelated scans
and BIM models.

## Download positioned scans

Use **Download positioned file…** on a scan's model row, in the Point Clouds panel, or in the Local placement
panel. Apply or cancel the placement preview before downloading. The original
source is read at full resolution independently of the displayed sample.

The result is binary PLY in project coordinates, Z up, with the active scan
alignment and applied model translation baked in. Reopen it without the old
placement settings. Supported decoded RGB, intensity, classification and valid
normals are included when present. Missing RGB, intensity or classification in
mixed scans is filled with zero. Other source fields, scan organization and
CRS metadata are not retained. PLY conversion does not preserve the original
LAS/LAZ/E57/PCD format. Display clipping, visibility and classification filters do
not remove points from the download.

The browser output limit is 256 MiB. Existing whole-file readers also impose
export input limits: PCD/PTS/XYZ up to 16 MiB, LAZ up to 64 MiB, and PCD up to one
million points / 64 MiB uncompressed records. Larger exports fail explicitly;
no decimation or partial download is substituted. Progress and cancellation are
available. Streaming LAS, PLY and E57 inputs do not have those whole-file input
limits, but their output must still fit the browser limit.
