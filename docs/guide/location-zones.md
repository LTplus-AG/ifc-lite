# Location Zones

The **Location zones** panel draws construction sections, takt areas or delivery areas as boxes in the 3D view and sorts the model's elements into them. Open it from the **Quantify** group of the panel rail. A deployment can switch it off with the `data.zones` feature (see [Configuring a Deployment](./viewer-deployment-config.md)).

A zone is planning data, not part of the model. It has no link to the spatial structure and often cuts through walls and slabs. [Emitting location zones as IFC entities](../architecture/spatial-zone-emission.md) explains the design.

## Zone sets

Zones live in named **zone sets**, for example "Sections" and "Takt areas". The sets are independent, so one element can be in a zone of each set.

- Type a name and press **Set** to create an empty set, then **Add zone**.
- **Generate from storeys** creates a set with one zone per building storey. Each zone spans the horizontal bounds of the loaded models. Storeys of federated models whose elevations round to the same 0.5 m step become one zone.
- Each set can be shown or hidden in the 3D view, renamed and deleted.

A zone is an oriented box: a centre, a width, height and depth, and a rotation about the vertical axis. Edit the numbers in the zone row, or use the pencil button (**Edit in 3D**) to move, resize and rotate it with handles.

A zone can also be a vertical prism over a convex footprint polygon. Prisms come only from an imported JSON file; the 3D handles do not edit them. [Zone shapes](./mutations.md#zone-shapes) describes the format.

## How elements are assigned

The viewer compares each element's bounding box with the zones of every set:

- An element's **zone** is the zone that contains the centre of its bounding box. An element whose centre is in no zone has none. If zones in a set overlap, the first one in the set's order wins.
- An element **straddles** when its bounding box reaches into more than one zone of the set, or reaches into a zone while its centre lies outside every zone. Reaching in means overlapping by more than 1 mm, so touching a shared boundary does not count.

**Select elements in this zone** selects every element whose zone this is or that reaches into it.

## Splitting straddlers

- **Split volumes** on a set divides the volume of each boundary-crossing element between the zones it reaches. It works only for elements whose mesh is a proven closed solid; the others are skipped with the reason.
- The [Properties](./web-viewer-controls.md) panel shows the split of the selected element with **Split volume by zone**. When the zones of a set overlap, it warns that the shares double-count.
- The export button on a zone row (**Export <zone name> geometry**) writes a GLB file with the zone's elements. Elements that cross the boundary are cut at it. Elements that cannot be cut safely are left out and counted in the message.

### Zone volume results

Each zone-set volume report states its cached processed entity outcomes and the native proved-split and refusal counts. Whole-set runs and incremental per-element cache updates have distinct coverage; cached counts describe the evaluated boundary-crossing entities. Missing geometry, unproved solids and volumes invalidated by federation alignment retain separate reasons. Captured model names and IFC `GlobalId` evidence stay with older rows through later updates and panel remounts; unknown cache history shows **Outcome unknown**, and older native revisions show **Stale**. Evidence samples show their displayed and total counts. The native split, authoring, writeback and export controls remain available in their existing locations.

Declared volume totals use each quantity's explicit native unit before project units, consistently in Properties, zone tables and CSV exports. A present unresolved or dimensionally incompatible unit leaves that physical basis unavailable; it does not inherit project cubic metres or promote a later inherited total. Independently resolved explicit units remain usable when project units are unavailable. Mesh volume stays in SI and is unchanged by declared quantity display units.

Zone declared-volume evidence uses the current native type quantities and project units when a mutation view exists. An unreadable type quantity graph is explicitly unavailable and does not fall back to the source type; occurrence quantities remain first. Each quantity's explicit Unit takes precedence over project units. An unreadable project unit prevents implicit physical totals; an independently resolvable explicit quantity Unit remains usable. Capture reuses cached mesh shares in SI units without recomputing clipping. When source is intact, source-only reads retain the native source convention for undeclared project units. If no native model store is available, or source has been released and no readable mutation view survives, project unit context is explicitly unavailable; cached native mesh shares remain unchanged. Selected whole-element home assignments expose the same declared magnitudes as Zones without requiring a split cache. Source-free empty type facts do not certify occurrence quantity coverage.

Current native type-quantity reads accept the public `StoreEditor` `#id` reference tokens in relationship members, type quantity-set references and quantity members, matching their independently exported STEP references. Invalid reference tokens and reads exceeding existing limits remain unavailable.

Zone writeback requires a readable current project volume unit for physical quantity output. If that target unit is unavailable, readable explicitly unit-bearing totals remain available in cards, tables and CSV, but writeback records a refusal and zone labels without physical quantities. Rewriting also removes that zone set's earlier owned physical quantities, so they cannot survive as stale unitless totals.

## Writing zones into the model

Zones stay in the viewer until you write them to the model:

| Action | Result |
|---|---|
| **Write to model** | Writes a property set `IfcLite_Zones [<set name>]` and a quantity set `IfcLite_ZoneVolumes [<set name>] (<basis>)` onto each element of the set. Pick the volume basis first: `mesh` (default), `net`, `gross` or `unqualified`. |
| Remove zone properties | Removes both sets from every element of the set. |
| **Write zones to IFC** | Adds one `IfcSpatialZone` per zone that references the elements it contains. Running it again replaces the zones from the earlier run. |
| Remove emitted spatial zones | Removes those `IfcSpatialZone` entities. |
| **CSV** / **PARQUET** | Downloads a table with one row per element and zone. |

[Zone assignment write-back](./mutations.md#zone-assignment-write-back) describes the property and quantity sets in detail. The written data is part of the model's changes, so the next IFC export carries it. Two sets with the same name must be renamed before writing. In a collaboration session, a read-only role cannot write.

## Saving and sharing zone sets

The viewer saves zone sets in the browser's local storage, so they survive a reload on the same machine. To move them elsewhere, export them as a JSON file and import that file. The file has the form `{ "version": 1, "exportedAt": "…", "zoneSets": [ … ] }`. Importing replaces every zone set in the panel. A file with another `version`, or that is not valid, is refused.
