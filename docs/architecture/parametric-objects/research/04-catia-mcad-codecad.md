# 04: CATIA knowledgeware, mechanical CAD, code-CAD, and neutral exchange of parametrics

Key names and rules proposed in this report are superseded by the [spec sketch](../spec-sketch.md).

Research input for an open standard for parametric objects in AEC, built into ifc-lite on IFCX.
Date: 2026-12-03. Claims without a source are marked **(unverified)**. Where a source is a
forum post or vendor marketing rather than a specification, that is said.

## 1. Summary

Mechanical CAD has had full parametric modeling for thirty years and has never managed to
exchange it reliably between vendors. The industry settled on exchanging explicit geometry
(STEP AP203/214/242 B-rep plus PMI) and keeping the recipe inside the authoring tool. The
systems that do make parametrics portable do it by fixing one of the variables that neutral
exchange leaves free:

- **One evaluator.** Onshape FeatureScript, OpenSCAD, CadQuery/build123d and Grasshopper
  definitions are portable because the code *and* the engine that runs it travel together
  (or are pinned by version). Portability across machines, not across vendors.
- **One vendor, many instances.** CATIA PowerCopy/UDF/Engineering Templates scale to
  thousands of facade panels because the template, the rules engine and the kernel are all
  CATIA.
- **A service boundary.** Rhino.Compute, ShapeDiver and Hypar treat the parametric definition
  as an opaque function behind a typed input schema; what crosses the boundary is
  parameters in, geometry out.

The neutral routes that tried to carry history between kernels (STEP Parts 55, 108, 111, 112;
the KAIST macro-parametric work) worked as proofs of concept and did not become production
practice. The specific reasons are well documented and map directly onto risks for an AEC
standard: persistent naming of selected topology, kernel-dependent defaults and tolerances,
granularity mismatch between systems' operations, and APIs that do not expose what is
needed.

## 2. CATIA V5 / 3DEXPERIENCE knowledge-based engineering

### 2.1 The building blocks

