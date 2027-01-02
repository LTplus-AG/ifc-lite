# Parametric products in IFCX

Use IFCX to keep a product's definition and editable inputs together with its geometry.
Use IFC4 or IFC4.3 to send a snapshot to an application that reads product types,
ports and property sets. Keep the IFCX source if you plan to change the product later.

## Try a change in the viewer

1. Choose **Try parametric objects** on the welcome screen. It opens the example
   and selects its mixer faucet. You can also [open the interactive example](https://www.ifclite.com/?model=/samples/param-showcase.ifcx)
   or download the [washbasin station example](https://github.com/LTplus-AG/ifc-lite/blob/main/apps/viewer/public/samples/param-showcase.ifcx)
   and open the IFCX file in a viewer built with the matching parameter runtime.
2. Select **mixer** in the tree. In **Properties → Parameters**, change **Mixer height**
   from 185 mm to 230 mm, or from 0.185 m to 0.23 m if the control shows metres.
3. Check that the mixer body rises and the basin stays put. **Restore the values of the file**
   ends the preview. Previewing leaves the source, exports and clash checks unchanged.
4. In a locally opened model, choose **Apply to draft** after the preview updates.
   Reselect the mixer and use **Undo last apply** to reverse the change.
   The draft belongs to this tab. Closing the model or reloading the page discards it.

Shared sessions support preview in this panel. The read-only property set
`IfcxParam_Values` shows stored data. If you see only that set, check that you
selected an occurrence with an embedded definition and that your viewer includes the
[parameter controls](#parameters-of-an-object).

To change the definition itself, choose **Author → Parametric** or search for
**Parametric** in the command palette. Choose **Copy from model**. This edits a copy.
See [definition editing](#parametric-definitions) and
[programmatic drafts](exporting.md#editing-parametric-ifcx-objects-in-a-draft).

### Parameters of an object

Try [changing the length of a handle](#try-a-change-in-the-viewer).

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

## Download reference files

[Download the 0.6.0 reference exports](../assets/ifcx-param-0.6.0-reference.zip)
and extract the archive. Run `shasum -a 256 -c SHA256SUMS` inside the extracted
directory. Open a file in `out/` and compare it with its counterpart for the other
schema or geometry mode. The archive includes six JSON inputs, four IDS files,
the per-file results and instructions for generating the intermediate IFCX models.

The 16 IFC files cover three ten-row catalogues and a control with three basins
and one elbow. Both runs of each export produced identical bytes. Each schema
has 186 IDS specifications, including 88 for ports. Local checks passed with
the following limits.

- Three chargers have no cable location and therefore no supply port.
- V500, V1000 and V2000 retain meshes for the drilled flanges in solids mode.
- The local validator could not check `Pset_ElectricalDeviceCommon` under PSE001
  in the two IFC4 charger files. The documented substitute for GEM113 checked
  44 arcs. See `results.csv` for warnings and the covered rules.

On 30 December 2026 the [buildingSMART Validation Service](https://validate.buildingsmart.org/)
passed all 16 files for STEP syntax, IFC schema and normative IFC rules.
See `hosted.csv` for each file and SHA-256. The industry-practice checks warned
about the absence of a coordinate reference system (GRF003) and entities outside
the declared Reference View (IFC400 or IFC430), including library associations.
The four basin and elbow exports also triggered IFC106 for library references.
These are product examples without a surveyed site. Check the recipient's
view requirements before using the exchange. No commercial product was certified.

## Build a catalogue

Use the [reference definitions and catalogues](https://github.com/LTplus-AG/ifcx-param/tree/1ee575c3e50d5cedf569e8ca566411409a4eedfc/reference)
from ifcx-param 0.6.0. The products are invented. From the directory containing
`reference/`, use an IFC Lite CLI with the 0.6.0 evaluator and matching WASM kernel.

```bash
ifc-lite param batch reference/duct-valve.json \
  --package reference/duct-valve-catalog.json \
  --rows C160 --out valve.ifcx --report valve-report.json
```

Check that the report lists one written row and no refusals. Open `valve.ifcx`
and inspect the port positions. Omit `--rows C160` to bake the whole catalogue.
Use the same command with the matching definition and catalogue for each family.

| Reference files, without suffix | Product class | Modelling class | IFC occurrence |
| --- | --- | --- | --- |
| `charging-device` | EC002883 | MC000481 | IfcElectricFlowStorageDevice |
| `duct-valve` | EC011281 | MC000092 | IfcDamper |
| `expansion-vessel` | EC010958 | MC000037 | IfcTank |

The codes contain information from the ETIM classification model and ETIM MC,
available under the [ODC Attribution License](https://opendatacommons.org/licenses/by/1-0/).
See the [source and licence notes](https://github.com/LTplus-AG/ifcx-param/blob/1ee575c3e50d5cedf569e8ca566411409a4eedfc/reference/README.md).

## Check a manufacturer's valve

1. Obtain the manufacturer's ETIM xChange V2.0 JSON and drawing for the same
   article and revision. Record the source, date, usage terms and redistribution
   permission. Keep the source private if permission covers internal tests only.
2. Check the product class EC011281 v4 and modelling class MC000092 v3.
   Compare both connection dimensions and working lengths to the drawing.
   A nominal diameter alone cannot establish the two insert lengths.
3. Determine which numbered port is the inlet from the manufacturer's flow arrow
   or instructions. In the example profile, port 1 lies on negative X. The
   [importer](cli.md) requires
   an explicit inlet decision. Use `--accept inlet` only if port 1 is confirmed.
   If the direction differs, adapt the mapping before importing. Keep saved
   answers specific to the manufacturer and class.
4. Review refusals and conversion notes before baking. Compare the resulting
   article, dimensions, units, origin and port directions with the source.
   A SINK reverses both Axis and RefDirection relative to its mating frame,
   preserving the height direction. Verify this with an asymmetric connector.
5. Keep the source evidence and validation report together. A passing example
   cannot establish the suitability of a commercial product.

## Export a snapshot

```bash
ifc-lite convert valve.ifcx --ifcx-mode products --schema IFC4 \
  --out valve-stored.ifc --json
ifc-lite convert valve.ifcx --ifcx-mode products --schema IFC4X3 \
  --ifcx-geometry solids --out valve-solids.ifc --json
```

Run each mode with both schemas when comparing recipients. The stored path uses
triangles. The solids path evaluates supported representations. Inspect diagnostics
and the actual representation in the output, since an unsupported shape can retain
a mesh. For a vessel, confirm the same volume and units even when the supported
property name differs between schemas. See [export rules and limits](exporting.md#ifcx-with-parametric-products-to-ifc4-or-ifc43).

## Migrate a stored bake

The evaluator package version is 0.6.1. A definition can still declare the
language `ifcx-param/1.0`. The two versions describe different things.

A bake is the geometry and derived data computed for an occurrence. The
`bakeProfileDigest` in its derived record identifies the effective project profile.
It includes Body and requested representations the definition declares.
Clearance applies when the definition provides envelopes. A layer can change
this profile without changing a single input.

Both stored and evaluated exports check the profile before writing an occurrence.
A pinned 1.0 occurrence needs a well-formed profile digest even when its definition
is unavailable. With the definition present, a matching digest alone is
insufficient. The outputs must also include every unconditional clearance the
profile requires. A conditional clearance can be absent when its condition is
false. Use only strings in the project's `representations` array.

| Symptom | What to do |
| --- | --- |
| An older bake is unverified or lacks a profile digest | Keep the original and regenerate from the pinned definition, package and inputs with the matching evaluator. Never paste a digest into an old record. |
| The stored geometry has a different profile | Check the project layer and rebake under the intended profile. Verify the outputs and clearances again. |
| `profileConflict` | Resolve the conflicting project requests for the same occurrence before refreshing it. |
| A material node is missing | Restore the referenced node or correct the reference. Inspect `missingMaterials` on the parse result. |
| The evaluator and kernel disagree | Align the CLI, runtime and WASM versions and regenerate the batch. |

## Verify an exchange

Export the same IFCX twice per schema and mode. Compare bytes within each pair.
Across schemas, compare GlobalIds and their classes, type membership, port frames,
property values, units and geometry in world coordinates. A port count should
include type ports when the check covers both types and occurrences.

Run the [reference checks](https://github.com/LTplus-AG/ifcx-param/blob/1ee575c3e50d5cedf569e8ca566411409a4eedfc/docs/export-acceptance.md)
and the matching IDS. Confirm that the IDS actually selects the occurrences and
ports before relying on a pass. Record warnings and any rules that did not run.
For hosted validation, submit only approved files to the
[buildingSMART Validation Service](https://validate.buildingsmart.org/) and save
each report with the hash of the submitted file. Record local and hosted results
separately.
