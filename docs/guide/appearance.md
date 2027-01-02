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

Plan, elevation, mirrored, custom-plane and sheet views draw visible registered
rasters beneath the cut geometry. They project the same four engineering corners
as 3D instead of stretching the image to a screen-aligned bounding box. An
edge-on raster has no visible projected area. Hide, opacity, frame checks and
relinking apply to both views. For how registered rasters appear in SVG, PDF,
Print and DXF exports, see [Choosing a drawing export](drawing-2d.md#choosing-a-drawing-export).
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

For native planner and renderer integration details (`planAppearance`,
`planPageAppearance`, `AppearancePreview`, instance leases, flat-geometry
rebuilds and reserved STEP wire tokens for authored names and image paths), see
the [evaluated-occurrence contract](../architecture/appearance-evaluated-occurrences.md#renderer-preview-and-instance-lease-contract).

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
source is read at full resolution independently of the displayed sample. (For
Gaussian splat captures, see [Download a positioned capture](gaussian-captures.md#download-a-positioned-capture).)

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
