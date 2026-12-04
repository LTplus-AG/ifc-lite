# 03: BricsCAD parametric components, AutoCAD dynamic blocks, and solver-based parametrics

Key names and rules proposed in this report are superseded by the [spec sketch](../spec-sketch.md).

Research input for an open parametric-object standard built on IFCX in ifc-lite. Scope: BricsCAD (Pro/BIM/Mechanical) parametric blocks/components, AutoCAD dynamic blocks and 2D constraints, Inventor iParts/iLogic as the table-driven pattern, and the solver question.

Evidence levels: "help" means vendor documentation; "forum" means user reports (anecdotal); **unverified** means I could not find a source.

---

## 1. BricsCAD's solver is LGS, not D-Cubed

BricsCAD is sometimes assumed to use Siemens D-Cubed 2D/3D DCM. The sources say otherwise:

- Bricsys (via parent Menhirs NV) bought the **LGS 2D and LGS 3D** solvers from LEDAS in October 2011, including source code, after already using LEDAS tech for BricsCAD direct modeling. Bricsys set up a subsidiary, Bricsys Technologies Russia, and hired LEDAS developers to continue the work. ([DE247](https://digitalengineering247.com/article/menhirs-nv-acquires-intellectual-property-rights-from-ledas), [LEDAS news](https://ledas.com/news/160-menhirs-nv-acquires-intellectual-property-rights-from-ledas/), [LEDAS success story](https://ledas.com/success-stories/bricsys/))
- Bricsys continued to license LGS to third parties ([DE247, LGS v8](https://www.digitalengineering247.com/article/bricsys-announces-version-8-of-bricsys-lgs-2d-and-3d-component-technology/news)). Hexagon bought Bricsys in 2018 ([Wikipedia](https://en.wikipedia.org/wiki/BricsCAD)); in 2026 Bricsys moved to the Octave name as part of Hexagon's planned Octave spin-off ([Bricsys becomes Octave](https://bricscad.octave.com/news/bricsys-becomes-octave)).
- Siemens' 3D DCM page names no licensees, and I found no public source that names Bricsys as one ([Siemens 3D DCM](https://www.siemens.com/en-us/products/plm-components/d-cubed/3d-dcm/)). A BricsCAD forum user asked which solver is used and got no official answer ([forum](https://forum.bricsys.com/discussion/comment/34374/)).

Conclusion: BricsCAD's solver is LGS (in-house since 2011). The lesson for the standard is unchanged, and stronger: the two big DWG platforms run two different proprietary solvers (AutoCAD's 2D constraints use Siemens' D-Cubed 2D DCM per a 2010 Siemens announcement ([DE247](https://www.digitalengineering247.com/article/d-cubed-2d-dcm-integration-wrapper-available-from-siemens-plm-software/products)); I did not confirm this for the current release), so even in the "DWG-compatible" world a constraint system does not mean the same thing across vendors.

---

## 2. BricsCAD parametric model

### 2.1 Parameters and expressions

From [Parametric modeling overview](https://help.bricsys.com/en-us/document/bricscad/parametric-modeling/parametric-modeling-overview) and [Working with parameters and constraints](https://help.bricsys.com/en-us/document/bricscad-bim/modeling-techniques/working-with-parameters-and-constraints):

- **Global** parameters (not attached to an entity): 2D/3D dimensional constraints, user parameters, design table configuration parameters. **Local** parameters: attached to arrays, entities in arrays, and parametric inserts. Local parameters cannot be referenced in expressions.
- Each parameter has Name, Expression, Value, **Geometry-driven** flag, Description, **Exposed** (ON/OFF/Reset), Units, BOM status.
- Expressions: `+ - * / ^ %`, trig, roots, rounding, min/max, logs, constants `Pi`, `e`. A parameter that depends on others is "non-constant". Cycles are rejected: "BricsCAD automatically detects such problems and does not accept expressions that lead to a parametric loop."
- **Geometry-driven** parameters read their value from the model and disable the expression field. This is a two-way coupling: geometry can feed parameters, parameters can drive geometry. The 3D constraints page warns that "a constraint that depends on geometry-driven constraints can make the model unresolvable. This should be avoided." ([3D constraints](https://help.bricsys.com/en-us/document/bricscad/parametric-modeling/3d-constraints))
- Exposed parameters of a drawing become local parameters of an insert when that drawing is inserted as a block. That is the component interface: **"Exposed" is the public parameter list**.

### 2.2 Constraints

- 3D geometric: Fix, Coincident, Concentric, Parallel, Perpendicular, Tangent, Rigid Set. 3D dimensional: Distance, Radius, Angle, Cone Angle, Path. ([3D constraints](https://help.bricsys.com/en-us/document/bricscad/parametric-modeling/3d-constraints))
- Constraints are solved simultaneously, "the model behavior does not depend on the constraint creation order", and "there are no parent-child dependencies between geometric elements". Bricsys sells this as freedom from history.
- Constraints live on **B-rep faces and edges**. If a direct-modeling or Boolean edit removes a face, constraints on it are deleted; they carry over only "when there is an exact face correspondence". That is the topological naming problem by another name: constraint references are only as stable as face identity.
- 2D constraints (AutoCAD-compatible `GC*`/`DC*`) do not apply to 3D entities; 3D needs the `DM*3D` set ([help](https://help.bricsys.com/en-us/document/bricscad/parametric-modeling/parametric-modeling-overview)).

### 2.3 Auto-constrain: PARAMETRIZE

[PARAMETRIZE](https://help.bricsys.com/en-us/document/command-reference/p/parametrize-command) "automatically adds geometric constraints and parametric equations to 3D solid geometry". Results are reviewed in the Mechanical Browser. With ROLLOVERPARAMS on, parameters can be edited from hover tips in model space.

Practitioner view: auto-parametrize is a starting point that needs cleanup. A forum thread on blocks losing constraints after save shows auto-generated duplicate and single-face Rigid Sets causing erratic behaviour; advice was "use the fewest constraints possible and add them one at a time" ([forum](https://forum.bricsys.com/discussion/comment/48661/)). No Bricsys staff answer.

### 2.4 Design tables (the table-driven layer)

[Working with design tables](https://help.bricsys.com/en-us/document/bricscad/parametric-modeling/working-with-design-tables): a design table sets several global parameters at once from one configuration parameter. Created from scratch or imported from CSV (`DESIGNTABLE`). Notable: **BricsCAD does not keep a link to the source CSV**; later edits to the file do not propagate. Configurations can be saved from the current state ("Configuration_N").

So BricsCAD stacks three mechanisms: solver constraints, an expression DAG over parameters, and a configuration table that writes into that DAG.

### 2.5 Nesting, arrays, visibility

- Nested: "Link to parameter" binds a sub-block parameter to a parent parameter ([overview](https://help.bricsys.com/en-us/document/bricscad/parametric-modeling/parametric-modeling-overview)). Forum reports V25 problems with nested 2D/3D parametric blocks ([forum](https://forum.bricsys.com/discussion/comment/55020/)).
- Associative arrays (rect, polar, path) expose counts/spacings to expressions; "the parameters are associated with the source element of an array", and block parameters must be linked before array creation.
- 2D parametric blocks (V22+) gained visibility states, flip parameters, and **reference curves** that align a door block to a wall ([Bricsys blog](https://bricscad.octave.com/blog/parametric-blocks-in-bricscad-v22)). Multiple selected inserts can be edited at once in Properties.

### 2.6 Components, libraries and storage

- A component is a **DWG file**. Inserting a DWG turns its exposed parameters into insert parameters. Library location is the `COMPONENTSPATH` folder ([Library panel](https://help.bricsys.com/en-us/document/bricscad-bim/modeling-techniques/using-the-library-panel)).
- Naming churn: "parametric blocks" → "mechanical components"/"mechanical blocks" → **"BIM Blocks"** (V26). Mechanical Components are now "deprecated" and converted with `CONVERTCOMPONENTSTOBLOCKS`; the help pages disagree on what the target type is called. BIM Blocks inserted into V25 or older "lose their BIM data" ([Library panel](https://help.bricsys.com/en-us/document/bricscad-bim/modeling-techniques/using-the-library-panel)). Three renames in about eight years and a backward-compat break inside one vendor's own format.
- Custom windows/doors: start from a DWT template, model frame, glass and a **subtractor solid** for the opening, classify with `BIMCLASSIFY`, publish with `CREATELIBRARYBLOCK` ([custom window](https://help.bricsys.com/en-us/document/bricscad-bim/modeling-techniques/creating-a-custom-window-or-door)). "All windows and doors in the block library are parametric."
- How the constraint graph is serialized inside DWG: **not documented publicly** (unverified). It is Bricsys-proprietary custom objects; no other DWG reader is known to evaluate it.

### 2.7 BIM-specific automation

- **BIMIFY / BIMCLASSIFY**: classify solids as wall, slab, column etc. from geometry; BIMIFY runs this over the whole model, with automatic discipline detection ([BIMIFY](https://help.bricsys.com/en-us/document/command-reference/b/bimify-command), [BIMCLASSIFY](https://help.bricsys.com/en-us/document/command-reference/b/bimclassify-command)). Relevance: classification is a post-hoc label on dumb geometry, separate from any parametric definition.
- **Parametrize details + Propagate**: `BIMPARAMETRIZEDETAIL` auto-generates parameters (angles, offsets, **tolerances**) for a saved connection detail; `BIMPROPAGATEFROMFILE` applies it to "similar" connections across the project. Tolerances bound how far a target may deviate (angle, dimension, offset, thickness) ([Parametrize details](https://help.bricsys.com/en-us/document/bricscad-bim/design-assistance/parametrize-details)). This is a distinctive idea: a parametric object with an explicit **applicability domain**, matched by pattern rather than placed by a user.
- **Linear solids**: constant cross-section along a path, profile applied with `BIMAPPLYPROFILE` ([BIM linear solid](https://help.bricsys.com/en-us/document/bricscad-bim/modeling-techniques/bim-linear-solid)). This is the profile-sweep case that IFC already models well (`IfcExtrudedAreaSolid` with a profile def). I found no source that describes a distinct feature called "linear parametric components"; treat that term as **unverified**.
- **COPYGUIDED / MOVEGUIDED**: copy or move entities together with "relevant geometry" along guide curves ([COPYGUIDED](https://help.bricsys.com/en-us/document/command-reference/c/copyguided-command), [blog](https://www.bricsys.com/blog/using-copyguided-and-moveguided-commands-in-bricscad)). A direct-modeling convenience, not persisted parametric intent.

### 2.8 IFC: what survives

- Properties export as `IfcPropertySet`, user psets included ([IFC import/export](https://help.bricsys.com/en-us/document/bricscad-bim/project-collaboration/ifc-import-and-export-in-bricscad)). IFC2x3 and IFC4 import and export; IFC4 export certified in January 2025 ("IFC4 Architectural Reference Exchange Export Certification") ([BricsCAD is IFC4 certified](https://bricscad.octave.com/news/bricscad-is-officially-ifc4-certified)); IFC4.3 export only in experimental mode ([IFCEXPORT](https://help.bricsys.com/en-us/document/command-reference/i/ifcexport-command)).
- Import has `IFCIMPORTPARAMETRICCOMPONENTS` (default off): windows and doors can be **rebuilt** as BricsCAD parametric components on import ([sysvar](https://help.bricsys.com/en-us/document/system-variable-reference/i/ifcimportparametriccomponents-system-variable)). That is a heuristic reconstruction on the receiver side, not intent carried in the file.
- I found no documentation that constraints, expressions, design tables or exposed parameters are written to IFC. Whether blocks map to `IfcTypeProduct` + `IfcMappedItem` is **unverified**. Given IFC2x3/4 have no schema for constraint graphs (IFC's `IfcConstraint` is a requirements/metric construct, not geometric), the reasonable assumption is that **parametric intent is lost on export**: the receiver gets evaluated geometry plus flat property values.

---

## 3. AutoCAD dynamic blocks (contrast)

### 3.1 Model

From [About Creating Dynamic Blocks](https://help.autodesk.com/cloudhelp/2026/ENU/AutoCAD-LT/files/GUID-DF133028-1A0C-4739-859F-83D967041B91.htm):

- **Parameters + actions**: a parameter is a point with custom grips (linear, polar, XY, rotation, flip, visibility, lookup, alignment, base point); an **action** (move, stretch, scale, array, rotate, flip, polar stretch) says what geometry changes when the grip moves. A parameter without an action shows a yellow warning.
- **Constraints** (geometric + dimensional, not in LT) can be layered in, and "It is possible to create constraints that conflict with parameters and actions." Autodesk recommends constraints first.
- **Visibility states**: named sets of shown geometry. Forums show blocks with hundreds of states becoming unmanageable, with workarounds like double lookups ([forum](https://forums.autodesk.com/t5/dynamic-blocks-forum/ootb-multiple-visibility-states-solution/m-p/9273432)).
- **Lookup parameter/table**: maps one selection to several parameter values; the reverse lookup requires uniqueness; shows "Custom" when current values match no row (forum, same thread).
- **Block Properties Table (BTABLE)**: one table per block, columns are parameters, rows are variants; option "Properties must match a table row" restricts instances to rows ([help](https://help.autodesk.com/cloudhelp/2023/ENU/AutoCAD-LT/files/GUID-BB40C447-9B11-45C4-9E7E-17D9BFC9A69E.htm)).

### 3.2 Storage and evaluation

The behaviour is an expression/evaluation graph `AcDbEvalGraph` stored on the block table record: "a graph of the expressions is maintained on the block table record" ([ObjectARX](https://help.autodesk.com/cloudhelp/2019/ENU/OARX-RefGuide/files/OREF-AcDbEvalGraph.html), [Graphs and evaluation](https://help.autodesk.com/cloudhelp/2020/ENU/OARX-DevGuide/files/GUID-E2A5F825-1E01-465A-B4C2-50ECEB2FE526.htm)). Each instance is stored as an anonymous block (`*U…`) holding the evaluated geometry, so readers that ignore the graph still see correct geometry (well-known DWG behaviour, **unverified** against a primary source here). ODA reimplemented the graph as `OdDbEvalGraph` and advertises dynamic block evaluation ([ODA](https://docs.intellicad.org/files/oda/2023_10/oda_drawings_docs/OdDbEvalGraph.html), [datasheet](https://www.opendesign.com/datasheets/2025/en/Drawings%20Datasheet.pdf)).

Two lessons:
1. **Always store the evaluated result next to the recipe.** Dumb readers keep working. This is exactly what an IFCX parametric layer should do.
2. Even with full DWG read/write via ODA, **authoring** portability failed: BricsCAD "cannot create or edit dynamic block definitions", partly for licensing reasons in the US ("neither available nor licensed to you") ([Bricsys dynamic blocks](https://help.bricsys.com/en-us/document/bricscad/blocks-attributes-external-references-and-components/dynamic-blocks)). It can insert them and drive their grips, and `BLOCKCONVERT` one-way translates many features (visibility, stretch/move, rotate, flip, array, lookup, block tables) into its own parametric blocks, but "The history of the dynamic blocks will be lost" and references "may look different". A shared container format did not produce a shared parametric language; it produced a lossy converter.

### 3.3 Dynamic blocks vs constraint blocks in practice

- Parameters+actions is **procedural and local**: a grip moves a defined selection set by a defined rule. Predictable, cheap to evaluate, but limited to what the action vocabulary can express and awkward to compose (chained actions).
- Constraints are **declarative and global**: more expressive, but solution choice is up to the solver. Classic failure: a fully constrained 2D sketch "flips inside out" after STRETCH; the solution is mathematically valid, not the intended one, and the fix offered was adding more constraints ([Bricsys forum](https://forum.bricsys.com/discussion/comment/27384/)). The same thread notes BricsCAD must stay compatible with AutoCAD's 2D constraints, which limits features.
- Performance: users report that each instance carries its full constraint definition and that solving is single-threaded, so resizing many parts is slow ([forum](https://forum.bricsys.com/discussion/comment/53367/) and related threads); sheet-metal hole arrays with constraints degrade badly ([forum](https://forum.bricsys.com/discussion/comment/53317/)). AutoCAD users report similar slowdowns with heavy dynamic blocks ([forum](https://forums.autodesk.com/t5/dynamic-blocks-forum/block-parameters-causing-slowdown/m-p/8976597)). All anecdotal.

---

## 4. Inventor iParts / iLogic: the table-driven family

- **iPart**: master part plus a table; each row is a member with dimensions, feature suppression, material, part number. Pick a row at placement ([Autodesk](https://help.autodesk.com/cloudhelp/2022/ENU/Inventor-Help/files/GUID-6A984E7A-C08E-45C0-906B-7143596A4581.htm)). iAssemblies do the same for assemblies.
- **iLogic**: VB.NET-style rules that set parameters, suppress features, swap components; can drive iParts via `iPart.ChangeRow`/`FindRow` ([iLogic iPart functions](https://help.autodesk.com/cloudhelp/2017/ENU/Inventor-Help/files/GUID-4BA100AA-B55A-4A08-AD8F-79AA27771C7E.htm)). Autodesk's own guidance: tables for fixed, finite variant sets; rules where options are defined by relationships ([Autodesk blog](https://www.autodesk.com/blogs/design-and-manufacturing/configurable-products-and-design-variants-in-inventor-templates-ilogic-and-automation/)). Model States (Inventor 2022) replaced Level of Detail ([LOD migration](https://help.autodesk.com/cloudhelp/2025/ENU/Inventor-Help/files/GUID-42FE4328-3035-4CC7-BC0D-4012C670F16D.htm)) and offer an alternative to iParts, which remain supported; Autodesk still points to iParts when separate files are needed ([About Model States](https://help.autodesk.com/cloudhelp/2022/ENU/Inventor-Help/files/GUID-8E771DBE-1107-4AE8-BE3E-AF3A7977F3C6.htm)).

Pattern: **table = enumerated catalog (finite, validatable, manufacturer-friendly); rules = procedural escape hatch; solver = inside each sketch**. Most AEC product catalogs (door sizes, steel sections, window series) are tables.

---

## 5. The core lesson: three kinds of parametrics

| | Constraint/solver | Procedural/script | Table/configuration |
|---|---|---|---|
| Examples | BricsCAD 3D constraints, AutoCAD GC/DC, sketchers | Dynamic-block actions, iLogic, Grasshopper, FeatureScript, Revit formulas | iPart rows, BTABLE, BricsCAD design tables, Revit type catalogs |
| Intent | declarative relations | ordered recipe | enumerated variants |
| Determinism | weak: nonlinear system, multiple roots, result depends on starting geometry and solver heuristics | strong if language is pure and numerics specified | total |
| Cross-implementation portability | poor: two solvers can return different valid solutions | good if language is small and specified | perfect |
| Expressiveness | high for sketches/assemblies | highest | lowest |
| Authoring UX | intuitive at first, brittle at scale | needs programming | spreadsheet |
| Evaluation cost | iterative, per instance | linear in recipe | lookup |

**Why a standard cannot rest on a solver.** A geometric constraint system is a nonlinear equation set. Typical systems have several valid solutions (chirality, "inside out"); solvers pick one using the current geometry as a starting point plus proprietary heuristics. Siemens itself calls the field "very difficult" and still improving after 30 years ([Siemens blog](https://blogs.sw.siemens.com/plm-components/geometric-constraint-solving-1-introduction/)). Two conforming implementations of "the same" constraint file can therefore produce different geometry, which breaks the basic contract of an exchange format. D-Cubed, LGS and Autodesk's solvers are closed and licensed; an open standard that requires one would hand control to a vendor. The constraint data is also attached to B-rep faces, whose identity is unstable under edits (BricsCAD deletes constraints whose faces lose "exact correspondence").

**Open solvers that exist**:
- **FreeCAD PlaneGCS**: 2D only, LGPL-2.1+, numeric optimisation (DogLeg default, Levenberg-Marquardt, BFGS, SQP). FreeCAD bug reports show sketches failing with DogLeg and solving with LM, i.e. the algorithm choice changes outcomes ([planegcs](https://github.com/Salusoft89/planegcs), [docs](https://planegcs.readthedocs.io/en/stable/), [tracker](https://tracker.freecad.org/view.php?id=3286)). A WASM port exists, so it would run in ifc-lite's browser context.
- **SolveSpace libslvs**: 2D and 3D, GPLv3, embeddable; its site says GPLv3 "generally forbids linking the library with proprietary software" ([SolveSpace library](https://solvespace.com/library.pl), [python-solvespace](https://pypi.org/project/python-solvespace)). Licence is a hurdle for an MPL/MIT toolkit.
- Others (not researched here, **unverified** details): CADO/Onshape-style closed solvers aside, academic and smaller open ones exist (e.g. JSketcher's solver, Rust/JS sketch solvers).

Even an open solver does not fix determinism: if the standard says "use PlaneGCS version X with algorithm Y and tolerance Z", the reference implementation *is* the standard, and any port (Rust, JS) must be bit-compatible with its iteration path.

**What follows**: keep solvers in the **authoring tool**, and put a **solved, explicit** form in the standard. A constraint author compiles to a procedural/explicit definition (positions as expressions of parameters) that any implementation evaluates the same way. If constraints are stored at all, store them as *annotations of intent* for re-editing, with the solved geometry always authoritative.

---

## 6. Practitioner pros and cons (summary)

Pros (BricsCAD):
- One definition replaces a library of sizes; parameters editable after insertion, even on multi-selection ([blog](https://bricscad.octave.com/blog/dynamic-blocks-vs-2d-parametric-blocks)).
- History-free direct modeling with constraints added afterwards; order-independent solving.
- Auto-parametrize and detail propagation with tolerances are real productivity ideas.
- Components are plain DWG files in a folder: easy to share inside a BricsCAD shop.

Cons:
- Solver brittleness: flips, unsatisfied constraints after adding more, constraints lost on save (forum, sources above).
- Per-instance solve cost; single-threaded (forum).
- Learning curve; auto-constrain needs manual cleanup.
- Lock-in: constraint data is not readable by other tools; IFC export flattens it; dynamic-block interop is one-way; BIM Blocks break on older BricsCAD.
- Vocabulary churn (parametric block / mechanical component / BIM Block).

---

## Keep

1. **Exposed parameter list as the public interface** of a definition; everything else is private. Linking child parameters to parent parameters for nesting.
2. **Expression DAG with cycle rejection**, small fixed function set (arithmetic, trig, min/max, round), explicit units per parameter.
3. **Configuration tables as first-class**: named rows that set several parameters; a flag like BTABLE's "must match a row" to constrain instances to catalog values. This covers most manufacturer content with zero solver risk.
4. **Store evaluated geometry alongside the recipe** (the DWG anonymous-block trick). Non-parametric readers must still see correct geometry.
5. **Visibility states / named variants** as a declarative switch over sub-parts, but bounded (see Avoid).
6. **Associative arrays** whose count/spacing are parameter expressions.
7. **Reference curves / host alignment** (door aligns to wall) as explicit placement rules, and the **subtractor solid** idea for openings (IFC already has `IfcOpeningElement`; reuse it).
8. **Applicability domains with tolerances** (from detail propagation): a definition can declare the range of contexts it is valid for.
9. A **geometry-driven (read-only, derived) parameter** kind, clearly separated from driving parameters.

## Avoid

1. **Requiring a constraint solver to evaluate a file.** No D-Cubed, LGS, or any single solver in the normative path. Solvers belong in authoring tools.
2. **References to B-rep faces/edges** as the anchor for relations. Use named, author-declared anchors (points, axes, planes) that survive edits.
3. **Bidirectional geometry↔parameter coupling** in the stored form. BricsCAD itself warns that constraints on geometry-driven values can make models unresolvable.
4. **Losing the link to external tables** (BricsCAD's CSV import copies and forgets). Either embed or reference with a version/hash, and say which.
5. **Unbounded visibility-state explosion** and lookup tables that need "reverse lookup" uniqueness hacks; prefer orthogonal parameters over one enum of hundreds of states.
6. **Product-name churn and silent downgrade** (BIM Blocks lose data on V25). Version the schema, and make unknown parametric data survive round-trips untouched.
7. **A procedural action vocabulary that is too small to compose** (dynamic-block chained actions); if procedural, make it a real, small, pure language.
8. **Licensing-gated interop**: whatever the standard needs must be implementable from the spec alone.

## Open questions

1. Is the normative evaluable form explicit expressions (procedural, deterministic), with constraints only as optional non-normative intent? If constraints are stored, what is the defined behaviour when a reader's re-solve differs from stored geometry?
2. What numeric contract do expressions have (IEEE-754 double, defined trig, rounding mode, unit conversion), so that two implementations produce the same geometry within a stated tolerance?
3. How are anchors named and kept stable across edits, without face IDs?
4. Do configuration tables live in the definition, in a separate IFCX layer, or as `IfcTypeProduct` variants? How do they map back to IFC4 for legacy export (one `IfcTypeProduct` per row, or one type plus psets)?
5. Should the standard carry an "applicability domain" (host types, angle/thickness tolerances) like BricsCAD detail propagation, or is that tooling?
6. Nesting: can a child definition's parameters be overridden per instance, or only linked to parent parameters? Is there a depth limit?
7. Is an embedded open solver (PlaneGCS via WASM) acceptable as an optional *authoring* aid in ifc-lite, given its LGPL licence, while SolveSpace's GPL is likely excluded?
8. What happens on IFC2x3/IFC4 export: evaluate and flatten (like BricsCAD), or also emit parameter values as a pset so the receiver can at least see them?
9. How does BIMIFY-style post-hoc classification interact: can a dumb imported object be "upgraded" to an instance of a parametric definition, and how is the match recorded?
