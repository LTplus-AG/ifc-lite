# Revit families: a critical read for an open parametric-object standard

Key names and rules proposed in this report are superseded by the [spec sketch](../spec-sketch.md).

Scope: how Revit families work, why they won, where they hurt, how they reach IFC today, and what an IFCX-based open standard in ifc-lite should copy or avoid. Sources are inline. Claims I could not source are marked **(unverified)**. Practitioner forum posts are evidence of lived pain, not of Autodesk policy.

## 1. The model

### 1.1 Three kinds of family

- **System families** (walls, floors, roofs, pipes, ducts, stairs) are defined inside the project and cannot be saved as files. Their "types" are compound layer structures, not user geometry.
- **Loadable (component) families** are `.rfa` files built in the Family Editor from a **family template** (`.rft`). The template fixes the **category** (Door, Window, Furniture, Mechanical Equipment...) and the **hosting** behaviour (wall-, floor-, ceiling-, roof-, face-, or unhosted). Category drives schedules, visibility/graphics, tagging, and default IFC class. Category cannot be changed freely later for hosted templates **(unverified for all categories; well known in practice)**.
- **In-place families** are one-off families modelled inside a project. Content guides discourage them because they are not reusable and carry family overhead per instance (see BIMobject/Autodesk-derived style guides referenced at [evstudio](https://evstudio.com/?p=18523)).

### 1.2 Family, type, instance

A family holds N **types**; each placed element is an **instance** of a type. Parameters are declared as **type** (shared by every instance of that type) or **instance** (per placement). Changing a type value updates every instance. Autodesk's own formula guidance says type parameters rarely need conditionals and instance parameters are the better place for them ([Autodesk formula help](https://help.autodesk.com/cloudhelp/2023/ENU/Revit-Model/files/GUID-A0FA7A2C-9C1D-40F3-A808-73CD0A4A3F20.htm)).

### 1.3 Type catalogs

A **type catalog** is a sidecar `.txt` with the same base name as the `.rfa`. Header row declares columns as `Name##type##unit` (e.g. `,Length##length##inches,Width##length##inches`), each subsequent row is one type. On load, Revit shows a picker so the project gets only the types it needs ([Autodesk: Create a Type Catalog](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Customize/files/GUID-FFA71D72-D4C5-416D-BF65-1757657C3CE9.htm)). Practitioners edit them in Excel and rename CSV to TXT ([Arkance](https://emea.support.arkance.world/hc/cs/articles/36463596279954-Easy-Editing-of-Type-Catalogues-from-Revit-using-Microsoft-Excel)). Only parameters that have values export via Export Family Types, and Revit LT lacks the export tool.

This is the cleanest idea in the whole system: geometry logic in one file, the product range as a plain-text table.

### 1.4 The skeleton: reference planes, lines, dimensions, labels

Families are built "bones first": **reference planes** (and reference lines for angles), dimensioned to each other, with dimensions **labelled** by parameters. Geometry is then sketched and **locked** to the planes. Reference planes carry an `Is Reference` strength (Strong / Weak / Not a Reference / named Left, Right, Center...) that controls snapping and dimensioning once placed, and two orthogonal planes flagged **Defines Origin** fix the insertion point ([Autodesk: Define the Family Origin](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Customize/files/GUID-5EEEBD08-97D9-4353-BF24-2D2B9BC8EF09.htm); [Autodesk: reference plane properties](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Customize/files/GUID-63E81ED4-1538-486C-BD38-D06207B910F5.htm); [BIMpure](https://www.bimpure.com/blog/8-tips-to-master-reference-planes-in-revit-families)).

Key point for a standard: the parametric model is **implicit**. A "parameter" is a label on a dimension; the relationships live in a sketch-constraint graph inside the binary, not in a declared expression tree. Reference strength is also an interface declaration: it says which faces/axes other objects may attach to.

### 1.5 Formulas

Formula language per [Autodesk](https://help.autodesk.com/cloudhelp/2023/ENU/Revit-Model/files/GUID-A0FA7A2C-9C1D-40F3-A808-73CD0A4A3F20.htm) and related pages:

- Arithmetic `+ - * / ^`, `sqrt`, `exp`, `ln`, `log`, trig and inverse trig, `pi`, `abs`, `round`, `roundup`, `rounddown` (the rounding functions take unitless arguments) ([evolve MEP summary](https://help-electrical.evolvemep.com/tips-tricks-evolve-electrical/revit-formulas-for-everyday-usage)).
- `IF(cond, a, b)`, nestable; `AND`, `OR`, `NOT`; comparisons `<`, `>`, `=` only. Autodesk: "Currently, <= and >= are not implemented", use `NOT(a>b)`.
- Yes/No parameters accept a bare condition (`=Length > 40`).
- `size_lookup(table, column, default, key...)` reads CSV lookup tables embedded in the family (common in MEP fittings) **(syntax from practitioner knowledge; not on the fetched page)**.
- Units: Revit tracks dimensional consistency and "guesses the units of the number" when a constant is unitless; Autodesk's own best practice is to give every constant a unit, and the community "multiply by 1 unit" trick exists to fix dimensional errors ([Autodesk troubleshooting: dimensional errors](https://help.autodesk.com/cloudhelp/2019/ENU/Revit-Troubleshooting/files/GUID-A08A3FE2-1199-4B13-8518-0F6E3DDDA786.htm)).
- Arrays: the count must be an integer >= 2, so every array is wrapped in `IF(n < 2, 2, n)` and a visibility toggle to fake 0 and 1.

### 1.6 Parameter kinds

| Kind | Where defined | Identity | Schedulable / taggable |
|---|---|---|---|
| Family parameter | inside the `.rfa` | name only | no (unless it is a built-in) |
| Shared parameter | external `.txt` definition file (META/GROUP/PARAM blocks), referenced by GUID | **GUID** | yes |
| Project parameter | in the project, bound to categories | name or shared GUID | yes |
| Global parameter | project only | name | drives dimensions/instance params |

The shared-parameter file is a plain text file Autodesk says not to edit by hand ([Definition File](https://help.autodesk.com/cloudhelp/2014/ENU/Revit/files/GUID-9C7F6E02-05C2-4F72-8108-60F2175FB9E3.htm)). Global parameters "may be created only in project documents, not in families" ([API docs](https://help.autodesk.com/cloudhelp/2017/ENU/Revit-API/files/GUID-24FE1FF0-A13C-4053-802A-72E4C77FD752.htm)) and cannot drive array counts ([Revit Ideas](https://forums.autodesk.com/t5/revit-ideas/enable-global-parameters-for-array-numbers/idc-p/8935502)). Since 2023/24 Autodesk offers a cloud **Parameters Service** in ACC to manage shared parameters centrally; it runs in several regional data centres and allows one parameter collection per account ([Autodesk help](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Model/files/GUID-05406C56-B144-46FD-AD28-EE24C02BE1A9.htm)); users report it cannot group parameters and rejects GUID collisions even with archived parameters ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/parameter-service-r2024-how-useful-in-practice-is-it/m-p/12446838)). The fix for a 20-year-old problem is a proprietary cloud registry.

### 1.7 Nesting, sharing, swapping

- **Nested families** are families loaded into families. **Shared** nested families appear in the project as independent elements (schedulable, taggable); non-shared ones are just geometry of the host ([Autodesk: nested and shared components](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Customize/files/GUID-C869D633-4714-4A6E-8B0B-F55A1C13C056.htm)).
- Parameters of the nested instance are **associated** to host parameters of the same data type ([Associate Family Parameters](https://help.autodesk.com/cloudhelp/2021/ENU/Revit-Customize/files/GUID-E2E6B19B-E47F-4F35-9F6D-1273A3248A50.htm)).
- **Family Type parameters** (`<Family Type...>`) label a nested instance so the user can swap which nested family/type fills that slot, limited to the same category ([Autodesk: interchangeable components](https://help.autodesk.com/cloudhelp/2025/ENU/Revit-Customize/files/GUID-1E6281BF-3194-40DB-8590-A60767E03FF1.htm)). Every candidate must carry identical shared parameters for the associations to hold ([forum](https://forums.autodesk.com/t5/revit-structure-forum/shared-nested-families-as-a-familytype-parameter/m-p/12006659)). Formulas cannot return a family type directly; the standard workaround is a number-coded parameter plus one IF per candidate, or visibility-switched copies ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/lookup-table-to-change-nested-family/td-p/9931327)). Newer Revit releases allow some formula use with Family Type parameters **(unverified which version and how far)**.

This is effectively a typed slot / dependency-injection mechanism, which is good, but the slot type is "category", which is too coarse.

### 1.8 Visibility, subcategories, detail levels, symbolic lines

- Geometry has Yes/No **Visible** parameters, per-view-direction visibility (plan/front/left), and per **detail level** (Coarse/Medium/Fine) ([Autodesk: Family Visibility and Detail Level](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Customize/files/GUID-B28F98C2-D3DA-486E-B198-96B8C862F28B.htm)).
- **Subcategories** give line weight/colour/material overrides at project level for parts of a family (door swing vs. panel) and travel into the project on load ([Create Family Subcategories](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Customize/files/GUID-8C1F9882-E4AB-4E03-A735-8C44F19E194B.htm)).
- **Symbolic lines** and masking regions provide 2D plan/elevation representation separate from the 3D body (door swing arcs, light fitting symbols).
- Content guides map Coarse/Medium/Fine to BS 8541-3 LOD bands with geometry size thresholds ([bimstore guide](https://www.bimstore.co/event/355af98f-d1e4-4d15-b2ca-b6738714e112/track)). Exactly three fixed levels is a known limit.

The insight: one object carries **multiple representations** (3D body at three fidelities, 2D symbol per view direction), selected by context. IFC already has the concept (representation contexts, `Body`/`Axis`/`FootPrint`/`Annotation`) but tooling barely uses it.

### 1.9 Hosting, voids, cutting

Hosted templates carry a dummy host; **void forms** inside a wall-hosted family cut the host wall on placement ("Cut with Voids When Loaded" for unhosted cases). Face-based families attach to any face. Adaptive components hosted on points die if the host is deleted ([revitcat](https://revitcat.blogspot.com/2014/04/a-dozen-reasons-not-to-use-adaptive.html)). Hosting is a hard-coded relation set by the template, not a declared interface.

### 1.10 MEP connectors

Connectors are typed ports with domain (duct/pipe/electrical/cable tray/conduit), **System Classification**, **Flow Direction** (In/Out/Bidirectional), **Flow Configuration** (Calculated/Preset/System), size parameters, and **links** between connectors so a fitting propagates flow ([Autodesk: Connectors in Families](https://help.autodesk.com/cloudhelp/2018/ENU/Revit-Customize/files/GUID-F9FCBE97-55AE-4263-8AF7-6D6F8EA68B6A.htm); [Link Connectors](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Customize/files/GUID-ED50E6C8-F71C-4AF8-AB4B-113A93C3F541.htm)). An "Undefined" classification breaks automatic system creation ([Novedge](https://novedge.com/blogs/design-news/revit-tip-standardize-revit-system-classification-for-consistent-calculable-mep-models)). Connectors are the best-designed part of the family model: explicit, typed, semantic ports. IFC maps them to `IfcDistributionPort` + `IfcRelNests`.

### 1.11 Flexing and the constraint solver

"Flexing" means cycling through types or editing values in the Family Types dialog to see whether geometry follows. The solver gives reference planes priority over geometry ([forum mentor](https://forums.autodesk.com/t5/revit-mep-forum/constraints-not-satisfied-error/m-p/4532833)). Common failures: equality constraints fighting labelled dimensions, geometry locked to a plane that must move, solids rotating independently of a reference line ([Novedge flexing tips](https://novedge.com/blogs/design-news/revit-tip-troubleshooting-revit-family-constraints-and-flexing-issues); [over-constrained angle](https://forums.autodesk.com/t5/revit-architecture-forum/adjustable-angle-over-constrained-error/m-p/13711758)). The errors are "Constraints are not satisfied" and "Can't make type" ([Autodesk support](https://autodesk.com/support/technical/article/Failed-to-apply-Family-Parameters-when-trying-to-bend-a-family-n-Revit)), often without saying which constraint. The practitioner remedy is to flex early and often and delete constraints one at a time until it works.

### 1.12 Adaptive components

Point-driven families placed by clicking N points, used for panels, trusses, railings, site features. A practitioner list of 13 limits: no annotation tab, no model text, large file sizes with nesting/repeaters, no flip controls, deletion when the host goes, no ortho snapping, no toposurface snapping, unstable tags, missing structural categories, limited host-reporting parameters ([revitcat 2014](https://revitcat.blogspot.com/2014/04/a-dozen-reasons-not-to-use-adaptive.html)). No published performance data exists for point count vs. cost ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/adaptive-family-guidelines-for-performance/m-p/11754823)).

## 2. Why it won

1. **A mental model non-programmers can hold.** Planes, dimensions, labels, lock. Architects build parametric doors without writing code. The skeleton-then-skin method is teachable and maps to how drafters already think.
2. **Flexing gives instant feedback.** Change a number, see the result, inside the authoring tool.
3. **Type/instance split mirrors procurement.** A type is a product SKU; an instance is a placed unit. Schedules count instances by type for free.
4. **Type catalogs** let manufacturers ship a whole product range as one geometry file plus a text table.
5. **Category gives behaviour for free.** Pick "Door" and you get hosting, cutting, tagging, schedules, visibility rules, and an IFC class.
6. **Ecosystem gravity.** Manufacturer portals (BIMobject, bimstore, NBS National BIM Library) and content standards (NBS BIM Object Standard, ANZRS, Autodesk Seek style guide) standardised on `.rfa`. The [NBS standard](https://www.thenbs.com/knowledge/exploring-the-nbs-bim-object-standard-information-requirements) defines property precedence (IFC > COBie > NBS_General > NBS_Data > user-defined) and ships a shared-parameter file; that governance layer, not Revit itself, is what made manufacturer content usable across firms.
7. **Multi-representation in one object** (2D symbol, 3D at three detail levels, subcategory styling) produces drawings that look right, which is what practices are paid for.

## 3. What is bad

### 3.1 Closed binary, no diff, no merge

`.rfa` is an OLE2 Compound File container ([PRONOM fmt/111](https://www.nationalarchives.gov.uk/PRONOM/fmt/111); [filext](https://filext.com/file-extension/RFA)) whose streams are proprietary. Git treats it as an opaque blob; a 2024 student project notes textual diffs of Revit files are "impractical" ([CollabHub report](https://moinkhan30000.github.io/CS491_Project_WebPage/assets/reports/Detailed%20Design%20Report.pdf)). Autodesk's Compare Versions works on cloud-versioned project files, not on family libraries ([Autodesk](https://help.autodesk.com/cloudhelp/ENU/BIM-360Team/files/GUID-EF7ABDC0-1BE9-47AD-AC1C-998247093778.htm)). Reviewing a change to a family means opening two copies side by side.

Note for ifc-lite: an open standard must not depend on parsing `.rfa` streams or any other reverse-engineered file format.

### 3.2 Version lock-in

Autodesk: Revit "does not have a feature to save to older version data formats" ([support article](https://autodesk.com/support/technical/article/Backwards-compatibility-of-Revit-with-earlier-releases-of-the-software)). Every family opened in a newer release is silently upgraded. Content authors therefore build in the oldest release they support; the BIMobject guide recommended authoring in Revit 2015 for reach ([BIMobject style guide](https://bimobject.com/en/solutions/product/bim-revit-content-style-guide)). Libraries fork per year. Forum workarounds for down-saving are "recreate it" or export to IFC and lose "almost all information of value" ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/save-family-as-previous-version/td-p/3345221)).

### 3.3 Formula language is weak

- No `<=`/`>=` (Autodesk-documented).
- No string operations: no concatenation, no substring, text cannot drive text ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/concatenate-text-parameters-in-family-not-in-schedule/td-p/10764757)). The "Allow text in formulas" idea has been open for about a decade ([Revit Ideas](https://forums.autodesk.com/t5/revit-ideas/allow-text-in-formulas/idi-p/6322082/page/6)).
- No loops, no lists, no user functions. Repetition only via arrays, which must have count >= 2 and do not take global parameters.
- Units are inferred, so `Width / 2` works but `Width * Width / 1000` fails with a dimensional error until a `1 mm` constant is inserted.
- Formulas cannot select a family type directly (section 1.7).
- No way to compute type names from parameters ([idea](https://forums.autodesk.com/t5/revit-ideas/revit-type-naming-from-parameters-native-feature-request/idc-p/6548296/highlight/true)).

### 3.4 Constraint solver fragility

Section 1.11. The core defect is opacity: constraints are implicit locks and alignments, the error does not identify the culprit, and authors debug by deletion. Mixing a declarative dimension graph with a geometric solver means valid parameter values can produce no geometry.

### 3.5 Performance of nested and arrayed content

Autodesk's own guidance: "Limit the use of detailed, nested, and parameterized families to necessities" ([Performance Optimization](https://help.autodesk.com/cloudhelp/2026/ENU/Revit-Customize/files/GUID-3FE01E79-E0F8-4870-A1D4-0CEC6748F4B2.htm)). Practitioners report large families with many shared nested families becoming "less workable over time" ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/revit-family-keeping-them-workable/td-p/6908220)) and type changes on families with nested shared content being slow ([forum](https://forums.autodesk.com/t5/revit-mep-forum/changing-family-types-of-nested-family-with-family-type/td-p/11318976)). Vendor tips say shared status and nested arrays inflate model size and regeneration time ([Novedge](https://novedge.com/blogs/design-news/revit-tip-avoid-excessive-nested-parameters-in-revit-families)). No source quantifies the cost; I found no benchmark.

### 3.6 Parameter identity chaos

Revit identifies shared parameters by GUID, not name. Two firms (or two files in one firm) create "Manufacturer" with different GUIDs and the schedule shows two "Manufacturer" columns ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/duplicate-fields-in-schedule/m-p/11303353)). A GUID cannot be changed after the fact; you add a new parameter and rewrite every family ([forum](https://forums.autodesk.com/t5/revit-mep-forum/how-to-modify-shared-parameter-id/td-p/12252916)). Conversely, same GUID with a different data type blocks family load ([Autodesk support](https://autodesk.com/support/technical/article/caas/sfdcarticles/sfdcarticles/Revit-fails-to-load-a-family-due-to-conflicting-shared-parameters.html)). IFC import creates its own shared-parameter file per link, multiplying duplicates ([Revit Ideas](https://forums.autodesk.com/t5/revit-ideas/ifc-parameters-mapping-when-linking-in-a-revit-file/idi-p/8199261)). Content standards (NBS, ANZRS) each publish their own GUID set, and ANZRS v3 itself superseded its own `_ANZRS` parameters with new GUIDs ([changelog](https://www.scribd.com/document/295094636/Anzrs-v3-01-2012-Changelog)). Family (non-shared) parameters have no global identity at all and cannot be scheduled.

Lesson: name-only identity fails (no schedules), GUID-only identity fails (no humans can reconcile). The ID must be a readable, namespaced, resolvable URI.

### 3.7 No content versioning or provenance

Reloading a family into a project either overwrites or creates `Family 2`, `Family (1)` duplicates ([McNeel forum, Rhino.Inside case](https://discourse.mcneel.com/t/overwrite-family-issue/133694)). There is no semantic version on a family, no record of which library version a project instance came from, and no upgrade path except "reload and hope parameter values survive". **(Unverified that Revit stores no source path/version metadata at all; it does not expose one in the UI that I could source.)**

### 3.8 Cannot be driven from outside

A family's parameters can be set from a type catalog at load time, from the Revit API, or from Dynamo/pyRevit inside a running Revit. Only Revit's own engine evaluates a family: desktop Revit, or Autodesk's Design Automation API for Revit, which runs Revit headless on Autodesk's servers as a paid cloud service ([Design Automation overview](https://aps.autodesk.com/en/docs/design-automation/v3/developers_guide/overview)). No other tool can evaluate a family, and none runs in a browser. Dynamo is a visual scripting add-on whose graphs live outside the family and need Revit to run. Generating families from code means scripting the Family Editor via the API. This is the single biggest architectural gap relative to what an open, file-based standard can offer.

### 3.9 Platform and geometry lock

Family geometry cannot be reused across models except by loading copies; a project holds a full copy of every family, so the same door in 40 linked models is 40 copies with possibly 40 versions. Geometry kernels are tied to Revit's (extrusion, blend, revolve, sweep, swept blend, void variants); free-form content arrives as imported SAT/DWG "dumb" geometry that cannot flex.

### 3.10 Hard-coded behaviour via templates and categories

Hosting, cutting, category, and many IFC defaults are chosen at template time and cannot be composed. You cannot say "this is a light fitting that is also face-hosted and also carries a connector set from that other family". Detail levels are fixed at three. Subcategory styling exists only within the 'category' tree Autodesk ships.

### 3.11 Cost and stagnation

The 2020 open letter from 17 UK firms (ZHA, Grimshaw, RSHP and others; ENR later reported over 100 firms backing it) complained of "limited development" while the cost of a Revit seat rose by 70% or more in five years ([AEC Magazine](https://aecmag.com/bim/letter-to-autodesk-aec-customers-demand-better-value/); [Dezeen](https://www.dezeen.com/2020/07/28/autodesk-revit-bim-software-criticism/); [ENR](https://www.enr.com/articles/49825-autodesk-admits-its-underinvested-in-revit-development-over-100-firms-want-change)). I could not confirm that the Family Editor was named specifically in the letter **(unverified)**; the family-tooling complaints above are from forums.

## 4. How Revit family content reaches IFC today

### 4.1 What the exporter does

- **Class**: from category, overridable by `IfcExportAs` / `IfcExportType` shared parameters set per type ([Autodesk: Specify IFC Entities for Families](https://help.autodesk.com/cloudhelp/2024/ENU/Revit-DocumentPresent/files/GUID-7119A8C3-A0EE-4568-8C35-750410D867C9.htm)), with regressions reported in 2023 between built-in and older override parameters ([forum](https://forums.autodesk.com/t5/revit-mep-forum/revit-2023-1-no-longer-recognizes-ifcexportas-and-ifcexporttype/td-p/11823254)).
- **Type vs instance**: Revit types become `IfcXxxType` (an `IfcElementType`/`IfcTypeObject`) with `HasPropertySets`; instance parameters become `IfcPropertySet`s on the occurrence via `IfcRelDefinesByProperties` ([forum analysis](https://forums.autodesk.com/t5/revit-architecture-forum/parameters-behavior-in-ifc-export-instance-amp-type-properties/m-p/11687632)). Some categories (roofs, railings) drop native type parameters ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/exporting-ifcroof-from-revit2023-doesn-t-get-typeparameters/td-p/11704081)); not all type properties appear even with "export Revit property sets" on ([revit-ifc #160](https://github.com/Autodesk/revit-ifc/issues/160)).
- **Geometry**: where a family instance's geometry equals its type geometry (not cut, joined, or otherwise modified per instance), the exporter writes the shape once as an `IfcRepresentationMap` on the type and each occurrence as an `IfcMappedItem` with a transform; otherwise it writes per-instance geometry **(unverified against revit-ifc source; based on observed exports)**. It prefers `IfcExtrudedAreaSolid` and falls back to faceted/triangulated geometry when Revit's modelling exceeds IFC's recipes ([Autodesk support](https://autodesk.com/support/technical/article/caas/sfdcarticles/sfdcarticles/Unable-to-force-elements-getting-exported-as-Extrusions-instead-of-Solid-BREPs-in-IFC-Export-from-Revit.html)). Voids inside nested generic-model families often do not survive ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/ifc-export-issues-openings-and-generic-models-voids/td-p/6265622)).
- **Nested shared families** export as separate elements, sometimes aggregated **(unverified rules)**. MEP connectors map to `IfcDistributionPort` **(unverified completeness)**.

### 4.2 What is lost

| Revit concept | IFC result |
|---|---|
| Formulas | evaluated value only |
| Reference planes, constraints, labels | gone |
| Type catalog (types not loaded) | gone; only loaded, used types export |
| Parameter data type / unit | partly kept via `IfcPropertySingleValue` measure types; often `IfcLabel`/`IfcText` **(unverified frequency)** |
| Shared parameter GUID | not carried as identity; name only |
| Detail levels / symbolic lines / subcategories | mostly lost; one body representation chosen by export setting |
| Family Type slots, visibility switches | evaluated state only |
| Host-cut voids | `IfcOpeningElement` when exported well, otherwise baked into geometry |
| Family identity / version | `IfcTypeObject.Name` text, sometimes `Tag` = Revit ElementId |

Round-tripping IFC back to Revit turns everything into generic, non-editable content ([forum](https://forums.autodesk.com/t5/revit-architecture-forum/revit-ifc-export-and-import-families-type-and-parameters-lost/td-p/6588909)). IFC4 has a type/occurrence split and representation maps, so **instancing survives; parametric intent does not**. IFC has never had a widely implemented way to carry a parameter-to-geometry function (IFC's `IfcParameterizedProfileDef`, which predates IFC4, covers profiles only ([IFC 4.3 documentation source](https://github.com/buildingSMART/IFC4.3.x-development/blob/master/docs/schemas/resource/IfcProfileResource/Entities/IfcParameterizedProfileDef.md)), and constraint entities are effectively unused **(unverified usage claim)**).

## 5. Lessons for an IFCX-based standard

1. **Separate the three layers Revit tangles**: (a) interface (parameters, ports, reference anchors, hosting requirements), (b) logic (expressions/constraints from parameters to geometry), (c) evaluated output (plain IFC geometry). Ship (c) always, so any IFC viewer can display it, and (a)+(b) for tools that can re-evaluate. IFCX layering suits this: the evaluated geometry is one layer, the definition another.
2. **Make the type catalog the primary data shape**, not a sidecar. A parametric definition plus a table of named rows is how manufacturers think; make it diffable JSON/CSV.
3. **Explicit, acyclic expression graph over an opaque solver.** Prefer directional formulas (A drives B) with a small, typed, unit-checked expression language. If geometric constraints are allowed at all, the solver must report which constraint fails.
4. **Units are part of the type system.** Literals carry units or are explicitly dimensionless; dimensional analysis is static and reported at authoring time, not inferred.
5. **Parameter identity = namespaced URI with human name**, resolvable to a definition (type, unit, description), aligning with bSDD and IFC property sets. No bare GUIDs, no bare names.
6. **Semantic versioning per definition**, with instances recording which definition version they were evaluated from and a migration story.
7. **Headless, reference evaluator** shipped as open code (WASM in ifc-lite) so the definition evaluates in browser, server, and CLI. The spec must be precise enough that a second implementation produces the same geometry.
8. **Typed slots for nesting** (the good part of Family Type parameters) constrained by interface, not by category.
9. **Composable behaviours instead of templates**: hosting, cutting, ports, representation sets declared as capabilities an object opts into.
10. **Representations as first-class**: N detail levels, 2D symbols per view direction, mapped to IFC representation contexts.
11. **Ports modelled after MEP connectors**, generalised (structural connections, hosting faces) and mapped to `IfcDistributionPort`/`IfcRelConnects*`.
12. **Real control flow, bounded**: lists, map/repeat with counts of 0 and 1, string ops, lookups, without becoming Turing-complete (so evaluation always terminates and stays auditable).

## Keep

- Type/instance split with type-level vs instance-level parameters; maps cleanly to `IfcTypeObject` + occurrence + `IfcMappedItem`.
- Type catalogs: one definition, many named rows, editable in a spreadsheet.
- Skeleton-first authoring: named reference anchors with declared strength/role (origin, attachable faces/axes) as the object's public geometric interface.
- Flexing as a built-in test: every definition ships sample parameter sets that must evaluate without error.
- Typed swap slots for nested components (Family Type parameters), with shared/non-shared distinction (independently scheduled vs. internal).
- Multi-representation: detail levels, per-view 2D symbols, subcategory-like style hooks.
- MEP connector model: typed ports with domain, flow direction, system classification, linked ports.
- Content-standard governance (NBS-style property precedence, shared parameter sets) as a layer above the format.

## Avoid

- Closed binary container; any format that cannot be diffed, merged, or read without the vendor tool.
- Forward-only version upgrades; the format must be readable by older tools or degrade gracefully (unknown fields ignored, evaluated geometry always present).
- Implicit, opaque constraint solving with unlocatable "constraints not satisfied" errors.
- Inferred units and the "multiply by 1 mm" class of bugs.
- A formula language with no strings, no `<=`, no lists, no 0/1-count repetition.
- Parameter identity by bare GUID or bare name; per-file parameter registries; requiring a proprietary cloud service to reconcile them.
- Behaviour hard-wired by template/category (hosting, cutting, category fixed at creation).
- Exactly three detail levels.
- Copy-per-project geometry with no version/provenance link back to the library.
- Evaluation that only the vendor's engine can perform, on the desktop or as the vendor's cloud service; scripting bolted on outside the object (Dynamo).
- Exporting only evaluated geometry and flat psets, which throws away intent; and depending on reverse-engineered `.rfa` parsing for import.

## Open questions

1. Declarative directional expressions only, or also a geometric constraint solver? If a solver, which one is normative, and how is determinism across implementations guaranteed?
2. What is the geometry vocabulary of the logic layer: IFC's own (`IfcExtrudedAreaSolid`, `IfcRevolvedAreaSolid`, sweeps, booleans) so evaluated output is native IFC, or a separate CSG/sketch kernel?
3. How expressive should the expression language be (strings, lists, map/repeat, lookups) while guaranteeing termination? Is a subset of an existing language (CEL, a JSON-logic variant, a restricted JS/WASM) acceptable, or a new one?
4. Where does parameter identity resolve: bSDD URIs, IFC pset/property names, a new ifc-lite registry, or all three with a precedence rule like NBS?
5. Is evaluated geometry always embedded alongside the definition (fat files, universal viewing), or computed on load (thin files, needs an evaluator)?
6. How are definitions versioned and referenced from a model: by URL + semver + content hash? What happens to placed instances when a library definition updates?
7. How are hosting and cutting expressed: as declared capabilities with void geometry the host applies, mapped to `IfcRelVoidsElement`?
8. What is the minimum a plain IFC4 consumer should see (type + mapped geometry + psets), and what extra does an IFCX-aware consumer gain?
9. How should nested slot types be constrained: by IFC class, by an interface (required parameters/ports), or both?
10. Should Revit families be importable at all, and if so only via the Revit API / IFC export path (no `.rfa` parsing)? What fidelity is the target: evaluated types only, or recovered parameters?
11. How many representation levels, and are they named (LOD-style) or open-ended contexts?
12. Is there a conformance suite (flex cases with expected geometry hashes) so a second evaluator can prove equivalence?
