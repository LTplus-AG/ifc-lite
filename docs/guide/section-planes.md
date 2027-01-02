# Cutting Planes

The viewer's **Section** tool cuts the model with up to eight planes at once. What stays on screen is what *every* cutting plane keeps, so two planes carve a wedge, three a corner, and so on. Every plane is named (A, B, C, or a name you give it), and each can be moved, flipped, shown or hidden on its own.

## Cut through a building and measure inside it

1. With a model open, press `X` in the viewport to open **Section**. For a
   first cut choose **Down (Z)**. It starts 1.2 m above the floor of the
   selected storey, or of the storey with the most doors, so you look into
   rooms. If you already have a plane, use **Add plane** to add another or
   select its chip to edit it.
2. Move **Offset** with `−` or `+`, or click the number and type a value. Use **Flip** if
   the part you want to inspect disappears. With several planes, turn off
   **Cut** in the other planes' **⋯** menus to check one cut at a time.
3. Close the Section bar and switch to **Measure**. The cut stays in place
   while you pick points inside the room.

To compare with the uncut model, use the eye on the scissors chip at the top
left of the viewport after leaving Section. Click it again to restore the cuts.
The curved arrow shows the cuts and reopens Section. The **×** on this chip
clears **all** planes. To hide only a plane's marker while keeping the cut,
use **⋯ → Show plane** in the bar.

## The bar

Open **Section** from the ribbon. The bar has two rows:

- **Row 1 says which planes exist.** One chip per plane (the filled one is active; a filled dot means the plane is cutting, a hollow one that it is only a preview), a **⋯** menu for the selected plane (Rename, Cut, Show plane, Duplicate, Remove, Clear all), **Add plane**, **Views** and Close. **Add plane** offers Down, Front, Side, Face, **Box** and **Alignment…** (for infrastructure models). With no plane yet the bar offers the common ways to start: Down, Front, Side, a picked Face or a Box (Alignment is only in the Add menu).
- **Row 2 edits the active plane** and never needs to say which plane it means.

Remove and Clear all offer **Undo** for a few seconds: it gives back the planes that were removed and keeps whatever you did since. Planes are listed in the order you made them. Add is disabled at eight planes, with the reason in its tooltip.

## Placing a plane

Check the unit beside **Offset** before typing. A percentage means the viewer
has no usable model bounds along that axis yet. Wait for the model to load
before entering a distance.

- **Offset** is the distance of the plane, in the project's own length unit, to the millimetre. A face-picked plane reads from its face (a fresh pick is `0.000`; negative goes into the solid), a level plane reads its elevation, and an alignment plane reads its station in metres. Type a value, drag it, use `−` / `+`, the arrow keys, or the **mouse wheel** over the field: one notch is one step.
- **Alignment…** cuts across an `IfcAlignment` of an infrastructure model. Choose the **Alignment model** and the alignment; the plane then follows the evaluated tangent at the station you set. The station is the geometric horizontal distance in metres from the alignment's physical start, not the authored chainage. Dragging the plane in the scene detaches it from the alignment; choose the alignment again to resume.
- **Cut at a storey** (the `▾` beside the offset of a Down plane) cuts 1.2 m above the chosen storey's floor, as **Floor plan** on the Home tab and the storey floorplan button in the model tree do. When that is above the top of the model but the storey's floor is within it, the plane stays there and the top storey shows below it (when the floor itself lies outside the model's height, the cut is kept within the model); stepping, dragging or typing brings the plane back within the model.
- **Step** (the `10 cm ▾` control) is how far one notch, key or click moves the plane: 1 cm to 1 m, or a value in millimetres. It is remembered between sessions.
- **Direction** (in the plane's `⋯` menu) changes what the selected plane is, keeping its name and place: Down, Front, Side, or **Face…** to pick a face again.
- **Flip** keeps the other side. The arrow on the plane in the scene points to the side that stays.
- **Set view** looks straight onto the plane from the kept side and remembers where you were, so pressing it again takes you back.
- **Show** draws or hides the plane's marker in the scene without changing the cut; a plane that is not cutting still previews.

Planes tell themselves apart by state, never by colour: the active plane's tag is filled, the others are plain, a plane that is not cutting is hollow.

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

## Cut surface

**Fill** paints the cut surface a solid colour; turning it off brings back the hatch you had (diagonal if you never chose one). **Cap** sets the colour and pattern; the look is one preference shared by every plane, and each plane that is cutting draws its own cap, so the cut surface is closed wherever a plane meets the model.

## Zoom

**Zoom** frames the selection, the **cut area** (the model as the planes leave it) or the whole model, with a margin you state: a percentage of the target's largest extent on each side, or a length in metres. With a 10 % margin the target fills exactly 1 / 1.2 of the limiting dimension of the frame in an orthographic view (a perspective view is within a few percent, because nearer corners project larger). The last choice is remembered.

## Views

**Views** keeps the cutting planes (with names and which one is active), the zoom and the exact camera under a name. Applying a view **replaces every plane**, shows the cut and puts the camera back. The Drawing panel's header menu lists the same views.

## Elsewhere

- **2D section** opens the Drawing for the *active* plane. Its cap is drawn from that drawing; the other planes' caps are cut separately from the same visible elements, so hidden elements and isolation behave the same for every plane.
- **PDF export of the view** is cut by every cutting plane, and each plane's heavy cut line stops where another plane removes the model.
- **Basket views** remember every cutting plane; a basket view with no cut turns all of them off.
- **BCF**: a viewpoint exports one clipping plane per cutting plane and applying one replaces the whole set. BCF has no slot for names, so planes come back as A, B, C. A viewpoint with more than eight planes shows the first eight and says so. A **section box** has no plane to export and is left out.
- **SDK**: `bim.viewer.getSections()`, `setSections()`, `addSection()` and `removeSection(id)`. `getSection()` reports the active plane, and `setSection()` / `clearSection()` stay what they were: a cut handed over from outside is *the* cut, so they replace or clear every plane. A backend that clips with one plane keeps working through the same methods. See [BCF Collaboration](bcf.md) and [Rendering](rendering.md#several-cutting-planes) for the data side.

## Limits

- Eight planes (the renderer clips against the primary plane plus seven more). A box cut uses the one box slot, and a switched-off box does not hold it against one that is cutting.
- With Section open, press `,` or `.` to select the previous or next plane. With a plane chip focused, use `Left` or `Right` to switch planes, `F2` to rename or `Delete` to remove it. Both ways of switching wrap at the ends.
- Caps are cut from the model's meshes on the CPU, one plane at a time; with many planes on a very large model the caps of the planes you are not editing arrive a moment after the clip itself.
