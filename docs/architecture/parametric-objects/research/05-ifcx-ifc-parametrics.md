# 05: IFC5/IFCX and past parametric attempts in IFC/openBIM

Key names and rules proposed in this report are superseded by the [spec sketch](../spec-sketch.md).

Research input for an open parametric-object standard built into ifc-lite and aligned with IFCX.
Date of research: 2026-12-03. Sources were read on GitHub and the web.
Claims I could not check against a primary source are marked **(unverified)**.

---

## 1. IFCX / IFC5 as it stands

### 1.1 Repo and status

- Repo: https://github.com/buildingSMART/IFC5-development (245 stars; main at 1a63082, last pushed 2026-09-08).
  README still calls everything "preliminary", "alpha", "educational and testing purposes only".
- Schema source: TypeSpec, `schema/ifcx.tsp`. The header comment is honest about scope:

  > "This is a schema that covers the current example models, it does not cover the full breadth
  > of the envisioned IFC5 schema. In addition, several questions on modularity and extensibility
  > still need to be answered."

- Published component schemas live on ifcx.dev, e.g.
  `https://ifcx.dev/@standards.buildingsmart.org/ifc/core/ifc@v5a.ifcx`,
  `.../core/prop@v5a.ifcx`, `https://ifcx.dev/@openusd.org/usd@v1.ifcx`. These are themselves
  IFCX files whose `data` is empty and whose `schemas` block carries the definitions.
- Reference implementation (MIT viewer + TS core): `src/ifcx-core/composition/compose.ts`,
  `layers/layer-stack.ts`, `schema/schema-validation.ts`.
- Two forward proposals are open drafts:
  - **PR #105 "Post alpha"** (tomvandig, open since 2026-02-19): JSON Schema components, split
    attribute tables (NDJSON/Parquet) in a zip, explicit opinions, OpenAPI + SDKs, delta API.
  - **PR #93 "[WIP] Procedural window frame"** (aothms): the first procedural geometry sketch.
    An open draft that defines 2D profiles only; its author notes that extrusion is not
    implemented yet.

### 1.2 The file shape (alpha)

From `schema/ifcx.tsp`:

```ts
model IfcxNode {
    path: path;
    children?: Record<string | null>;
    inherits?: Record<string | null>;
    attributes?: Record<unknown>;
}
model IfcxHeader { id; ifcxVersion /* "ifcx_alpha" */; dataVersion; author; timestamp; }
model IfcxValueDescription {
    dataType: DataType;            // Real Boolean Integer String DateTime Enum Array Object Reference Blob
    optional?: boolean;
    inherits?: string[];           // schema-to-schema reuse
    quantityKind?: QuantityKind;
    enumRestrictions?; arrayRestrictions?; objectRestrictions?;
}
model IfcxSchema { uri?: string; value: IfcxValueDescription; }
model ImportNode { uri: string; integrity?: string; }
model IfcxFile { header; imports: ImportNode[]; schemas: Record<IfcxSchema>; data: IfcxNode[] }
```

Key properties:

- **Nodes are not entities.** Many `data` entries may share a `path`; composition merges them.
  A path is the logical identifier of a node and is not unique; the composed entity is what you
  get after collecting every node with that path. Alpha is ECS-like but not a pure ECS.
- **Attributes are namespaced components.** Keys are `ns::...` strings that must have a schema:
  `bsi::ifc::class`, `bsi::ifc::prop::FireRating`, `usd::usdgeom::mesh`, `usd::xformop`,
  `nlsfb::class`. The class of an object is just another component:

  ```json
  "bsi::ifc::class": { "code": "IfcWindow",
    "uri": "https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/class/IfcWindow" }
  ```
- **children** maps a local name to a path (`"Body": "<uuid>"`, `"Window": "<uuid>"`).
  Geometry hangs off named children such as `Body`, `Axis`, `Directrix`.
- **inherits** maps a role name to a path (`"windowType": "<type uuid>"`). The Hello Wall
  example models IfcWindowType as an ordinary node; two window occurrences `inherit` it and get
  its `Void`, `Frame`, `Glazing` children and its attributes.
- **imports** pull in other IFCX files (schemas or data layers) by URI, with optional
  `integrity`, which the alpha reference viewer does not check: its fetch layer provider
  fetches the URL with a "TODO: validation, integrity?" comment.

### 1.3 Composition semantics (what the reference code actually does)

`compose.ts` documents three phases:

1. **Federation**: concatenate all layers in layer order.
2. **Flattening**: one pre-composition node per path; "later nodes win over earlier nodes".
3. **Composition**: expand `inherits`, then recursively compose children; "This process resolves
   occurrence vs type level data".

Details that matter for a parametric standard:

- `inherits` is resolved first, then the node's own `children`, then its own `attributes`, so
  **own opinions beat inherited ones** (a direct override).
- An inherit target may be a sub-path (`<class>/a/b`); paths are slash-separated, so a later
  layer can write an opinion on `wallUuid/Window/Frame`, i.e. on an occurrence of a
  type's child. This is the IFCX answer to IfcTypeObject not being able to instantiate child
  parts per occurrence.
- **Attribute values are replaced whole.** `node.attributes.set(attrID, attr)`; no deep merge
  of object-valued attributes. In issue #54 aothms accepts atomicity for meshes ("I think the
  atomicity makes sense, i.e to for example not allow a 'mesh' (point + indices) to be composed
  granularly") but later warns that it "has far stretching consequences" and lists "No or
  optional atomicity in schemas" as an option. tomvandig favours atomic attributes ("big fan of
  atomicity"). aothms also says it is "not really formally decided" whether
  `bsi::ifc::presentation::diffuseColor` and `bsi::ifc::presentation: {diffuseColor}` compose
  the same. https://github.com/buildingSMART/IFC5-development/issues/54
