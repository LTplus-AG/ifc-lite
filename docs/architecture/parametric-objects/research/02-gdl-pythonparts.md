# 02: Archicad GDL, PARAM-O, and Allplan PythonParts

Key names and rules proposed in this report are superseded by the [spec sketch](../spec-sketch.md).

Research input for an open standard for parametric objects on IFCX in ifc-lite.

**Naming note.** "Archicad PythonParts" does not exist. PythonParts belong to **Allplan** (Nemetschek group). Archicad (Graphisoft, also Nemetschek group) uses **GDL**, with **PARAM-O** as its visual front end. Archicad does have a Python API for automation, but it does not define library objects. Both systems are covered here because they are the two script-first parametric object systems in the same corporate family, and they made opposite choices on almost every axis that matters to a standard.

Confidence markers: claims with an inline URL were read on that page during this research. Claims marked *(unverified)* come from general knowledge and were not confirmed against a source during this research.

---

## 1. GDL: what it is

### 1.1 Origin and language shape

Graphisoft's own GDL site dates the language to **1983**, when the first commands (ARME, ARMC) were written for Archicad, and calls it "a functional programming language based on BASIC" ([About GDL](https://gdl.graphisoft.com/gdl-basics/about-gdl/)). In practice it is imperative BASIC: `IF/THEN/ENDIF`, `FOR/NEXT`, `GOSUB/RETURN` with string labels, global variables, no user-defined functions with local scope *(unverified detail on scoping; the GOSUB label style is visible in the migration example below)*.