CATIA's Knowledgeware layer sits on top of the feature tree and adds four kinds of
relation to ordinary parameters
([Knowledge Advisor user guide, mirrored course copy](https://www.staff.city.ac.uk/~ra600/ME2105/Catia%20course/CATIA%20Tutorials/kwrug_C2/kwrugwd00.htm);
[Using Rules](https://www.staff.city.ac.uk/~ra600/ME2105/Catia%20course/CATIA%20Tutorials/kwrug_C2/kwruggs04.htm)):

| Construct | What it does | Direction |
|---|---|---|
| Parameter | Typed value (length, angle, boolean, string, enum) attached to a part/product | data |
| Formula | One parameter computed from others; one-way, single output | dataflow |
| Rule | Imperative script, usually conditional, that sets several parameters | dataflow with control flow |
| Check | Boolean condition that reports a violation; does not change the model | validation |
| Reaction | Event handler (on value change, on update, on instantiation) that runs script | event-driven |
| Design table | Rows of parameter values; one row is a configuration; may be linked to an external Excel/text file | variant selection |

The guide also offers "Knowledge Inspector" what-if and how-to tools on top of this graph
([kwrug index](https://www.staff.city.ac.uk/~ra600/ME2105/Catia%20course/CATIA%20Tutorials/kwrug_C2/kwrugix.htm)).
Reactions and the "Update"/"ValueChange" events are listed in that index; I did not obtain
the text describing the exact evaluation order **(unverified details)**.

The useful lesson for a standard is the separation. Formulas are pure, single-output, and
can be re-evaluated in any topological order. Checks are pure and side-effect free, so they
are safe to run anywhere, including a viewer. Rules and reactions are imperative and are
where CATIA models become hard to reason about: a reaction that writes a parameter that
triggers another rule makes update order significant. Practitioner experience is that
heavy reaction use causes multiple update passes and "update cycle" errors
**(unverified, widely reported practitioner experience, no primary source found)**.

### 2.2 EKL

The Engineering Knowledge Language is the scripting language behind rules, reactions, actions
and Knowledge Patterns. A Knowledge Pattern is a feature that "instantiate[s] templates or
datums into CATPart documents in batch mode", with loops and conditionals, and can choose
which template to instantiate per element. Instances are tracked by index in a list, so
re-running the pattern updates instance *i* rather than creating a new one
([About the Knowledge Pattern Feature](https://catiahelp.azurewebsites.net/English/PktUserMap/pkt-c-KnowledgePatternObjectAbout.htm)).

That list-index identity is a significant design choice: it gives stable identity to
generated instances across re-evaluation, as long as the list order is stable. If an
upstream change inserts an element at the front of the list, every instance after it is
re-bound to different inputs **(unverified as documented behaviour; follows from the
index-based description)**.

EKL has kept evolving inside 3DEXPERIENCE: recent "Templates & Rules Designer" notes mention
a snippet manager, Python access to EKL library functions, and map collections
([3DS community wiki](https://3dswym.3dexperience.3ds.com/wiki/3dexperience-platform-user-s-community/catia-templates-rules-designer_k3ju4ieKQwKWcraq2gDkBA)).
EKL is proprietary and has no published grammar or versioning policy that I could find
**(unverified)**. It is a cautionary contrast to FeatureScript (section 4.2): a language that
grows by release but whose stored models depend on the host application's version, not on a
declared language version.

### 2.3 Reuse: PowerCopy, User Feature (UDF), templates

CATIA offers three tiers of reuse, and their semantics differ in exactly the dimensions a
standard needs to decide on
([CATIA Knowledge Template guide, "Getting familiar with templates"](https://catiahelp.azurewebsites.net/English/PktUserMap/pkt-c-tc-Techniques-GettingFamiliarWithTemplate.htm);
[3DS community: PowerCopy vs User Feature](https://3dswym.3dexperience.3ds.com/post/catia-user-community/do-you-know-the-difference-between-power-copy-user-feature-in-catia_s5cir4llS4S9eNuKUTP-gA)):

| | PowerCopy | User Feature (UDF) | Part/Product/Engineering Template |
|---|---|---|---|
| Instance after placement | Copies of each internal feature; **no link back** to the reference | A single new feature, an **instance** of the reference | A copied part or product, optionally with links |
| Internals visible to user | Yes, fully exploded | No, "black box" | Yes |
| Edit after instantiation | Edit the copied features individually | Change published parameters, replace inputs | Edit as normal part |
| Propagation of reference change | None | Per the help text, "A change in the reference User Feature does not impact its instances" | Depends on link mode |
| Inputs | Named input geometry (points, surfaces, planes) picked at placement | Same | Same, plus skeleton publications |

Two observations matter here:

1. Both PowerCopy and UDF decouple the instance from the definition at placement time.
   CATIA has no built-in "update all 4,000 panels from the revised panel template" operation
   for these. Organisations write EKL or VBA batch scripts to re-instantiate
   **(unverified, practitioner practice)**. An open standard should decide explicitly whether
   an instance holds a *reference to a versioned definition* (propagation possible) or a
   *frozen copy* (no propagation). CATIA ships both and users pay for the ambiguity.
2. Inputs are named geometric references (a point, a surface, a plane). The template's
   contract is its list of typed inputs plus its published parameters. That is a good
   shape for a standard's "parametric type" signature.

The IBM APAR list shows the kind of breakage this produces in practice: parameter and
relation sets not instantiated when the destination lacks matching sets
([APAR HD06015 and related, IBM Support](https://www.ibm.com/support/pages/apar/HD06015)),
and UDF output naming changing between V5R17 and V5R19 (auto-numbered `xyz.1`), so scripts
that relied on feature names broke
([IBM APAR search results](https://www.ibm.com/support/pages/apar/HD93518)). The lesson:
identity derived from display names is not identity, and a version upgrade of the host
silently changed it.

### 2.4 Skeletons and publications

The skeleton (master geometry) method puts the driving wireframe/surface geometry in one
part; downstream parts reference only that skeleton's **publications**, which are named,
stable handles on chosen elements. Information flows one way, skeleton to parts
([Complex Assembly Design training notes, Scribd](https://www.scribd.com/document/515391682/Complex-Assembly-Design);
[3DS best practice, Relational Design](https://3dswym.3dexperience.3ds.com/post/catia-user-community/best-practice-relational-design-in-3dexperience-catia_4YGY6yHARp6MF4LJoauz9Q)).
PTC Creo and Autodesk Inventor have the same pattern
([Creo skeleton models](https://support.ptc.com/help/creo/creo_pma/r9.0/usascii/assembly/asm/About_Skeleton_Models_in_Top-Down_Design.html);
[Inventor skeletal modeling](https://help.autodesk.com/cloudhelp/2023/ENU/Inventor-Help/files/GUID-0435FE9D-6283-4CE0-813B-BD9B0BE5778C.htm)).

Publications are CATIA's practical answer to topological naming: you do not let a
downstream part point at "Face.37 of Pad.2"; you point at a published name that the
skeleton's author promises to keep bound to the right element. When the skeleton is edited,
the author re-binds the publication if needed, and consumers are unaffected. It is
interface/implementation separation applied to geometry. For AEC, the analogue is
obvious: grids, levels, setting-out lines, reference surfaces. An IFCX parametric object
should reference *named, published* reference geometry, never raw B-rep sub-elements.

### 2.5 Digital Project and AEC use

Digital Project was Gehry Technologies' AEC product built on CATIA V5; Trimble later acquired
Gehry Technologies ([Wikipedia: Digital Project](https://en.wikipedia.org/wiki/Digital_Project)).
Dennis Shelden's MIT PhD (2002), written while Director of Computing at Gehry Partners,
treats the surface geometry of Gehry's buildings with differential geometry and topology
in order to rationalise them for construction
([DSpace@MIT](https://dspace.mit.edu/handle/1721.1/16899)). Dassault frames Guggenheim
Bilbao as the project where CATIA made Gehry's forms buildable
([3DS blog](https://blog.3ds.com/industries/architecture-engineering-construction/frank-gehry-and-the-digital-breakthrough-that-made-the-guggenheim-bilbao-possible/),
vendor source).

Scale indicator from the Fondation Louis Vuitton (vendor source): about 16,000 ceramic facade
tiles on over 2,000 aluminium wall panels. The Grasshopper route covers those aluminium
cladding panels: geometry from the Digital Project models went into Grasshopper/Rhino, each
panel was generated semi-automatically there with its joints and detailing, and imported into
Tekla through its open API. Gehry Technologies built a model server for exchange between
parties
([Tekla/Trimble case study](https://www.trimble.com/en/blog/construction/article/fondation-louis-vuitton-a-dream-come-constructable)).
The Museo Soumaya facade material from Gehry Technologies documents a panel naming
convention agreed with engineers and fabricators so that panels could be tracked through
fabrication and installation
([Gehry Technologies, Issuu](https://issuu.com/gehrytech/docs/sou_06_issuu_version/30)).
The Tekla step ([Tekla developer page](https://developer.tekla.com/node/3)) shows that the
parametric definition did not travel between tools: geometry and identifiers did.

What I could **not** verify with a primary source: the exact mechanism by which panel
templates were instantiated (PowerCopy vs UDF vs Knowledge Pattern) on these projects.
For Louis Vuitton the Tekla case study names Grasshopper, not a CATIA template.
Practitioner accounts describe Knowledge Pattern / EKL loops instantiating a panel template
over a subdivided reference surface, which matches the documented Knowledge Pattern
semantics **(unverified for these specific projects)**. A paper on parametric collaboration
with Digital Project on Louis Vuitton is at
[ORBi Liège, 2010 SCAN](https://orbi.uliege.be/bitstream/2268/253980/1/2010_SCAN_ParamCollab_AB.pdf)
(not read in full).

The AEC lessons that are documented: the stable panel identifier was a project-level naming
convention negotiated with the supply chain, not a CAD feature ID; and the handoff to
fabricators and to other tools was explicit geometry plus that identifier.

### 2.6 CATIA failure modes, summarised

- **Broken references.** Features referencing B-rep sub-elements of upstream features lose
  their target when the upstream topology changes. Publications reduce but do not remove
  this. **(general knowledge, well documented across CAD; see FreeCAD section for a primary
  source on the underlying problem)**
- **Update cycles and order dependence.** Rules and reactions that write parameters can loop
  or need several update passes **(unverified)**.
- **Identity by display name.** UDF output renaming between releases broke scripts (IBM APAR
  above, sourced).
- **Instance-definition drift.** Neither PowerCopy nor UDF instances follow edits to the
  reference (sourced, CATIA help).
- **Host-version dependence.** The model's meaning depends on the CATIA release that
  evaluates it; no language version is stored with EKL **(unverified)**.

## 3. SolidWorks configurations and design tables

SolidWorks keeps multiple configurations of one part or assembly in a single file. A design
table is an embedded Excel sheet: rows are configurations, columns are dimensions
(`D1@Sketch1`), feature suppression (`$STATE@Feature`, values S/U), component configuration
(`$CONFIGURATION@component<instance>`), and properties. Column names must match names in the
model exactly. The table is saved inside the model and is not linked to the source Excel file
unless set up as linked. Excel must be installed to use them
([SOLIDWORKS help: Design Table Configurations](https://help.solidworks.com/2025/English/SolidWorks/Sldworks/c_Design_Table_Configurations.htm);
[Summary of Design Table Parameters](https://help.solidworks.com/2024/English/SolidWorks/Sldworks/r_Summary_of_Design_Table_Parameters.htm)).

Lessons: (a) the "table of named variants" is the most widely understood parametric concept
in industry and maps directly onto AEC product catalogues (door sizes, profile series);
(b) binding columns by string name to internal feature names is brittle, because renaming a
feature silently orphans a column; (c) depending on a specific external application
(Excel) to evaluate the table is a portability failure. A standard should hold variant
tables as plain data with typed columns bound to declared parameters, not to internal
feature names.

## 4. Code-CAD and feature languages

### 4.1 Common shape

OpenSCAD, CadQuery, build123d and FeatureScript are all "the model is a program". The
program is the source of truth; geometry is a build artifact. That gives diffable,
reviewable, versionable models, which is exactly what AEC has never had.

### 4.2 Onshape FeatureScript: the most relevant precedent

FeatureScript is the language Onshape's own features are written in; the standard library
source is public inside Onshape and mirrored by the community on GitHub
([FeatureScript intro](https://cad.onshape.com/FsDoc/intro.html);
[forum: GitHub std mirror](https://forum.onshape.com/discussion/comment/101634/)). Its design
answers several questions an AEC standard faces:

**Versioning of the language and library.**
- Every import names a version: `import(path : "onshape/std/geometry.fs", version : "2641.0");`.
  Imports from other documents are pinned to an immutable microversion
  ([Top-level constructs](https://cad.onshape.com/FsDoc/top-level.html)).
- "Each context keeps track of the version of the Onshape Standard Library at which it was
  created." When a feature is regenerated at an older version, the context reports that
  version, "causing subfeatures and operations to emulate old behavior"
  ([Standard Library docs](https://cad.onshape.com/FsDoc/library.html)). In other words the
  std library carries its own historical behaviour and branches on the model's version.
- Onshape staff on the forum: versioned Part Studios keep their FeatureScript version and are
  never auto-upgraded "to preserve model integrity"; upgrading happens on a branch that can
  be merged; old versions "will continue to work just fine in perpetuity"; and behaviour
  changes, even bug fixes, are not backported
  ([forum thread](https://forum.onshape.com/discussion/27625/featurescript-versions);
  [forum: import versions](https://forum.onshape.com/discussion/3641/working-with-import-versions-in-fs)).
  These are staff forum statements, not a published policy.
- Cost: mixing library versions across files slows regeneration and produces "library version
  mismatch" errors when copying between studios
  ([forum](https://forum.onshape.com/discussion/20905/library-version-mismatch)).

**Referencing geometry.** "FeatureScript uses queries in place of direct references." A query
"does not reference entities, it simply encodes criteria", evaluated against a context; each
operation has a unique `Id`, and entities created by an operation can be queried by the
operation's id
([Modeling docs](https://cad.onshape.com/FsDoc/modeling.html)). `evaluateQuery` returns
transient queries valid only for the current evaluation. Persistent references from the UI
are resolved by Onshape's (Parasolid-based) naming machinery, whose internals are not
public **(unverified)**.

**Determinism.** Onshape requires that a Part Studio regenerate identically for every user and
every client, which is what makes real-time collaboration on a server-side model possible
**(I did not find this stated in the docs, so unverified)**. Pinned language versions are the
mechanism that makes this hold across time.

What FeatureScript does *not* solve: it is portable only within Onshape. The kernel is
Parasolid, and the std library calls kernel operations (`opExtrude`, `opFillet`, etc.)
whose exact output is Parasolid's. A FeatureScript file is not a neutral artifact.

### 4.3 FreeCAD and the topological naming problem

The FreeCAD wiki describes the topological naming problem (TNP) as features referencing
sub-elements (Face6, Edge3) by index, and those indices changing when upstream geometry is
edited, so downstream features attach to the wrong element or fail. FreeCAD 1.0 (November
2024) merged an algorithm developed by Zheng Lei ("realthunder") in his LinkStage3 fork that
names elements by their generation history (an element map). The release announcement calls
it a mitigation algorithm, says the result is not yet bug-free, and says it is still being
extended to the rest of FreeCAD
([FreeCAD 1.0 release announcement](https://freecad.github.io/Website/news/freecad-version-1-0-released/);
[FreeCAD wiki: Topological naming problem](https://wiki.freecad.org/Topological_naming_problem);
[realthunder's write-up](https://github.com/realthunder/FreeCAD_assembly3/wiki/Topological-Naming);
[Hackaday on 1.0](https://hackaday.com/2024/11/20/freecad-version-1-0-released)).

Lessons: history-encoded names are the best known mitigation and they took FreeCAD about a
decade to land; they are kernel- and implementation-specific (they encode OCCT's operation
outputs); and they are mitigation, not a fix. A standard cannot assume its consumers have
solved TNP.

### 4.4 OpenSCAD, CadQuery, build123d

- **OpenSCAD** is pure CSG with no B-rep sub-element references at all, so it has no TNP.
  The price is no fillets on selected edges, no "this face" references. Its Customizer reads
  specially formatted comments on top-level variables to build a parameter UI
  ([OpenSCAD manual: Customizer](https://en.wikibooks.org/wiki/OpenSCAD_User_Manual/Customizer)).
  This is a cheap, useful idea: parameter metadata (range,
  step, enum choices, groups) declared next to the parameter in source.
- **CadQuery** selects topology with string selectors such as `faces(">Z")`; **build123d**,
  derived from CadQuery and restructured, prefers explicit Python sort/filter
  (`plate.faces().sort_by(Axis.Z)[-1]`, `edges().filter_by(GeomType.CIRCLE)`) and recommends
  narrowing selections from higher-level topology
  ([build123d tips](https://build123d.readthedocs.io/en/stable/tips.html);
  [topology selection](https://build123d.readthedocs.io/en/latest/topology_selection.html)).
  Both run on OpenCascade via OCP. Selection by geometric predicate ("the top-most planar
  face", "circular edges") rather than by index is the code-CAD answer to TNP. It is robust
  to many edits and wrong for others (two faces tie at the top). It is still a recognisable
  pattern: *intent-expressing selectors* instead of names.

### 4.5 Grasshopper and parametric functions as a service

Grasshopper definitions (`.gh` binary, `.ghx` XML) are a dataflow graph whose components
can come from any installed plugin; a definition is only reproducible with the same Rhino
version and plugin set **(unverified as a formal statement; standard user experience)**.

Three products turn definitions into callable functions:

- **Rhino.Compute** is open source, built on Rhino.Inside, and "exposes the RhinoCommon SDK
  as a stateless REST API". **Hops** is the Grasshopper client that calls a definition
  hosted on a Compute server; Compute runs on Windows only
  ([What is Hops](https://developer.rhino3d.com/guides/compute/what-is-hops/);
  [How Hops works](https://developer.rhino3d.com/guides/compute/how-hops-works/);
  [compute.rhino3d.appserver](https://github.com/mcneel/compute.rhino3d.appserver)).
- **ShapeDiver** hosts uploaded Grasshopper definitions and exposes them through its
  Geometry Backend API; inputs and outputs are declared with Grasshopper components at
  upload; the API is not compatible with Rhino.Compute's
  ([ShapeDiver: Geometry Backend API](https://help.shapediver.com/doc/understanding-the-geometry-backend-api)).
- **Hypar** functions declare inputs in an `input_schema` in `hypar.json` (JSON Schema) and
  outputs as typed elements; functions can be C#, Excel, or Grasshopper; Hypar receives only
  the compiled binary; the Elements/Functions SDK is open source
  (Hypar's former developer docs, archived:
  [input types](https://web.archive.org/web/20240617194638/https://docs.hypar.io/developing-on-hypar/types/input-types);
  [Grasshopper functions](https://web.archive.org/web/20240617204631/https://docs.hypar.io/developing-on-hypar/making-hypar-functions/grasshopper-and-rhino);
  [Hypar.Functions NuGet](https://www.nuget.org/packages/Hypar.Functions)).

The common shape: a **typed signature** (JSON-Schema-like inputs, typed outputs), an
**opaque implementation** pinned to one runtime, and **results cached as explicit geometry**.
That is the most commercially successful model of "parametric object exchange" in AEC so
far, and it never tried to make the recipe neutral. Two services that both host Grasshopper
still could not agree on an API, which shows the value a neutral *signature* standard would
add.

## 5. Neutral exchange of parametrics: STEP and research

### 5.1 The STEP parts

- **Part 108** (2005, confirmed 2025): parameters and explicit constraints (parallel,
  tangent, dimensional) on 2D/3D explicit models and sketches, including under-constrained
  models. It "transfers constraint relationships" but solving them "is left to the
  application systems" ([ISO 10303-108](https://www.iso.org/standard/34697.html)).
- **Part 55** (2005, confirmed 2025): procedural/construction-history representation as a
  sequence of operations, plus **hybrid** models that embed explicit elements in the
  sequence; it does not define the operations themselves
  ([ISO 10303-55](https://www.iso.org/standard/38226.html)).
- **Part 111** (2007): elements for procedural modelling of solid shapes (the feature
  vocabulary). **Part 112** (2006): modelling commands for procedurally represented 2D CAD
  models (titles via a bookseller listing; content not verified)
  ([iteh listing](https://standards.iteh.ai/catalog/standards/iso/d1b54718-ba67-4543-9a6d-eb2623e6ea48/iso-10303-55-2005)).

### 5.2 What the trials found

The best primary source is NISTIR 7433, *Data Exchange of Parametric CAD Models Using ISO
10303-108* (Kim, Pratt, Iyer, Sriram, 2007), which built a prototype translator on a
hypothetical AP using Parts 55, 108 and 111
([NISTIR 7433 PDF](https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nistir7433.pdf)). Its
findings, quoted or close-paraphrased:

1. **Implicit defaults.** "Apparently identical procedures do not guarantee that the same
   model is generated in different CAD systems", because automatically generated information
   in the sender is not in the file.
2. **Granularity.** One system's single operation maps to a sequence in another; some
   systems allow under-constrained sketches and others force defaults; "the identification
   of such defaults and their appropriate capture in an exchange file proves to be
   difficult."
3. **Numerical accuracy.** Different internal tolerances cause geometry/topology
   inconsistency, and parametric exchange adds new versions of this problem (constraints
   like tangency not exactly satisfied).
4. **APIs.** Commercial CAD APIs do not expose everything; the PDES Inc. CHAPS project hit a
   case where constraint information could not be read at all.
5. **Selected elements.** Identifying, in the file, geometry the user screen-picked is the
   persistent naming problem in another form; Part 55 handles it by also sending explicit
   elements. "The handling of datums and selected elements is one of the more difficult and
   computationally intensive aspects of CAD data exchange."
6. **Design rationale.** Even a perfectly transferred history can be hard to edit because it
   lacks the designer's reasons; the best on offer is free-text rationale at points in the
   history.
7. **Dual model.** Their key design choice: a primary procedural model *plus* a secondary
   explicit B-rep, so the receiver can check its reconstruction against the sender's result,
   and pick the intended root of a nonlinear constraint system.
8. **Outcome.** Exchange worked for "a limited class of CAD models between two different
   systems"; "not all problems encountered have been fully overcome"; even round-tripping
   through STEP into the same system "may suffer loss of completeness". For systems with
   similar data structures, direct translators "may be more effective".

A related NIST paper reported that no commercial construction-history translators existed in
2006 ([NIST, Pratt & Kim](https://www.nist.gov/node/622696)). I could not find CAx-IF
(now MBx-IF) test-round results for construction history or Part 108 constraints; the current
CAx-IF recommended practices list covers geometry, PMI, tessellation, styling, assembly
structure, kinematics and user-defined attributes, but no parametric/history practice
([MBx-IF recommended practices](https://www.mbx-if.org/home/?p=194)). That absence is itself
evidence: two decades after Parts 55/108 were published, the implementor forum that drives
STEP adoption has no recommended practice for them **(absence verified only against the
listing page; earlier pilot rounds may exist)**.

### 5.3 Macro-parametrics (KAIST)

Mun, Han and colleagues proposed exchanging a **macro file of standard modeling commands**
(a neutral command set) replayed via each CAD system's API, a variant of the procedural
approach motivated by STEP's lack of parametric exchange
([Choi, Mun, Han 2002](https://koreascience.or.kr/article/JAKO200219463923913.page?lang=ko);
[Mun, Han, Kim, Oh, "A set of standard modeling commands for the history-based parametric
approach", CAD 35 (2003)](https://dspace.kaist.ac.kr/handle/10203/1852?mode=full);
[XML representation, 2003](https://koreascience.kr/article/JAKO200311922064452.page?lang=en)).
Follow-up work had to deal with naming: Mun & Han distinguish topology-based from
geometry-based naming of selected entities
([Identification of topological entities and naming mapping](https://koreascience.kr/article/JAKO200503018236985.pub?lang=en));
Song & Han (2010) report that "topology-based macro can cause an ambiguity in the name of
feature" and propose a geometry-based neutral macro
([Springer](https://rd.springer.com/chapter/10.1007/978-3-642-16066-0_23)); Cheon et al.
(2012) match names using topology merge/split history
([J. Mech. Sci. Tech.](https://link.springer.com/article/10.1007/s12206-012-0827-3)).
The arc is telling: every iteration of the neutral-recipe idea ends up fighting the naming
problem, and it stayed research.

## 6. What a standard can realistically exchange

Ranked by how reliably it has worked in practice:

1. **Explicit geometry + stable IDs.** Works everywhere (STEP B-rep, IFC, glTF). The Gehry
   projects ran on this between tools.
2. **Parameters, values and variant tables as data.** Low risk. Design tables, IFC property
   sets, Hypar input schemas.
3. **Signature of a parametric type**: typed inputs (values and *named reference geometry*),
   published outputs, constraints/checks expressed as pure predicates. This is what PowerCopy
   inputs, CATIA publications, Hypar's `input_schema` and ShapeDiver parameters all
   approximate. It is kernel-free.
4. **Pure formulas and checks** in a small, specified expression language. Portable if the
   language is specified with exact numeric semantics and no side effects.
5. **Procedural recipe with a pinned evaluator.** Works when the evaluator is named,
   versioned and available (FeatureScript, OpenSCAD, a WASM module). It is reproducible,
   not neutral.
6. **Neutral procedural history across kernels.** Has not worked in production in 20+
   years of trying (Parts 55/111, macro-parametrics).
7. **Declarative geometric constraints for re-solving.** Part 108 transfers them but leaves
   solving to the receiver; different solvers can pick different roots, which is why NIST
   carried the explicit result alongside.

The practical design that falls out: **always carry the evaluated explicit result (the
dual model)**, add the parametric layer as optional metadata that a capable consumer can
re-evaluate, and make the evaluator identity and version part of the data.

## Keep

- **Dual representation.** Every parametric object carries its evaluated explicit geometry
  next to its recipe, so any consumer can display it and a re-evaluating consumer can verify
  it (NISTIR 7433's primary/secondary model).
- **Typed signatures.** Inputs (scalars, enums, and named reference geometry), outputs, and
  defaults declared as data, JSON-Schema-like (Hypar `input_schema`, CATIA template inputs).
- **Publications, not sub-element references.** Parametric objects bind to named, published
  reference geometry (grids, levels, axes, reference surfaces), never to B-rep faces/edges.
  Skeleton/master-geometry methodology is the AEC-native version of this.
- **Pure formulas and side-effect-free checks** as the portable core; checks can run in any
  viewer or validator. Keep imperative rules/reactions out of the core, or isolated.
- **Version everything the result depends on.** Language version stored with the model, std
  library imports pinned, old versions evaluate forever, upgrades are explicit and never
  silent, no behaviour backports (FeatureScript policy).
- **Variant tables as plain typed data** bound to declared parameter names (SolidWorks/CATIA
  design tables without the Excel dependency).
- **Stable instance identity for generated instances** independent of display names, and
  ideally independent of list position (avoid the Knowledge Pattern index pitfall and the
  UDF rename APAR).
- **Intent-expressing selectors** where geometric selection is unavoidable (build123d
  style), with the explicit result available to disambiguate.
- **Parameter metadata in the definition** (units, ranges, steps, enum labels, groups), as
  OpenSCAD Customizer does.

## Avoid

- **Neutral construction-history exchange across kernels** as a goal. Parts 55/111 and
  macro-parametrics show it does not reach production.
- **References into evaluated topology** (Face6, Edge3), which imports the topological naming
  problem that FreeCAD took a decade to mitigate.
- **Implicit defaults** in operations. Every value that affects the result is in the data
  (NISTIR 7433 finding 1).
- **Binding by display name** (SolidWorks column names, CATIA feature names).
- **Ambiguous instance semantics.** Decide per instance whether it references a versioned
  definition or is a frozen copy, and record which. CATIA's PowerCopy/UDF split leaves users
  guessing.
- **Event-driven reactions and order-dependent rules** in the portable layer.
- **Evaluation that depends on a host application version** without that version in the file
  (EKL, Grasshopper plugins).
- **Relying on a constraint solver to reproduce the sender's result** without the explicit
  result to pick the root.

## Open questions

1. Is the recipe layer meant to be **re-evaluated by any consumer** (needs a specified
   language and kernel-free operations) or only by **a named reference evaluator** (needs
   evaluator identity, version and a hash in the data)? The answer decides almost everything
   else.
2. If there is a language, is it a **small pure expression language** (formulas + checks)
   with geometry produced by declared operations, or a **general language** (FeatureScript,
   Python, WASM)? What are its numeric semantics (float64, units, rounding)?
3. Which **geometric operations** are in scope for a kernel-free layer (extrusions of
   parameterized profiles, sweeps along reference curves, arrays on grids), and which are
   explicitly left to evaluators (fillets, booleans on freeform)?
4. How does a parametric object **reference context**: only published reference geometry,
   or also other objects' outputs? If the latter, how are cycles prevented and evaluation
   order defined?
5. What is the **identity model for generated sub-instances** (panels in a facade, studs in a
   wall) that survives re-evaluation and input-list changes?
6. When a definition is revised, what happens to existing instances: **propagate, pin, or
   prompt**? Where is that policy recorded?
7. How are **language and library versions** declared, and what is the deprecation and
   upgrade path? Does an upgrade create a new IFCX layer so the old result stays auditable?
8. What **tolerance** does a re-evaluating consumer use to decide that its result matches
   the stored explicit result, and what does it do on mismatch?
9. Should the standard define a **service signature** compatible with Hypar/ShapeDiver/
   Rhino.Compute-style functions, so existing hosted definitions can publish IFCX-conformant
   parametric types without rewriting their implementation?
10. Where does **design rationale** go? NISTIR 7433 found history without rationale hard to
    edit; is a free-text or structured rationale field per parameter worth standardising?