- **`null` deletes children and inherits but not attributes** in the reference code (issue #132,
  open). PR #105 replaces `null` with an explicit `OpinionType { PASS_THROUGH, DELETE, VALUE }`.
  ifc-lite already deletes on `null` for attributes too, in both composers
  (`packages/ifcx/src/tombstones.test.ts`, "null attribute opinions compose as removals
  (#1031)").
- **Schema validation runs on flattened nodes**, before inheritance expansion
  (`LoadIfcxFile` → `Validate(file.schemas, compositionNodes)`). aothms in #44: "Do you apply
  schema constraints before or after composition? You probably need both."
- Layer stack ordering: `IfcxLayerStackBuilder` walks `imports` depth-first; open PRs #148
  ("Federate imports before the layer that imports them") and #145 ("Add nested imports to the
  layer stack once") both change this. Ordering is not settled.

### 1.4 Post-alpha shape (PR #105, not merged)

`schema/ifcx-index-file.tsp` in PR #105:

```ts
enum OpinionType { PASS_THROUGH, DELETE, VALUE }
model AttributeReference { typeID: string; componentIndex: uint32; }
model OpinionatedValue<T> { opinion: OpinionType; name: string; value?: T; }
model IfcxNode {
    path: path;
    children?: OpinionatedValue<path>[];
    inherits?: OpinionatedValue<path>[];
    attributes?: OpinionatedValue<AttributeReference>[];
}
model AttributeTableReference { filename; type: NDJSON | PARQUET; schema: unknown; }
model IfcxIndexFile { header; imports; attributeTables; sections: IfcxDataSection[] }
```

Components become JSON Schema documents identified by `"x-ifc5-id": "examples::ifc5::mycomponent"`.
Attribute values move out of the node graph into homogeneous tables, referenced by
`(typeID, componentIndex)`. Sections carry per-author provenance headers, so one file can hold
multi-author history. PR TODO list: rename "attributes/layers/opinions" toward
"components/files/conflicts", and "Units? Units?".

This matters: a parametric definition would most naturally be **one attribute table**
(`ifcx.param.*.ndjson`) referenced from nodes, so mesh-only consumers never open it.

### 1.5 Geometry today

- Alpha geometry is explicit only: `usd::usdgeom::mesh` (`points`, `faceVertexIndices`, triangles
  in practice), `usd::usdgeom::basiscurves` (`points`), `usd::xformop` (`transform` 4x4),
  `usd::usdgeom::visibility`. Materials via `bsi::ifc::material` + presentation colour/opacity.
- **The one existing "semantic parameters + explicit geometry" case is alignment.** In
  `examples/Linear placement of signals/linear-placement-of-signal.ifcx`, segment nodes carry
  `bsi::ifc::alignmenthorizontalsegment` with `GeometryType: "CLOTHOID"`, `SegmentLength`,
  `StartRadiusOfCurvature`, etc., while 24 other nodes carry `usd::usdgeom::basiscurves`. That is
  the same pattern a parametric standard needs: a declarative definition plus an explicit
  evaluation that a dumb viewer can draw.
- How IFCX represents display geometry is still under discussion. My PR #130 (below, open and
  unmerged) argues for the simplest JSON triangle mesh that maps to both USD and glTF. My own
  reading, not a bSI position: display geometry and parametric geometry are different axes and
  likely need separate decisions, and parametrics is best treated as an optional domain
  extension that need not block core geometry.
- aothms in issue #5 sets the philosophy: "the focus being established here is
  'reliability/explicit first' and especially this approach also allows for embedding
  secondary schemas in the exchange where much richer parametric intent can be encoded."
  https://github.com/buildingSMART/IFC5-development/issues/5
- **PR #93** (aothms) is the first procedural vocabulary: "a sketch of what procedural geometry
  as a supplementary set of properties in addition to the explicit geometry could look like."
  Design notes worth keeping:
  - "2D profile is fully contained in one atomic JSON blob no references … Less references,
    simpler updates."
  - Unions over inheritance hierarchies ("eliminate some unfortunate combinations, e.g.
    IfcPolyline with discontinuities in IfcEdgeCurve … And clears us of duplications such as
    IfcCircleProfileDef - IfcCircle").
  - An explicit wish for parametric type/occurrence: "would be interesting if there could be
    some 'relative references' so that you can define extrusion depth at the occurrence level and
    point to the profile which is inherited (maybe too complex)."
  - It adds `Union` and `ref` to the schema language as a hack, pending JSON Schema.
  Keys: `bsi::ifc::geometry::procedural::composite_profile`, `...::circular_arc`,
  `...::composite_curve`, `...::polyline`, `...::rectangle`.
- **Issue #51 "Schema wishlist"** (aothms): unions are "the main means to create backwards
  compatibility"; tomvandig agrees unions are "an oversight and we should support it" but warns
  "The further we go with the schemas, though, the more we ask of the implementers."

### 1.6 Constraints/rules

Issue #44 (EXPRESS rules and their successors) is the closest the repo gets to parametric
constraints. Airy59 counted 511 WHERE rules, 47 DERIVE, 85 INVERSE in IFC4.3 ADD2 with no IFCX
equivalent. aothms: IFCX is ECS-style so constraints are both intra-component and
cross-component; "IFC5 has children at the exchange specification level, not at a schema level";
much of it "might be better fit for IDS." No decision. There is **no derived-value or formula
mechanism in IFCX today**.

### 1.7 IFCX Not-Use-Cases that a parametric standard touches

The IFC5 development repository publishes "IFCX Not-Use-Cases (NUC)" at
https://github.com/buildingSMART/IFC5-development/blob/main/web/nuc/index.html. The page is
marked as a draft. It says it "presents a set of not-use-cases", each with a problem statement,
an "IFCX Approach", success criteria, IFC/STEP limitations and business scenarios. An
editor's note explains the name: "Use case is an extremely overloaded term", so "anyone can
argue that these are not use cases", and "the focus moves to what these do, not what they're
called". Each NUC describes a capability IFCX is meant to provide, with criteria for a prototype
to pass. It is a draft, not a released feature list. These are the NUCs a parametric standard touches:

- **NUC 9, "Formal assembly type instantiation"**: its IFCX Approach is a typed assembly defined
  once and referenced by every instance, so a type change reaches all instances, and
  manufacturers publishing versioned IFCX type libraries as endpoints. The page notes that
  IfcTypeObject covers single objects only. I add that IfcMappedItem covers geometry only and
  IfcLibraryReference has no live resolution.
- **NUC 2, "Collaboration in a decentralized, low-trust data environment with evolving and
  partial information"**: its IFCX Approach is "IFCX data inheritance (broadcasting)". Its IFC
  limitations note that IFC has "no mechanism for higher order typical objects (types of types)".
- **NUC 4, "Third-party typed domain extensions without schema governance"**.
- **NUC 12, "First-class options without duplication"**. The page says "IFCX does not currently
  provide first-class option semantics" and describes what an option definition would need. My
  addition: parametric variants overlap with this.

---

## 2. My earlier public proposals

- **IFC5-development PR #130** "Minimal Tier-M geometry: a JSON triangle mesh + tier-selective
  loading" (open and unmerged, opened 2026-07-02; my own proposal). `DisplayMesh` = `points` + `faceVertexIndices` (triangles only),
  optional `normals`/`uvs`, plus provenance `derivedFrom`, `sourceHash`, `faceGroups`. A
  `TierResolver` that "by construction a resolver asked only for Tier M never reads another
  tier's table". Explicitly maps to both USD and glTF to avoid "a normative dependency on
  OpenUSD's licensing/standardisation status". Procedural and Brep tiers "proposed separately".
  https://github.com/buildingSMART/IFC5-development/pull/130
- **Issue #125**: XSS in the viewer's validation error rendering (security hygiene, not design).

A public prototype carries the same design:

- **Prototype**: https://github.com/LTplus-AG/IFCX/tree/louistrue-geometry-tiers
  (`docs/geometry-tiers-design.md`). Levels: 3 Procedural (`ifcx.geom.proc.ndjson`,
  `bsi::ifc::geometry::procedural::*` tagged single-key objects), 2 Brep (one node per topology
  primitive, relative path refs `<../Edge_3>`), 1 Mesh, 2b external refs (`format`, `uri`,
  `integrity`). Rules it states:
  - "Source-of-truth rule: **the highest level present wins** (procedural > brep > mesh). Lower
    levels may be derived/cached."
  - Cache validation via `sourceHash` = "RFC 8785-style canonicalized SHA-256 of the
    source-level record (`sha256-<hex>`)", plus `derivedFrom` and `tolerance`.
  - Derived (boolean-output) faces get provenance names "explicitly **not** guaranteed stable
    across kernels".
  - Advanced Brep "is **not** positioned as a primary exchange path … Where a shape can be
    expressed procedurally, that is the exchange path."
  - `examples/Parametric Edge Feature/`: a `bsi::ifc::geometry::feature::fillet_edge` with
    `"Edge": "</…/Edge_3>"` as a path operand; "a viewer with no parametric support renders
    the cube unchanged; the fillet feature is simply inert data it ignores." It says the
    vocabulary is illustrative, "not a parametrics spec".
  - Example procedural record:

    ```json
    {"bsi::ifc::geometry::procedural::extruded_area_solid":{
      "SweptArea":{"bsi::ifc::geometry::procedural::rectangle":{
        "position":{"Location":[2.5,0.15]},"Width":5,"Height":0.3}},
      "ExtrudedDirection":[0,0,1],"Depth":3}}
    ```
  - The design doc cites "the bSI Technical Roadmap (p.14)" for the three geometry levels. I
    could not locate that page publicly **(unverified)**.

`LTplus-AG/ifc-lite` itself also touches this (IFCX composition, tombstones, opinion retention in
`packages/ifcx/src/`).

**Consistency summary.** My stated line: tiers, not either/or; display mesh always
present or derivable; procedural is the authoring source of truth; caches carry `sourceHash`;
parametric features are optional layers that degrade to inert data; reuse PR #93 vocabulary;
no USD runtime dependency; no exact-CAD maths in IFCX. A parametric-object standard is the
natural "Tier P+" on top of this: object-level parameters and rules that *generate* Tier P
records, which in turn derive Tier M.

---

## 3. Parametrics already in IFC (2x–4.3)

IFC has always carried "light parametrics": declarative shapes driven by a few numbers, with no
rules connecting the numbers. Inventory, with what each teaches.

### 3.1 Parameterised profiles and swept solids

- `IfcParameterizedProfileDef` and subtypes (Rectangle, RoundedRectangle, RectangleHollow,
  Circle, CircleHollow, Ellipse, I, AsymmetricI, L, U, C, T, Z, Trapezium). Source:
  https://github.com/buildingSMART/IFC4.3.x-development/blob/ifc4.3-main/docs/schemas/resource/IfcProfileResource/Entities/IfcParameterizedProfileDef.md
  Lessons straight from the spec text:
  - Origin convention changed between versions: "IFC2x3 CHANGE All profile origins are now in
    the center of the bounding box." A standard must fix its frame conventions on day one.
  - Optional parameters are underdetermined: "If these parameters are left unspecified,
    receiving systems may retrieve values for them by external reference …, or estimate them,
    or simply assume zero values." Ambiguous defaults are the main interop failure mode.
  - IFC4 changed radius params to `IfcNonNegativeLengthMeasure` "to explicitly specify zero
    radius"; distinguish "absent" from "zero".
- `IfcDerivedProfileDef` (profile + 2D operator), `IfcMirroredProfileDef`,
  `IfcCompositeProfileDef`, `IfcArbitraryProfileDefWithVoids`.
- `IfcExtrudedAreaSolid`, `IfcRevolvedAreaSolid`, `IfcSweptDiskSolid`, `IfcSurfaceCurveSweptAreaSolid`,
  `IfcFixedReferenceSweptAreaSolid`, IFC4.3 `IfcSectionedSolidHorizontal` / `IfcSectionedSurface`
  (cross-sections along an alignment), `IfcExtrudedAreaSolidTapered`.
- CSG: `IfcBooleanResult`, `IfcBooleanClippingResult`, `IfcHalfSpaceSolid`,
  `IfcPolygonalBoundedHalfSpace`, `IfcCsgPrimitive3D` (block, cylinder, cone, sphere, pyramid).
  Openings via `IfcRelVoidsElement` + `IfcOpeningElement` are a late-bound boolean evaluated by
  the receiver.

All of this is evaluated geometry *inputs*, not parameters. Nothing says "Depth = storey height
− 0.2". That is exactly the Tier P level in my tiers design.

### 3.2 Type/occurrence and mapped geometry

- `IfcTypeObject` / `IfcTypeProduct.RepresentationMaps` + `IfcMappedItem` (with
  `IfcCartesianTransformationOperator3D`) = geometry defined once, placed many times.
- Property inheritance and override between type and occurrence is described in prose only,
  not as a formal schema rule, so tools implement it inconsistently. Types cover single objects,
  not assemblies.
- `IfcElementAssembly` aggregates parts via `IfcRelAggregates` but has no type-level template
  that instantiates parts per occurrence.
- IFCX fixes the structural part (inherits + children + path overrides). It does not fix the
  parametric part: an occurrence cannot say "use the type's geometry, but with Width = 1.2".
  With whole-value attribute replacement, it can only replace the entire geometry attribute.

### 3.3 "Standard case" and usage entities: implicit parametrics

- `IfcMaterialLayerSetUsage` (`LayerSetDirection`, `DirectionSense`, `OffsetFromReferenceLine`,
  `ReferenceExtent`) and `IfcMaterialProfileSetUsage`(`Tapering`): a wall is axis + layer set +
  height, and a receiver *can* rebuild the body from that. IFC4 had `IfcWallStandardCase`,
  `IfcSlabStandardCase` etc. to flag that the body is consistent with the layer usage. IFC 4.3
  lists the StandardCase subtypes as deprecated
  (https://github.com/buildingSMART/IFC4.3.x-development/blob/ifc4.3-main/reference_schemas/deprecated_entities_Ifc4.0.2.2.json).
  The lesson: "parametric by convention" (body must agree with the layer set) was never checkable
  and tools drifted.
- Door/window shape parameters: `IfcDoorLiningProperties`, `IfcDoorPanelProperties`,
  `IfcWindowLiningProperties`, `IfcWindowPanelProperties` plus `OperationType` /
  `PartitioningType`. These were designed so a receiver could regenerate a standard door from
  parameters (**unverified** wording). In practice almost all
  exporters ship explicit bodies and fill these sets inconsistently **(unverified, practitioner
  knowledge)**.
- Stairs: `IfcStairFlight` `NumberOfRisers`, `NumberOfTreads`, `RiserHeight`, `TreadLength`.
  Same story: parameters as metadata next to explicit geometry, no binding.

### 3.4 IFC4.3 alignment: the one place parameters and geometry are both normative

Alignment has a "business logic" layer (`IfcAlignmentHorizontalSegment` with
`PredefinedType`, `StartRadiusOfCurvature`, `SegmentLength`…) and a geometry layer
(`IfcCompositeCurve` / `IfcGradientCurve` / `IfcSegmentedReferenceCurve` with `IfcCurveSegment`
and parent curves such as `IfcClothoid`, `IfcPolynomialCurve`). Both are exported and must agree;
the bSI validation service checks consistency between them (**unverified** that it checks every
segment type). IFCX alpha copies this: `bsi::ifc::alignmenthorizontalsegment` +
`usd::usdgeom::basiscurves`. Lesson: dual representation works when (a) the evaluation is
deterministic and specified, and (b) a validator checks agreement.

### 3.5 Constraint resource: the formal attempt that nobody evaluates

- `IfcConstraint` (abstract: `Name`, `ConstraintGrade` HARD/SOFT/ADVISORY, `ConstraintSource`,
  `CreatingActor`), `IfcObjective` (`BenchmarkValues`, `LogicalAggregator`, `ObjectiveQualifier`),
  `IfcMetric` (`Benchmark` e.g. `LESSTHANOREQUALTO`, `DataValue`, `ReferencePath`). Associated to
  objects via `IfcRelAssociatesConstraint` or to properties via
  `IfcResourceConstraintRelationship`.
- `IfcReference` (IFC4) is a path language into the instance graph: `TypeIdentifier`,
  `AttributeIdentifier`, `InstanceName`, `ListPositions`, `InnerReference`. Spec example: a
  chained reference to "a core layer thickness" through `HasAssociations` →
  `RelatingMaterial` → `MaterialLayers` → `InstanceName: Core`.
  https://github.com/buildingSMART/IFC4.3.x-development/blob/ifc4.3-main/docs/schemas/resource/IfcConstraintResource/Entities/IfcReference.md
- These express *checks* (weight ≤ 21), not *drivers*. There is no evaluation semantics for
  re-solving geometry. Adoption is close to zero in exported files **(unverified, but no tool I
  know writes them)**. An IfcOpenShell maintainer has said IFC is unlikely to define parametric
  rules beyond "standard case" scenarios
  (https://github.com/IfcOpenShell/IfcOpenShell/discussions/4394; **unverified** wording).
- `IfcReference`'s idea survives well in IFCX: a path is already the address. A parameter
  binding in the new standard is "attribute key at path", e.g. `</wall/Body>` +
  `bsi::ifc::geometry::procedural::extruded_area_solid.Depth`.

### 3.6 Property dependencies and formulas

- `IfcPropertyDependencyRelationship` (`DependingProperty`, `DependantProperty`,
  `Expression: IfcText`). The spec admits it is descriptive only:

  > "it is not possible through the current IFC model for the value of the related property to
  > be actually derived from the value of the relating property. The determination of value
  > according to the dependency is required to be performed by an application that can then use
  > the Expression attribute to flag the form of the dependency."

  https://github.com/buildingSMART/IFC4.3.x-development/blob/ifc4.3-main/docs/schemas/resource/IfcPropertyResource/Entities/IfcPropertyDependencyRelationship.md
- `IfcAppliedValue` (cost resource) is a real expression tree: `Components` + `ArithmeticOperator`
  (ADD, DIVIDE, MULTIPLY, SUBTRACT), with `AppliedValue` as a value, measure-with-unit or
  reference. It is the only arithmetic IFC evaluates, and it is restricted to cost.
- `IfcPropertyTableValue` (`DefiningValues`, `DefinedValues`, `Expression`,
  `CurveInterpolation`) = lookup tables, e.g. pump curves.
- `IfcPropertyEnumeratedValue` + `IfcPropertyEnumeration` = closed option lists; with
  `IfcPropertyBoundedValue` (`UpperBoundValue`, `LowerBoundValue`, `SetPointValue`) these are the
  domain declarations a parameter needs (range, enum, default).

Lesson: IFC has every *noun* a parametric schema needs (parameter, domain, dependency, table,
constraint, reference path) but **no executable semantics**, so every one of them is ignorable
and ignored.

### 3.7 Research attempts at "parametric IFC"

- Ji, Borrmann, Beetz, Obergrießer, "Exchange of Parametric Bridge Models Using a Neutral Data
  Format", *J. Comput. Civ. Eng.* 27(6), 2013, pp. 593–606, DOI 10.1061/(ASCE)CP.1943-5487.0000286.
  Extended IFC-Bridge with design parameters and 2D sketch constraints (geometric and
  dimensional); demonstrated transfer between two parametric systems and to analysis.
  https://doi.org/10.1061/(ASCE)CP.1943-5487.0000286
  Not adopted into IFC4.3 Bridge, which stayed explicit **(unverified as to why)**.
- Lee, Sacks, Eastman, "Specifying parametric building object behavior (BOB) for a building
  information modeling system", *Automation in Construction* 15(6), 2006, pp. 758–776,
  DOI 10.1016/j.autcon.2005.09.009 (https://doi.org/10.1016/j.autcon.2005.09.009). Argues
  object behaviour (rules, constraints) is the core of parametric BIM and is not representable
  in IFC.
- Sacks, Eastman, Lee, "Parametric 3D modeling in building construction with examples from
  precast concrete", *Automation in Construction* 13(3), 2004, pp. 291–312,
  DOI 10.1016/S0926-5805(03)00043-8 (https://doi.org/10.1016/S0926-5805(03)00043-8).
- A TUM paper (https://mediatum.ub.tum.de/doc/1749096/1749096.pdf; I have not read the full
  text, so this is **unverified**) says "parametric data is lost in the exchange process,
  making the exchanged model static" and that export modules make little use of advanced IFC
  features; it proposes post-hoc enrichment of design logic.
- STEP did this before IFC: ISO 10303-108 (parameterization and constraints for explicit
  geometric models), -111 (elements for the procedural modelling of solid shapes, i.e. design
  features), -55 (procedural and hybrid representation, i.e. construction history). NIST IR 7433
  tested them together (https://nvlpubs.nist.gov/nistpubs/Legacy/IR/nistir7433.pdf). Their
  uptake in mechanical CAD exchange is minimal; aothms (#5) on automotive: vendors "more or less
  gave up on vendor neutral exchange between modelling kernels and settled on point to point
  translators" (his impression, not data).

The repeated pattern: research schemas could carry sketches + constraints, but receivers needed
a full solver with matching semantics, so nothing shipped. The surviving form is
"declarative, explicit-first, with a few named parameters".

### 3.8 Data dictionaries: bSDD, ISO 23386 / 23387

- ISO 23386 (property definition methodology) and ISO 23387 (data templates) define *properties*
  and group them per product type; bSDD is the hosted dictionary. No geometry.
- bSDD has **dynamic properties** from ISO 23386 §5.3.29: `IsDynamic` and
  `DynamicParameterPropertyCodes`. bSDD's own docs:

  > "the value of a dynamic property is dependent on the values of properties specified in
  > `DynamicParameterPropertyCodes`. There is no field in bSDD to define the exact equation of the
  > formula in a machine-interpretable form."
  > "⚠️ This feature comes from the ISO standard but is rarely supported by software
  > implementation. Consider avoiding Dynamic Properties."

  https://github.com/buildingSMART/bSDD/blob/master/Documentation/bSDD%20JSON%20import%20model.md
  Same lesson as `IfcPropertyDependencyRelationship`: a dependency without a formula is
  ignored.
- bSDD gives what a parametric standard should *reuse*: stable URIs for parameter meaning,
  units/dimension (`Dimension` as ISO 80000 exponents), allowed values, min/max.
- IFCX already points classes and materials at bSDD URIs (`bsi::ifc::class.uri`), so parameter
  definitions can carry a `uri` to a bSDD property the same way.

### 3.9 ETIM MC (Modelling Classes), in depth

Source: ETIM Modelling Classification Guidelines 2.0 (published 2025-12-09),
https://www.etim-international.com/wp-content/uploads/2026/01/ETIM-Modelling-Class-Guidelines-2.0.pdf
(read in full).

**What it is.** An extension of the ETIM product classification (EC classes, used for
electrical/HVAC/plumbing product data across European wholesale) that "describe product geometry
using parametric features and 2D reference drawings". Each MC has:

| Element | Guideline text |
|---|---|
| ID | "unique class code (e.g. MC000038) for version control and traceability" |
| Parametric dimensions | "length, width, height, and diameter are defined as features" |
| Reference drawing | "A standardized 2D drawing illustrates how dimensions relate to geometry" |
| Connection features | threads, flanges etc. via Connection Type classes (CT) and PortCodes |
| Engineering features | flow rate, load capacity |
| Variants | "A single Product Class may be represented by multiple MCs to account for geometric variants (e.g., rectangular vs. circular)" |

Count: an ETIM UK slide deck from 2019 says MC "Started as ETIM NL project for 360 'most
modelled' products"
(https://www.etim-uk-and-ie.org/wp-content/uploads/2019/12/ETIM-International-2019-12-02-ETIM-UK-BIM.pdf);
a CADENAS article says 105+. In bSDD, the dictionary
`https://identifier.buildingsmart.org/uri/etim/etim-mc/2025` (ETIM Modelling Classes 2025) has
status Preview and 586 entries across all class types, including connection types and groups
(bSDD API, checked 2026-12-04). MCs are "linked to IFC 4.3" per vendor/ETIM web pages.

**How a parameter is named: drawing codes.** Table 21: `Xn`/`Yn`/`Zn` (distance parallel to
axis), `XYn/XZn/YZn` (inclined), `ISX/ISY/ISZ` (installation space), `FSX/FSY/FSZ` (functional
space), `IOX…`/`FOX…` (offsets of those spaces), `An` angle, `Dn` diameter, `Rn` radius, `Sn`
thickness, `CA` coordinate, `DV` direction vector, `CTn` connection type. Optional features are
shown in parentheses on the drawing, e.g. `(X1)`.

**Frame.** "right-hand rule … X-axis: Positive direction points to the right; Y-axis: Positive
direction points away from the viewer; Z-axis: Positive direction points upwards." Origin rules:
"Asymmetrical objects: Place the origin at the bottom-left corner of the front view";
"Symmetrical objects: Centre the origin"; "Surface-mounted objects: Set the origin where the
object meets the mounting surface". Static: "All models use a fixed global XYZ system …; no
transformations are applied."

**Ports.** `PortCode` numeric ids; each port gets `CAn(+100, +50, -30)` (mm, relative to MC
origin) and `DVn(0, 0, +1)` direction. "Coordinates must only be used for positioning
connections."

**Units.** "All dimensional and geometric features and Coordinates … must define values in
millimetres (mm) and inches (in). Angular features must use degrees."

**Rules / logic.** A Matrix (M) feature type: "key-value sets enabling representation of complex
logic or lookup tables … utilizing a 'IF x THEN y' approach".

**Space envelopes.** Installation space and functional space (with offsets) are first-class:
clearance zones for maintenance/operation, which clash detection needs.

**Explicit limitations (Table 2):** low LOD ("schematic, not manufacturing-level"; "supports
integration around LOD 200"); "No brand-specific geometry"; "No modular assembly logic … cannot
have references to components that have a specific MC"; rigid flexible parts; "Redundant
dimensional features between EC and MC". And: "MCs do not inherit or rely on EC geometry."

**Exchange.** ETIM xChange (JSON schema) and the ETIM API carry MC metadata, features, values,
drawings. Manufacturers fill MC feature values per article; a generic object (CADENAS, 2BA's
Uniform Objects Library in NL) turns them into a manufacturer-specific BIM object.
https://www.2ba.nl/en/?p=672

**The critical gap.** The geometry *meaning* of a parameter lives in a **2D drawing for humans**.
There is no machine-readable generator: each tool vendor hand-builds a template per MC that
interprets `X1`, `D2` against the drawing. ETIM MC standardises the **parameter interface**
(names, units, frame, ports, spaces) and leaves the **geometry function** to implementers. That
is the inverse of IFC (geometry standardised, parameters absent).

**Fit with an IFCX parametric standard.** ETIM MC is close to an ideal *catalogue input*: a
manufacturer article = MC id + feature values. A parametric definition published for `MC000038`
that maps `X1, Y1, Z1, D1, CA1, DV1` to Tier P procedural records would make ETIM data render
anywhere. The standard should let a parameter declare an ETIM feature code / bSDD URI as its
meaning, adopt the MC frame and port model as an option, and keep installation/functional space
as named child volumes. ISO 16757 (VDI 3805 lineage) took the opposite route: it standardises
CSG-from-primitives parametric geometry for building-services catalogues, because "Building
services products can have millions of variant dimensions. To avoid the exchange of millions of
geometries, a parametric model is introduced." (ISO 16757-2:2016 abstract, https://committee.iso.org/standard/62080.html).
It is a closer precedent for "parametric geometry as data" than anything in IFC, compared in its own
report, [research 08](08-iso-16757-vdi-3805.md).

---

## 4. What IFCX imposes and enables for a parametric object standard

### 4.1 Can a parametric definition be an IFCX component? Yes.

This is the third-party namespace case: a third party defines a namespace, attaches typed
attributes, tools that don't know it ignore it. Concretely (alpha form):

```json
{
  "imports": [
    { "uri": "https://ifcx.dev/@standards.buildingsmart.org/ifc/core/ifc@v5a.ifcx" },
    { "uri": "https://ifcx.dev/@ifc-lite.org/param@v0.1.ifcx", "integrity": "sha256-…" }
  ],
  "data": [
    { "path": "window-type-uuid",
      "attributes": {
        "bsi::ifc::class": { "code": "IfcWindow", "uri": "…/IfcWindow" },
        "param::definition": { "ref": "https://…/defs/casement@1.2.0", "integrity": "sha256-…" },
        "param::value::Width":  1.2,
        "param::value::Height": 1.5
      },
      "children": { "Body": "window-type-body-uuid" } },
    { "path": "window-type-body-uuid",
      "attributes": {
        "bsi::ifc::geometry::procedural::extruded_area_solid": { "…": "Tier P, derived" },
        "usd::usdgeom::mesh": { "points": [], "faceVertexIndices": [] },
        "param::derived": { "sourceHash": "sha256-…", "definition": "casement@1.2.0",
                            "evaluator": "ifc-lite/…", "tolerance": 0.0005 }
      } }
  ]
}
```

(Names are illustrative, not a proposal.) Properties this relies on, each grounded above:

- A dumb viewer composes the tree, finds `usd::usdgeom::mesh` on `Body`, and draws it; it
  does nothing with `param::*` keys. **But** the reference `Validate` throws on any attribute
  key with no schema in the federated `schemas` (`Missing schema "${schemaID}" referenced by
  …`, `src/ifcx-core/schema/schema-validation.ts`), and `IfcxLayerStack` always validates (#133).
  So "unknown namespaces are ignored" is not what the reference code does: the param
  schema must be published at a resolvable import URI, or the file fails to load in the bSI
  viewer.
- The cache-alongside pattern is already precedent in IFCX (alignment segments + basiscurves)
  and in my tiers prototype (`derivedFrom`, `sourceHash`, "highest level present wins").
- Post-alpha, the definition and values become their own attribute tables, so mesh-only
  consumers never read them (PR #130's tier-selective loading).

### 4.2 Mapping `inherits` and layers to type / instance / override

| Parametric concept | IFCX mechanism | Notes |
|---|---|---|
| Parametric definition (the "family") | A node, or an external IFCX file referenced by `imports` | Versioned URI + `integrity`. The draft NUC page describes manufacturer type-library endpoints (NUC 9). |
| Type (definition + chosen values) | Node with parameter values that occurrences `inherits` | Hello Wall's `windowType` pattern. |
| Instance | Node that `inherits` the type and has its own placement | Own attributes beat inherited ones. |
| Instance override of one parameter | Own attribute `param::value::Width` on the instance | Works **only if each parameter is its own attribute key**, because attribute values replace whole (#54). A single `param::values: {…}` object would force restating all values. |
| Override of a sub-part of one instance | Opinion at `instance/Frame` path | IFCX-native; IFC cannot do this. |
| Another party changes a parameter | A later layer with an opinion on the same path/key | Provenance per layer; ifc-lite already retains per-layer opinions (`packages/ifcx/src/opinions.ts`). |
| Reset to type value | `null` (alpha, ifc-lite) / `DELETE` opinion (post-alpha) on the instance key | Reference code does not delete attributes on `null` yet (#132). |
| Variants / options | Separate layers or future IFCX option sets | Options are unsolved in IFCX; the parametric standard should not invent option semantics. |

The hard problem is the **derived cache under inheritance**. If the type carries an evaluated
`Body` mesh and an instance overrides `Width`, composition still hands the instance the type's
`Body` child, which is now stale. Options:

1. The instance gets its own `Body` child (own `children` entry wins over inherited one), written
   by whichever tool changed the parameter. Simple, matches #54's "closest wins" behaviour.
2. `sourceHash` on the cache = hash of (definition id + resolved parameter values). A consumer
   that can evaluate checks it and re-derives; one that can't draws the stale mesh and may flag
   it. This is my tiers prototype's `sourceHash` generalised from "source record" to "resolved inputs".
3. Parameters only at type level (IFC's model); instances only place. Loses the main benefit.

Option 1 + 2 together is the only one that keeps dumb viewers correct. It implies a rule:
**whoever writes a parameter opinion must also write the regenerated cache in the same layer**,
or the cache is marked stale. A layer from a tool without an evaluator (e.g. a client "opinion
layer") that changes a parameter produces stale geometry by construction. The
standard must say what a viewer does then.

### 4.3 Other constraints IFCX imposes

- **No expressions in the schema language.** IfcxValueDescription has types, enums, ranges
  (`arrayRestrictions.min/max` only for arrays), `quantityKind`. No numeric min/max on scalars,
  no unions (except PR #93's hack), no `ref`. Post-alpha moves to JSON Schema, which gives
  `minimum`, `oneOf`, `$ref`. Parameter domains should be expressed in JSON Schema terms so they
  survive the move.
- **Units are unresolved** ("Units? Units?" in PR #105; "Units will be documented later" in the
  FAQ). `quantityKind` exists (`Length`, `Area`, …). Examples use metres. A parametric standard
  must state SI base units per quantity kind and not wait.
- **Path syntax.** Alpha pattern `</[A-Za-z0-9_/.:]+>`; post-alpha requires a leading UUID
  segment. My tiers prototype uses `"<../Edge_3>"` relative references; the reference code does not
  resolve relative refs during composition. Parameter bindings that point at paths need to pick
  one syntax and say when it is resolved (pre- or post-composition).
- **Identity of generated parts.** Paths are identity for occurrences; re-parenting may
  change identity (my reading; identity rules are not settled publicly). Generated children (e.g. `Mullion_3` from a count parameter) need
  deterministic names so other layers can attach data and survive regeneration. My tiers
  prototype already says derived names are "not guaranteed stable across kernels"; the same caveat applies
  to generated sub-objects when parameter changes alter the count.
- **Import order in the layer stack is still under review** (open PRs #145 and #148). Parameter
  resolution should not depend on import order.
- **USD naming in geometry keys may change**: my PR #130 proposes a mesh that maps to both USD
  and glTF without a normative OpenUSD dependency. A parametric schema is safer referencing
  Tier M through whatever key the standard settles on than building `usd::` into itself.

---

## Keep

- **Explicit-first, parametric-as-supplement.** aothms (#5, PR #93), PR #130 and my tiers
  prototype all agree: explicit display geometry is always present or derivable; parametric intent
  is an optional, ignorable layer.
- **One namespace, one import URI, `integrity` hash.** The third-party namespace case. Definitions are
  versioned documents referenced by URI + hash, like ifcx.dev schemas.
- **Each parameter value as its own attribute key**, so instance overrides compose with the
  existing whole-value replacement rule.
- **`inherits` for type → instance, path opinions for sub-part overrides, layers for
  multi-party edits.** No new composition machinery.
- **Cache provenance on derived geometry**: `derivedFrom`, definition id+version, evaluator id,
  `tolerance`, `sourceHash` over canonical (RFC 8785) resolved inputs. From my PR #130 and
  tiers doc.
- **Generate Tier P, not meshes.** A parametric definition's output should be procedural
  records from which Tier M is derived: profiles from PR #93, and solids such as
  `extruded_area_solid` from the tier vocabulary, since #93 has no solids yet.
- **Atomic, reference-free profile blobs and unions over deep inheritance** (PR #93).
- **ETIM MC's interface ideas**: fixed right-handed Z-up frame and origin rules, numbered ports
  with position + direction, installation/functional space envelopes, parameter codes tied to a
  dictionary entry, metric+imperial at data level only.
- **bSDD URIs for parameter meaning** (and ETIM feature codes), with ISO 80000 `Dimension`.
- **`IfcReference`'s path idea**, re-expressed as IFCX path + attribute key.
- **Alignment's dual representation** as the precedent: parameters + explicit geometry, and a
  validator that checks they agree.

## Avoid

- **Descriptive-only dependencies.** `IfcPropertyDependencyRelationship.Expression` (free text)
  and bSDD `IsDynamic` without a formula are both documented as unimplemented. If a parameter
  depends on another, the formula must be machine-evaluable and specified, or leave it out.
- **Constraint-solver exchange.** Sketch constraints and history features (Ji et al. 2013, STEP
  Parts 108/111) need matching solvers on both ends; none got traction. Prefer forward-only
  evaluation (inputs → outputs, no solving), deterministic and total.
- **Ambiguous defaults.** IfcParameterizedProfileDef's "estimate them, or simply assume zero
  values" is the anti-pattern. Every parameter needs a declared default or must be required;
  distinguish absent from zero.
- **Frame conventions that change between versions** (IFC2x3 profile origin change).
- **A single object-valued "all parameters" attribute.** It breaks per-parameter overrides
  under whole-value composition.
- **Parameters that only make sense with a human drawing** (ETIM MC's gap). The geometry
  function must be part of the published definition.
- **Defining exact-CAD maths or a USD runtime dependency.** PR #130 avoids a normative
  dependency on OpenUSD's licensing/standardisation status (ISO referenceability).
- **Depending on unsettled IFCX details**: `null` vs `DELETE`, import order, path regex, USD key
  names. One small adapter in ifc-lite can hold them.
- **Inventing option/variant semantics.** That belongs to IFCX options work.
- **"Parametric by convention" without a check** (layer-set usage vs body). If the cache can
  disagree with the definition, the check has to ship with it.

## Open questions

1. **Where does evaluation live?** A declarative operator vocabulary (PR #93-style ops plus
   arithmetic), a sandboxed expression language, or a WASM/JS module referenced by hash? The
   first is safest and most portable; the last is most expressive and needs a security model
   (I filed #125 on viewer XSS; executable definitions are a bigger surface).
2. **Is the evaluator normative?** If two evaluators disagree on a derived mesh within tolerance,
   which wins? Is the `sourceHash` over inputs enough, or does the standard need conformance
   fixtures (input → expected Tier P record)?
3. **Stale cache policy.** When a layer changes a parameter without regenerating geometry, should
   a viewer draw the stale mesh, hide it, or flag it? Who is allowed to write the cache?
4. **Parameter key shape.** One attribute per parameter (`ns::value::Width`) composes cleanly
   today; post-alpha components are JSON Schema objects with explicit names. Will post-alpha
   support per-field opinions inside a component, or stay whole-value?
5. **Type-level vs instance-level geometry.** Does an instance with overrides always get its own
   `Body` child, or may it share the type's when values are equal (hash equality)?
6. **Generated sub-object identity.** How are names of generated children (mullions, panels)
   derived so that data attached by other layers survives regeneration and count changes?
7. **ETIM MC alignment.** Adopt the MC frame/origin/port/space model as the default, or as a
   profile? Publish reference definitions for high-volume MCs to show ETIM data rendering?
8. **Relationship to the geometry tiers and PR #130.** Present this as "Tier P+ (object
   parameters)" on top of my tiers, or as a separate namespace? Framing it as an optional
   domain extension avoids blocking core geometry.
9. **Units.** Fix SI per `quantityKind` in the standard now, or wait for IFCX units?
10. **Constraints vs checks.** Should range/enum/relational constraints (IfcMetric-like) be
    validation only (IDS territory per aothms in #44), or also clamp/drive evaluation?
11. **Where do definitions get published?** ifcx.dev-style namespace (`@ifc-lite.org/…`), bSDD,
    or manufacturer endpoints? Who governs versions?
12. **The roadmap citation.** My tiers doc cites "bSI Technical Roadmap (p.14)" for the
    three levels. The page and wording are not confirmed, so the citation is not yet usable as an
    argument in bSI fora.