The geometric model rests on three ideas ([About GDL](https://gdl.graphisoft.com/gdl-basics/about-gdl/)):

1. A local coordinate system moved through a **transformation stack** (`ADD`, `ROT`, `MUL`, `DEL`). Transformations stay in effect until popped.
2. 2D or 3D **primitives** placed in that local system.
3. **Representation attributes** (pen, material, fill) set as current state before emitting a primitive.

This is a turtle-graphics / immediate-mode model. The script does not build a scene graph; it emits geometry as a side effect of running.

Script types were added over decades: 2D script in 1992, User Interface and Parameter scripts in 1996, Property script in 1997 ([About GDL](https://gdl.graphisoft.com/gdl-basics/about-gdl/)). Forward and Backward Migration scripts came later (Archicad 17/18 era *(unverified date)*).

### 1.2 Script sections of a library part

A library part (`.gsm`) holds a parameter table plus these scripts ([Reference Guide, Scripting overview](https://gdl.graphisoft.com/?p=826); [non-geometric scripts index](https://gdl.graphisoft.com/reference-guide/gdl-definition/)):

| Script | Role |
|---|---|
| Master | Runs before every other script. Shared calculations. |
| 2D | Plan symbol. If empty, a stored binary 2D drawing is used instead. |
| 3D | Model geometry. |
| Parameter | Constrains values (`VALUES`, `LOCK`, `HIDEPARAMETER`), writes derived values back (`PARAMETERS`). |
| Interface (UI) | Custom settings-dialog pages (`UI_PAGE`, `UI_INFIELD`, ...). |
| Properties | Listing/quantity data, historically for schedules. |
| Forward / Backward Migration | Convert instances between library-part versions. |

The empty-2D fallback is a known trap: once anything goes into the 2D script, the stored symbol only appears if the script explicitly calls `FRAGMENT2` ([Archicad-Talk thread](https://community.graphisoft.com/t5/Libraries-objects/2D-Symbol-Insertion-Point-using-GDL-scripting/m-p/254771/highlight/true)).

### 1.3 Parameters and the parameter script

Parameter types include Length, Angle, Real, Integer, Boolean, String, Material, Pen, Fill, Line type, Profile, and Title/separator rows; each can be a 1D or 2D array *(unverified as a complete list; Length/Angle typing is confirmed indirectly by the hotspot docs, which edit "length- and angle-type" parameters)*. Every object also gets fixed parameters `A`, `B`, `ZZYZX` (width, depth, height), referenced in the docs' `hideparameter all "A", "B", "ZZYZX"` example ([Parameter logic](https://gdl.graphisoft.com/gdl-basics/parameter-logic/)).

The parameter script is GDL's constraint system, and it is imperative ([Parameter logic](https://gdl.graphisoft.com/gdl-basics/parameter-logic/)):

- `VALUES "p" v1, v2, ...` restricts a parameter to a list. `VALUES{2}` pairs integers with display labels. `RANGE [a, b) STEP s` gives intervals with open/closed bounds. `CUSTOM` allows free entry beside the list.
- `LOCK "p"` greys out a control; `HIDEPARAMETER "p"` removes it from the list.
- `PARAMETERS p = expr` writes a value back to the stored instance. Assigning the script variable alone does not persist; authors must write `parameters p = p`.
- `GLOB_MODPAR_NAME` holds the name of the parameter the user just edited, so the script can decide the direction of a dependency (the stair example: edit tread count and height is recomputed, edit height and tread count is recomputed).
- The script runs on opening settings, every parameter change, hotspot edit, stretch, placement, and when migration libraries load. It can re-trigger itself; "If an accidental loop is implemented, ARCHICAD stops the process automatically." There is a compatibility option "Run the parameter script only once."

That last point is the core weakness. GDL has no declared dependency graph. Bidirectional relations are hand-written branches on "which field changed last", and termination is enforced by the host killing loops, not by the language.

### 1.4 Hotspots and graphical editing

`HOTSPOT2` (plan) and `HOTSPOT` (3D) bind on-canvas handles to parameters ([Graphical Editing Using Hotspots](https://gdl.graphisoft.com/?p=862)). Arguments: coordinates, a unique ID, `paramReference`, optional `displayParam` and `customDescription`, and `flags`.

- Length editing needs **three** hotspots: base (type 1), moving (2), reference (3, hidden). The parameter value equals the distance from base to moving hotspot along the reference-to-base line.
- Angle editing needs **four**: base (4), moving (5), center (6), reference (7).
- Bit flags: 128 hide, 256 make base editable (drags the whole object), 512 reverse angle in 2D, 1024 treat value as paper-space length scaled by view scale.
- Two or three length sets on one picked point give planar or free 3D dragging.

Strengths: the handle semantics are declarative (a handle *is* a parameter projected onto a line), so the host can do snapping, numeric entry, and tracker display uniformly. Weaknesses: the script must emit the same hotspot IDs consistently across runs, the three-point setup is verbose and error-prone (practitioners complain about "the pain of putting in one point for the start then another for the end", [PARAM-O thread](https://community.graphisoft.com/t5/Parametric-design/PARAM-O/td-p/255522)), and arrays are awkward because "GDL can't decrease the size of arrays" (summary of a community answer surfaced in search; not read directly). Hotspot-heavy objects can make graphical feedback slow ([GDL forum](https://gdl.graphisoft.com/forums/topic/graphical-hotspots-make-object-actualization-slow/)).

### 1.5 3D primitives

The reference groups 3D commands by difficulty ([Scripting overview](https://gdl.graphisoft.com/?p=826)):

- Entry: `BLOCK`, `CYLIND`, `SPHERE`, `PRISM`
- Intermediate: `ELLIPS`, `CONE`, `POLY_`, `PLANE_`, `PRISM_`, `CPRISM_`, `SLAB_`, `CSLAB_`, `TEXT`
- Advanced: `BPRISM_`, `FPRISM_`, `SPRISM_`, `EXTRUDE`, `PYRAMID`, `REVOLVE`, `RULED`, `SWEEP`, `TUBE`, `TUBEA`, `COONS`, `MESH`, `MASS`, plus wall/roof-specific `BWALL_`, `CWALL_`, `XWALL_`, `CROOF_`
- Cutting: `CUTPLANE`, `CUTPOLY`, `CUTPOLYA`, `CUTSHAPE`, `CUTEND`

Two things stand out. First, the trailing-underscore variants (`PRISM_` vs `PRISM`) encode per-edge status flags in the coordinate list (visible edge, smooth, arc segment), so geometry and display hints are interleaved in positional number lists *(mechanism from general knowledge, unverified here)*. Second, cutting is **stateful**: `CUTPLANE` opens a cut that applies to every body emitted until `CUTEND`. Real CSG exists separately via `GROUP`/`ADDGROUP`/`SUBGROUP`/`ISECTGROUP` *(unverified, not on the overview page)*. Mixing stateful cuts with transformation-stack state is a classic source of bugs.

### 1.6 2D generation

Plan symbols come from one of three routes: a stored binary drawing, a scripted 2D (`LINE2`, `POLY2_`, `HOTSPOT2`, `FRAGMENT2`, ...), or `PROJECT2`, which projects the 3D script into plan *(PROJECT2 behaviour from general knowledge and a forum mention that it slows plans; not on the overview page)*. Hand-written 2D is fast and draws to architectural conventions (swing arcs, cut lines), but it drifts from 3D whenever an author updates one script and not the other. A typical forum case: the window opening changes width but "the 2D symbol remains static" ([Archicad-Talk](https://community.graphisoft.com/t5/Libraries-objects/Invalid-2D-symbol/td-p/280988)). Wikipedia's claim that 2D and 3D "stay linked, so every view stays consistent" is the ideal, not a guarantee ([Wikipedia](https://en.wikipedia.org/wiki/Geometric_Description_Language), article flagged as lacking citations).

### 1.7 Macros, identity, and libraries

Any library part can be called as a macro with parameters, like a built-in shape ([Scripting overview](https://gdl.graphisoft.com/?p=826)). Macro resolution is the weak point: a missing macro is the most common cause of a broken symbol ("most likely you are missing a macro but it could be anything", [Archicad-Talk](https://community.graphisoft.com/t5/Libraries-objects/Invalid-2D-symbol/m-p/280996)), and packing a library does not pull in nested macros of called parts.

Identity is a two-part GUID: **Main ID** (the object's function) plus **Revision ID** (this save). "Save As" mints a new Main ID; "Save" changes only the Revision ID. Archicad matches the exact GUID first, then the Main ID, then a substitute named in a migration table; it falls back to the name only for parts with no ID or saved before Archicad 12. A new Main ID must be unique in the library, since a part that reuses one replaces the placed elements of the old part. On save, macro calls are resolved by a name-based search in the loaded library ([Library part format](https://gdl.graphisoft.com/?p=1232)).

Containers: `.gsm` is one binary part; `.lcf` is a library container (archive) *(format detail unverified)*. Libraries can also be embedded in the project file. For text-based work, Graphisoft ships **LP_XMLConverter**, which decompiles `.gsm` to XML or HSF (a folder of plain-text scripts) and back. Teams use it to put GDL under git, but report that output changes between Archicad versions so git sees diffs on identical objects, that round-trips are not byte-identical, and that the converter always compiles for the current Archicad version, with `-compatibility` only working in the decompile direction ([do you version control gsm with github](https://community.graphisoft.com/t5/GDL/do-you-version-control-gsm-files-with-github/td-p/360255); [LP_XMLConverter compatibility argument](https://community.graphisoft.com/t5/GDL/LP-XMLConverter-compatibility-argument/m-p/660742/highlight/true)). GDL is forward-compatible only: parts run in later Archicad versions, not necessarily earlier ones ([Wikipedia](https://en.wikipedia.org/wiki/Geometric_Description_Language)).

### 1.8 Model View Options and context

Objects read view-dependent settings (Model View Options, MVO) through `LIBRARYGLOBAL`, and library authors can ship their own MVO objects whose UI shows up as a panel in the MVO dialog and whose values differ per saved view ([Model View Options in general](https://gdl.graphisoft.com/tips-and-tricks/model-view-options-in-general/); [custom MVO](https://gdl.graphisoft.com/?p=4572)). Scripts also call `REQUEST(...)` and read `GLOB_*` globals for story, scale, view type, and more *(REQUEST catalogue not read during this research)*.

This is powerful (one object draws a reflected ceiling plan symbol or an electrical symbol depending on the view) and it is also why GDL output is **not a pure function of the stored parameters**. The same instance draws differently by view, scale, story, and project settings.

### 1.9 File I/O and sandboxing

GDL scripts can `OPEN`, `INPUT`, and `OUTPUT` external files through host add-ons (Text I/O, Data I/O, File Manager I/O). `OPEN` returns -2 if the add-on is missing. Library data files can be read from any script, but writing is only allowed from the parameter, UI and property scripts ([File operations](https://gdl.graphisoft.com/?p=885); [Data I/O Add-On](https://gdl.graphisoft.com/reference-guide/gdl-data-io-add-on/)). The Data I/O add-on maps a file identifier to a real path through an Open/Save dialog, remembered afterwards.

So GDL is sandboxed by **capability**: the language has no syscalls, and all side effects go through named host add-ons that the host can withhold. That is a sound design. I found no Graphisoft document describing a security model or signing for library parts.

### 1.10 IFC export

GDL objects map to IFC through the object's **subtype** (the template it derives from, e.g. Column, Bed, Seating). Subtypes set the Element Classification, which sets the IFC entity; furniture subtypes become `IfcFurnishingElement`. A missing or wrong subtype can export an object as the wrong entity, and the mapping can be overridden by Classification ([AC19 IFC Element Types](https://help.graphisoft.com/AC/19/INT/AC19Help/07_Interoperability/07_Interoperability-76.htm); [AC20 IFC Element Types](https://help.graphisoft.com/AC/20/INT/AC20Help/07_Interoperability/07_Interoperability-82.htm); [Built-in IFC Type Mapping, AC28](https://help.graphisoft.com/AC/28/INT/_AC28_Help/121_IFC/121_IFC-51.htm)). Mapping tables reference `<ifc_subtype parameter>` and `<ifc_predefinedtype parameter>` placeholders, implying objects can carry those as parameters (mechanism not confirmed).

What goes to IFC is the **evaluated result** (tessellated or BRep body, properties). The script, parameter table and constraints do not travel. An IFC consumer gets a dead shape *(general knowledge; consistent with how all Archicad IFC export works)*.

### 1.11 Was GDL ever an open standard?

Partly, and briefly.

- **May 1999**: at A/E/C Systems '99, CEO Gábor Bojár announced Graphisoft would make GDL "available to everyone", arguing CAD vendors should open their object formats. The release promised a web plug-in, a GDL browser/converter, and an adapter for AutoCAD's ObjectARX ([press release](https://graphisoft.com/press-releases/3d)).
- **Oct 1999**: Archicad 6.5 release says AutoCAD users would get GDL objects via a "GDL Object Importer for ARX" in Q1 2000 ([AC 6.5 release](https://www.graphisoft.com/press-releases/ac65)).
- **May 2000**: four "GDL Object Tools" shipped, including a free Object Web Plug-in ([GDL Object Tool Kit](https://www.graphisoft.com/press-releases/gdlotk)).
- A spin-off, **GDL Technology Ltd.**, existed and "was folded back into Graphisoft" (forum recollection, year unknown; thread returned 403 on fetch, quoted from search snippet only, so treat as unverified).
- No evidence of a "GDL Alliance" or any standards-body process (ISO, buildingSMART) was found. I treat a "GDL Alliance" as unverified/nonexistent.
- Today GDL is free to author with free tools (LP_XMLConverter) and the Web Plug-in is discontinued ([Wikipedia](https://en.wikipedia.org/wiki/Geometric_Description_Language)). Graphisoft's own site describes its style guide as recommendations for non-Graphisoft developers ([Basic Technical Standards](https://gdl.graphisoft.com/gdl-style-guide)). The only open-source tooling found is the `openGDL/gdlc` Rust compiler, one repo, last updated December 2020, no activity ([github.com/opengdl](https://www.github.com/opengdl)). Editor syntax support exists (e.g. [GDL-sublime](https://github.com/runxel/GDL-sublime)).

Conclusion: GDL is "open-ish" in the sense that the spec is published and authoring is free, but there is **one interpreter**, it is closed, and it is the spec. Twenty-five years after "open to all", no second runtime exists. That is the clearest lesson in this report: publishing a language reference does not make a standard. A conformance suite and at least two independent implementations do.

### 1.12 Distribution: BIMcomponents.com

BIMcomponents.com is Graphisoft's public GDL portal: free browsing and download, account needed to upload, no Archicad licence needed, single objects shared from inside Archicad, `.lcf` libraries uploaded via the web. Objects marked with a Commercial copyright cannot be shared there ([AC29 help, BIM Components](https://help.graphisoft.com/AC/29/INT/_AC29_Help/040_ElementsVB/040_ElementsVB-281.htm); [AC17 help](https://help.graphisoft.com/AC/17/INT/AC17Help/03_Virtual_Building/03_Virtual_Building-337.htm)). Graphisoft describes it as hosting thousands of generic and manufacturer objects with popularity analytics ([Help Center](https://helpcenter.graphisoft.com/?p=55128)). No signing, review or sandbox guarantees were found in the docs.

---

## 2. GDL migration scripts (the most relevant part)

GDL is one of the few AEC systems with a **first-class, per-object, bidirectional migration mechanism**.

**Forward migration** runs on an instance of an old part and can replace it with a new part. The script reads `FROM_GUID` (the old part's Main ID), reads old values with `STORED_PAR_VALUE("old", out)` (for parameters that still exist) or `DELETED_PAR_VALUE("old", out)` (for parameters removed in the new version), writes new values with `PARAMETERS`, and finishes with `SETMIGRATIONGUID guid`. If the final GUID equals the current part's ID, the instance is substituted with the new element and updated parameters ([Forward Migration Script](https://gdl.graphisoft.com/reference-guide/the-forward-migration-script/)). The documented pattern is a chain of steps:

```
actualGUID = FROM_GUID
_startID = "AAAA-..."
_endID   = "BBBB-..."
gosub "migrationstepname_FWM"
setmigrationguid actualGUID
end

"migrationstepname_FWM":
    if actualGuid = _startID then
        newParameter = oldParameter
        parameters newParameter = newParameter
        actualGuid = _endID
    endif
return
```

Each step advances the GUID by one version, so a v1 instance walks v1 to v2 to v3. That chaining is my reading of the example, not a stated rule. During script checking `STORED_PAR_VALUE` always returns 0 "because the old Parameters section is not known", so migrations cannot be unit-tested inside the editor.

**Backward migration** converts new instances back to an older part, for saving a project down to a previous Archicad version, using the same `SETMIGRATIONGUID` command ([Backward Migration Script](https://gdl.graphisoft.com/reference-guide/the-backward-migration-script)). Archicad also offers **automigration**, a pure GUID swap with no script, recommended when parameters did not change ([forum](https://community.graphisoft.com/t5/Libraries-objects/Forward-Migration-Help-Please/td-p/222957)).

Graphisoft's guidance: if you rename or change the meaning of parameters, mint a new Main ID and write migration scripts, rather than silently changing a part under the same ID ([Library part format](https://gdl.graphisoft.com/?p=1232)).

Lessons:

- Keying versions by an opaque GUID pair works for the host but is unreadable to humans and diff tools. A standard should use a stable type ID plus a semantic version.
- Splitting "parameter still exists" from "parameter was deleted" reads is good: it makes the schema diff explicit.
- Migrations are imperative scripts that run inside the same untestable environment as the geometry. A standard can do better with declarative migrations (rename, default, map values, unit conversion) and an escape hatch for computed ones, all testable offline against fixture instances.
- Backward migration exists because projects get saved down to older software. In an open format with long-lived files, the equivalent need is "a reader that only knows v2 opens a v3 instance". Lossless down-conversion is usually impossible, so the standard should require a frozen evaluated result next to the parameters (see Keep).

---

## 3. PARAM-O

PARAM-O is Graphisoft's node-based editor for library parts. It shipped as a technology preview for Archicad 24 in July 2020, became built in with Archicad 24 Update 3 in March 2021, and since Archicad 25 Update 3 is limited to SSA/Forward customers ([Graphisoft press release, March 2021](https://www.mynewsdesk.com/graphisoft/pressreleases/architects-and-engineers-can-now-create-building-component-libraries-parametrically-with-new-built-in-parametric-object-design-tool-for-archicad-dot-dot-dot-3083614); [Archicad 25 new features](https://help.graphisoft.com/AC/25/INT/_AC25_Help/005_NewFeatures/005_NewFeatures-6.htm); [PARAM-O Reference Guide, AC28](https://help.graphisoft.com/AC/28/INT/_AC28_Help/065_PARAM-O/065_PARAM-O-1.htm); [download page](https://www.graphisoft.com/downloads/param-o)).

- It saves "a regular Archicad object in the embedded library", and "The PARAM-O scripts are stored as a section of the library part." Objects "work in every Archicad - even if PARAM-O is not installed" ([Reference Guide](https://help.graphisoft.com/AC/28/INT/_AC28_Help/065_PARAM-O/065_PARAM-O-1.htm)). So the node graph is stored alongside generated GDL; the GDL is what runs.
- Users can toggle a live view of the generated GDL ([community thread](https://community.graphisoft.com/t5/Parametric-design/PARAM-O/td-p/255522)).

Practitioner verdict, from Graphisoft's own forum: "quite limited in term of modelling capabilities" but a decent way to start learning GDL; node documentation "completely unusable"; no feet-and-inches support; requests to capture slab boundaries or wall contours; and some attributes do not transfer, so authors still hand-edit GDL ([PARAM-O thread](https://community.graphisoft.com/t5/Parametric-design/PARAM-O/td-p/255522); [roadmap survey](https://community.graphisoft.com/t5/Parametric-design/PARAM-O-development-roadmap-with-Survey/td-p/223909/page/4)). Another user says it "has not been updated in a long time" ([thread](https://community.graphisoft.com/t5/Parametric-design/Embed-objects-in-Param-O-without-external-links/m-p/646568)).

Lesson: a visual editor that compiles to an imperative language is one-way. Once someone hand-edits the GDL, the graph and the script disagree, and there is no way back. If a standard wants both visual and textual authoring, the stored form must be the graph (declarative), and text should be another view of that graph, not a compilation target.

---

## 4. Allplan PythonParts

### 4.1 Structure

A PythonPart is a pair of files ([Key components](https://pythonparts.allplan.com/2025/manual/key_components)):

- **`.pyp`**: XML with an `<Element>` root. Required: `<Script><Name>` (path to the `.py` relative to the PythonPartsScripts directory), `<Title>`, `<Version>`. It usually also holds the **palette**: the parameter definitions shown in Allplan's property palette. Optional thumbnail PNG and localisation string resources sit next to it.
- **`.py`**: the logic, run in Allplan's embedded CPython.

Parameter tags in the palette XML: `<Name>`, `<Text>`, `<Value>`, `<ValueType>` (which also picks the control), `<ValueList>`, optional `<Enable>`, `<Visible>` ("Value or condition"), `<MinValue>`, `<MaxValue>`, `<Persistent>`, `<AttributeId>` ([Parameter tags](https://pythonparts.allplan.com/2025/manual/key_components/palette/parameter_tags/)). Visible/Enable conditions are expressions over other parameters *(the docs say "condition"; that they are Python expressions referencing other parameters is from general knowledge, unverified)*. Control families include edit, combo box, selection, button, dialogs, resource pickers, attributes, geometry, properties objects, precast, reinforcement resources, Python lists and tuples. An older approach split the palette into a separate `.pal` file, which still required both files and confused users ([Allplan forum](https://connect.allplan.com/at/forum/themen/topic/topics/pythonparts/python-part-interactor-pal-and-pyp-workflow.html)).

This is the main structural contrast with GDL: **the parameter schema and its UI metadata are a declarative document, separate from the generator.**

### 4.2 Three execution contracts

- **Standard PythonPart**: the framework owns the workflow (palette, preview, handles, placement). The script implements `check_allplan_version` and `create_element`, which receives a `BuildingElement` with palette values and returns a `CreateElementResult`. Optional hooks include `move_handle`, `create_preview`, `modify_control_properties`, `on_control_event`, `create_docking_points`, and `migrate_parameter` ([Standard PythonPart](https://pythonparts.allplan.com/2025/manual/key_components/script/standard_pythonpart/)).
- **Interactor**: `<Interactor>True</Interactor>` in the `.pyp`; the script implements `create_interactor` and owns the whole input loop (mouse, snapping, multi-step input) ([Interactor PythonPart](https://pythonparts.allplan.com/2026/manual/key_components/script/interactor_pythonpart/)).
- **Script object**: a newer middle ground (`BaseScriptObject`) with defined input steps and script flow ([Script object](https://pythonparts.allplan.com/2026/manual/key_components/script/script_object/); body not read in detail).

Lesson: the narrow, host-driven contract (Standard: params in, elements out) is the one that ports. Interactors are full plugins.

### 4.3 Handles

A handle is a `HandleProperties(id, handle_point, reference_point, parameter_data, move_direction)`. Moving it updates the bound parameter; `move_handle(build_ele, handle_prop, input_pnt, doc)` is called after the drag so the script can react; a `CLICK` direction makes a button-like handle ([Handles in standard PythonPart](https://pythonparts.allplan.com/2024/manual/features/handles/handles_in_standard_pythonpart); [HandleProperties](https://pythonparts.allplan.com/2025/api_reference/GeneralScripts/HandleProperties)). Same idea as GDL hotspots (handle = parameter on a line from a reference point), with one object instead of three hotspot calls.

### 4.4 What a placed PythonPart stores, and the modification model

([PythonPart feature page](https://pythonparts.allplan.com/2025/manual/features/pythonpart/))

- Data model mirrors Allplan's SmartParts/macros: a **placement** (matrix, attributes) referencing a **definition** (name + hash) with one or more **views** holding the generated 2D and 3D elements. Geometry is stored in the model, not regenerated on open.
- The definition hash is computed from the parameters, so identical parameter sets share one definition.
- Parameters with an `<AttributeId>` are copied onto the PythonPart as Allplan attributes. Editing such an attribute with ordinary Allplan tools and reactivating the part makes the framework read the attribute back before the script runs.
- **Modification**: double-click re-opens the palette with stored values and re-runs the script. Mass edits are a pain point; users report having to double-click each part, and that handle edits update the parameter but not the stored attribute ([forum: modifying without double clicking](https://connect.allplan.com/at/forum/themen/topic/topics/pythonparts/modifying-pythonpart-parameters-without-double-clicking-in-allplan-2024-and-2025.html); [modifying multiple in one step](https://connect.allplan.com/at/forum/themen/topic/topics/pythonparts/modifying-multiple-pythonparts-in-one-step.html)).
- Attributes on the inner elements are invisible to reports and legends; only placement attributes count.

What happens when the `.py` is missing on another machine was not documented on the pages read. Since geometry is stored, the part should display but not be editable *(unverified inference)*.

### 4.5 Versioning

`<Version>` in the `.pyp` plus an optional `migrate_parameter(parameter_list, version)` hook, called every time a part runs in modification mode. It converts the stored parameter list from older versions to the new structure, with helpers like `BuildingElementMigrationUtil.transfer_parameter_value(old_id, old_name, new_id, new_name, converter)` ([2022 Migrate parameter](https://pythonparts.allplan.com/2022/DocFiles/pyp-file/MigrateParameter.html); [BuildingElementMigrationUtil, 2027](https://pythonparts.allplan.com/2027/api_reference/GeneralScripts/BuildingElementMigrationUtil/)). Migration is lazy: it happens when someone edits the instance, not when the file loads.

### 4.6 Reinforcement

Reinforcement is the reason PythonParts exist in Allplan's market. Rebar is added as **linked child elements**, not encapsulated in the part's views, so bending schedules and bar marks work. Manual edits to those children are lost when the part is reactivated ([PythonPart feature page](https://pythonparts.allplan.com/2025/manual/features/pythonpart/)). Lesson: generated children that participate in downstream processes (schedules, numbering) need stable identity across regeneration, or manual overrides vanish.

### 4.7 IFC output

From the same page: a **structured PythonPart** exports as one IFC entity containing all its elements; **child elements** export as separate IFC entities with "No representation of the hierarchy in IFC"; a **PythonPart group** exports correctly as an `IfcAssembly`. Allplan generally writes elements with an assigned IFC object type as BRep, and unmapped attributes land in an `AllplanAttributes` pset ([Allplan IFC help](https://help.allplan.com/Allplan/2025-1/1033/Allplan/254811.htm)). As with GDL, the script and parameter schema do not reach IFC.

### 4.8 Distribution and security

Scripts live in PythonPartsScripts directories; packages ship as **`.allep`** zip containers dragged into Allplan. The 2026 release notes mention breaking changes to the Allep format, and 2025 users reported early-stage install problems ([Allep docs](https://pythonparts.allplan.com/2025/manual/for_developer/allep/); [2026 release notes](https://pythonparts.allplan.com/2026/release_notes/); [forum](https://connect.allplan.com/de/forum/themen/topic/topics/pythonparts/pythonparts-sdk-cannot-be-installed-with-allplan-2025-1-7.html)). Users can pip-install PyPI packages into Allplan's Python ([Getting started 2026](https://pythonparts.allplan.com/2026/manual/getting_started/)). The SDK offers an "Encrypt PythonPart Script" tool to protect source. No signing, permission model or sandbox was found in the docs read.

So a PythonPart is arbitrary CPython with the host API and any PyPI dependency. Downloading one is equivalent to running an executable. Encryption makes it worse for the recipient: they cannot audit what they run.

---

## 5. Cross-cutting strengths and complaints

| Concern | GDL | PythonParts |
|---|---|---|
| Language | BASIC dialect, single closed interpreter | CPython, full stdlib, PyPI |
| Schema vs generator | Parameter table in the part; constraints are imperative script | Declarative XML palette; logic in `.py` |
| Constraints | Imperative parameter script, `GLOB_MODPAR_NAME`, host loop-kill | Visible/Enable conditions, Min/Max, plus callbacks |
| Handles | Hotspots, 3-4 calls per parameter, bit flags | `HandleProperties` objects |
| 2D | Separate 2D script, binary symbol, or PROJECT2 | Script emits 2D views |
| Determinism | Depends on view, scale, MVO, REQUEST globals | Depends on whatever Python reads; stored geometry hides drift |
| Sandboxing | Capability add-ons for I/O, no syscalls | None found |
| Versioning | Main/Revision GUID, forward and backward migration scripts | `<Version>` + lazy `migrate_parameter` |
| Diffability | Binary `.gsm`; XML/HSF via converter, unstable output | Plain text XML + Python |
| Portability | Archicad only, despite 1999 "open" | Allplan only |
| IFC | Evaluated geometry; IFC class via subtype | Evaluated geometry; group to IfcAssembly |

Performance complaints for GDL centre on polygon count and script cost. Graphisoft's own guidance is that "the most typical reason for poor 3D performance is the large number of polygons", and objects commonly expose resolution or detail-level parameters to compensate ([3D speed problems](https://helpcenter.graphisoft.com/troubleshooting/performance/summary-of-typical-3d-speed-problems-2/)). Editing is slow because Archicad check-runs scripts with default parameters before each save, so a heavy default state slows every save ([AC26 slow GDL editing](https://community.graphisoft.com/t5/GDL/Archicad-26-becomes-very-slow-in-the-edition-of-gdl-objects/td-p/356082)). Debugging GDL is print-statement level *(general knowledge; Archicad has a script check and error line reporting but no stepping debugger, unverified)*. PythonParts get real Python debuggers (the docs cover VS Code attach *(unverified)*).

Level-of-detail is solved in both by parameters and view context, never by the format. A standard should make detail level an explicit evaluation input.

---

## 6. Lessons for an open, scriptable, portable standard on IFCX

**Imperative vs declarative.** Both systems are imperative at the core, and both paid for it: GDL with unanalysable constraints and host-enforced loop limits, PythonParts with unbounded code. Their best features are the declarative islands: the PythonParts palette XML, GDL `VALUES`/`RANGE`, hotspot semantics, the migration split between stored and deleted parameters. A portable standard should make the schema, constraints, handles and migrations declarative data, and confine imperative code to a pure geometry function.

**Sandboxing.** GDL's model is the right shape: no ambient authority; every side effect is a named host capability that can be missing. For ifc-lite the natural target is a WASM or tightly restricted JS/expression evaluator with no I/O, fuel/step limits, memory caps, and deterministic math. PythonParts shows what happens without one.

**Purity and context.** GDL objects read view, scale, story and MVO globals at will. That makes output non-reproducible from stored data. A standard should declare all context inputs (detail level, view kind, scale, host element) in the schema, pass them explicitly, and treat output as a pure function of (parameters, declared context, generator version).

**Store both parameters and evaluated result.** PythonParts store generated geometry; IFC export from both systems ships only geometry. The standard should store the parameter set, a reference to the generator (with version and content hash), and the last evaluated geometry. Readers that cannot or will not run code still see correct geometry; readers that can re-run can verify the hash and edit.

**Identity and versioning.** GDL's Main/Revision GUID and Allplan's `<Version>` both work but neither is readable. Use a stable type ID plus semver, content hashes for exact pinning, and declarative migrations (rename, retype, default, map, unit-convert) with an optional computed step. Decide whether migration is eager (on load) or lazy (on edit, as in Allplan); lazy migration means old-version instances live in files indefinitely.

**2D/3D consistency.** Separate 2D scripts drift. Make plan symbols either derived (section/projection of 3D) or a declared, separately versioned representation that the conformance tests check against the 3D extents.

**Handles as data.** A handle is a parameter projected onto a line, plane or angle relative to reference points, all computable from parameters. Declare them in the schema; let any host render them.

**Dependencies are content.** GDL's missing-macro problem and PythonParts' PyPI dependencies are the same failure: the object is not self-contained. Require references by hash, and packaging that includes the transitive closure.

**Openness needs two runtimes.** GDL published its reference in 1999 and still has one interpreter. Ship a conformance suite of (parameters, context) to expected geometry and a second implementation early.

---

## Keep

- Parameter schema as a **declarative document** separate from the generator (PythonParts `.pyp`), with types, units, value lists, ranges with open/closed bounds, step, `CUSTOM`-style open lists, and integer-keyed enums with display labels (`VALUES{2}`).
- **Visibility/enable/lock as declarative conditions** in the schema, not imperative calls.
- **Handles as first-class metadata** binding a parameter to a geometric projection (length along a line, angle about an axis, combined 2D/3D drags, paper-space scaled values).
- **Per-object migration** with an explicit distinction between parameters that persist and parameters that were removed (`STORED_PAR_VALUE` vs `DELETED_PAR_VALUE`), chained step by step across versions.
- **Capability-based side effects** (GDL add-ons): no ambient I/O; every external call is a named, withholdable capability.
- **Stored evaluated geometry** next to parameters, so the object survives without its generator (PythonParts views; IFC export behaviour).
- **Parameter-hash definition sharing** (Allplan): identical parameter sets reuse one evaluated definition, which maps naturally to IFCX type/occurrence and instancing.
- Mapping parameters to **ordinary properties** (Allplan `<AttributeId>`) so schedules and other tools see them without understanding the generator.
- **Groups export as assemblies** (`IfcAssembly`) and generated children that matter downstream keep stable identity.

## Avoid

- An **imperative constraint script** that re-runs until the host kills loops, with direction chosen by "last modified parameter". Declare relations and solve them.
- **Implicit global context** (view, scale, story, MVO) read from inside scripts. Make every context input an explicit, declared argument.
- **Stateful geometry primitives** (open-ended `CUTPLANE ... CUTEND`, transformation stack, current-pen state) and positional flag-encoded coordinate lists. Use explicit trees with named fields.
- **Separately hand-written 2D and 3D** with no consistency check.
- **Name-based or GUID-fallback resolution** of dependencies (macro by name, Main ID fallback). Resolve by content hash.
- **Opaque binary containers** that need a version-sensitive converter to diff. The canonical form should be stable text.
- **Unsandboxed general-purpose code** with package-manager access (PythonParts + pip), and **encrypted scripts** that recipients cannot audit.
- A **visual editor that compiles one-way** to a script (PARAM-O). The graph or declarative form must be the source of truth.
- **Lazy-only migration** that leaves old-version instances in files indefinitely and requires a manual edit per instance.
- Declaring the format **"open" without a second implementation and conformance suite** (GDL 1999).

## Open questions

1. Is the generator language a sandboxed general language (WASM, restricted JS), a declarative geometry graph (closer to PARAM-O's nodes or IFC5 composition), or both with a strict boundary? Who owns the interpreter and what is its conformance suite?
2. Must evaluated geometry always be stored alongside parameters? If yes, what is the rule when a re-run produces different geometry than the stored one (trust stored, trust re-run, flag)?
3. Which context inputs are allowed (level of detail, view kind, scale, host wall thickness, project units), and how are they declared so evaluation stays reproducible?
4. How are bidirectional parameter relations expressed: a constraint solver, ordered rules with priorities, or a GDL-like "which field changed" hook? What guarantees termination?
5. Is migration eager (on load) or lazy (on edit)? Is backward migration (v3 instance to v2 reader) in scope, or is the stored geometry the down-level fallback?
6. How are 2D plan symbols handled: always derived from 3D, declared as a separate representation, or both, and how is consistency tested?
7. What is the identity scheme: type ID + semver + content hash? How are dependencies (shared profiles, sub-objects, macros) pinned and packaged?
8. What capabilities, if any, may a generator request (lookup tables shipped in the package, manufacturer catalogs, network)? Default should be none.
9. How do generated children with downstream identity (rebar marks, panel numbers) keep stable IDs across regeneration, and how are manual overrides preserved or rejected?
10. How do parameters surface to IFC4/IFCX consumers that ignore the generator: as plain properties, as a dedicated schema, or both?
11. Is there a trust model for distributed objects (signing, provenance, review) given BIMcomponents and Allep both ship without one?
