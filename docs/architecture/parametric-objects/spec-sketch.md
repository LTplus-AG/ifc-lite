# ifcx-param spec sketch

Status: draft data shapes after hillclimb round 1. Names will change; the normative spec is
written in M0. The sketch shows that the ADRs fit together on one example.

## Notation: literal or expression

A definition document is canonical JSON. Every field holds either a typed literal or an
expression AST node, never a bare string that could be both
([ADR 0004](adr/0004-expression-language.md)).

| Stored form | Meaning |
|---|---|
| `{"q": "900", "u": "mm"}` | quantity literal; `q` is an exact decimal string ([ADR 0005](adr/0005-units-in-type-system.md)) |
| `2`, `true`, `"text"` | integer, boolean, string literals (strings NFC, code-point semantics) |
| `{"enum": "Opening", "member": "left"}` | enum literal |
| `{"ref": …}`, `{"call": …}`, `{"op": …}` | expression AST node (see [AST fragment](#one-real-ast-fragment)) |

For readability this sketch writes expression fields as text with a leading `=`, for
example `"= width - 2 * frameWidth"`. That text is a view: the file stores the AST.
Literal-only fields: `default`, `range`, `step`, `max`, table cells, `values` in `flex`.
Expression fields: `expr`, `when`, `count`, `key`, `on`, datum `by`, op arguments,
`values` in `use`, `properties`.

A definition has these top-level members, all shown below: header fields, `enums`,
`inputs`, `context`, `tables`, `derived`, `checks`, `datums`, `representations`,
`interface`, `properties`, `migrations`, `flex`.

## Worked example: a casement window

Object frame ([ADR 0011](adr/0011-object-interface-anchors-ports-voids.md)): right-handed,
Z up, X along the width, Y from the exterior face of the host towards the interior,
origin at the bottom-left of the opening on the host's exterior face. Viewed from the
exterior, +X is to the right. `opening: left` means hinges on the left as seen from the
exterior (own convention, to be checked against EN 12519 before M2).

```jsonc
{
  "id": "example.org/windows/casement", "key": "exampleorg-casement",
  "version": "2.0.0", "language": "ifcx-param/1.0",
  "class": "IfcWindow", "predefinedType": "WINDOW",
  "licence": { "spdx": "Apache-2.0", "outputGrant": "ifcx-param-output-1.0" },

  "enums": { "Opening": ["left", "right", "fixed"] },

  "inputs": {
    "width":  { "type": "length", "default": {"q":"900","u":"mm"},
                "range": [{"q":"400","u":"mm"}, {"q":"1800","u":"mm"}], "step": {"q":"10","u":"mm"},
                "label": {"en": "Width", "de": "Breite"}, "schedulable": true,
                "uri": "https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/prop/Width",
                "ui": { "group": "dimensions", "order": 1 } },
    "height": { "type": "length", "default": {"q":"1200","u":"mm"},
                "range": [{"q":"400","u":"mm"}, {"q":"2400","u":"mm"}], "step": {"q":"10","u":"mm"},
                "label": {"en": "Height"}, "schedulable": true,
                "uri": "https://identifier.buildingsmart.org/uri/buildingsmart/ifc/4.3/prop/Height" },
    "frameDepth":   { "type": "length", "default": {"q":"70","u":"mm"}, "label": {"en": "Frame depth"} },
    "frameWidth":   { "type": "length", "default": {"q":"60","u":"mm"}, "label": {"en": "Frame width"} },
    "mullionWidth": { "type": "length", "default": {"q":"80","u":"mm"}, "label": {"en": "Mullion width"},
                      "ui": { "visible": "= width > 1200 mm" } },
    "opening":  { "type": {"enum": "Opening"}, "default": {"enum":"Opening","member":"left"},
                  "scope": "instance", "label": {"en": "Hinge side"} },
    "frameMaterial":   { "type": "material", "default": {"uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/WOOD"} },
    "glazingMaterial": { "type": "material", "default": {"uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/GLASS"} },
    "handle": { "type": { "slot": { "class": "IfcDiscreteAccessory",
                                    "requires": { "inputs": { "projection": "length" } } } },
                "default": { "definition": "example.org/hardware/lever-handle@1.0.0", "digest": "sha256-…" } }
  },

  "context": {
    "host": { "from": "parent", "class": ["IfcWall"], "required": true,
              "provides": { "thickness": { "type": "length",
                            "from": { "output": "thickness", "attribute": "bsi::ifc::prop::Width" } } } },
    "cut":  { "kind": "viewCut", "provides": { "height": { "type": "length" } } }
  },

  "tables": { "standard": { "columns": ["width", "height"], "mustMatchRow": false,
                "rows": { "W09H12": [{"q":"900","u":"mm"},  {"q":"1200","u":"mm"}],
                          "W15H12": [{"q":"1500","u":"mm"}, {"q":"1200","u":"mm"}] } } },

  "derived": {
    "sashes":     { "type": "integer", "expr": "= if(width > 1200 mm, 2, 1)" },
    "sashWidth":  { "type": "length",  "expr": "= (width - 2 * frameWidth - (sashes - 1) * mullionWidth) / sashes" },
    "inset":      { "type": "length",  "expr": "= (host.thickness - frameDepth) / 2" }
  },

  "checks": {
    "fitsHost": { "expr": "= frameDepth <= host.thickness", "severity": "error",
                  "message": {"en": "Frame deeper than wall"} },
    "sashMin":  { "expr": "= sashWidth >= 300 mm", "severity": "warning",
                  "message": {"en": "Sash narrower than 300 mm"} }
  },

  "datums": {
    "left":   { "plane": "x", "at": {"q":"0","u":"m"} },
    "right":  { "offset": "left",   "by": "= width" },
    "bottom": { "plane": "z", "at": {"q":"0","u":"m"} },
    "top":    { "offset": "bottom", "by": "= height" },
    "face":   { "plane": "y", "at": {"q":"0","u":"m"} },
    "front":  { "offset": "face",  "by": "= inset" },
    "back":   { "offset": "front", "by": "= frameDepth" },
    "inL":    { "offset": "left",   "by": "= frameWidth" },
    "inR":    { "offset": "right",  "by": "= -frameWidth" },
    "inB":    { "offset": "bottom", "by": "= frameWidth" },
    "inT":    { "offset": "top",    "by": "= -frameWidth" },
    "mid":    { "midpoint": ["inL", "inR"] }
  },

  "representations": {
    "Body": [
      { "id": "frame", "op": "extrude", "material": "= frameMaterial",
        "profile": { "op": "rectangleHollow", "x": "= width", "y": "= height", "wall": "= frameWidth" },
        "at": { "origin": ["= left", "= back", "= bottom"], "axis": [0, -1, 0], "refDirection": [1, 0, 0] },
        "depth": "= frameDepth" },
      { "id": "mullion", "op": "block", "material": "= frameMaterial", "when": "= sashes == 2",
        "x": ["= mid - mullionWidth / 2", "= mid + mullionWidth / 2"],
        "y": ["= front", "= back"], "z": ["= inB", "= inT"] },
      { "id": "sash", "op": "repeat", "index": "i", "count": "= sashes", "max": 2,
        "key": "= concat(\"sash\", format(i + 1, \"0\"))",
        "body": { "op": "group", "at": { "origin": ["= inL + i * (sashWidth + mullionWidth)", "= front", "= inB"] },
          "ops": [
            { "id": "leaf", "op": "block", "material": "= frameMaterial",
              "x": [{"q":"0","u":"m"}, "= sashWidth"], "y": [{"q":"10","u":"mm"}, {"q":"60","u":"mm"}],
              "z": [{"q":"0","u":"m"}, "= height - 2 * frameWidth"] },
            { "id": "glass", "op": "block", "material": "= glazingMaterial",
              "x": [{"q":"50","u":"mm"}, "= sashWidth - 50 mm"], "y": [{"q":"30","u":"mm"}, {"q":"40","u":"mm"}],
              "z": [{"q":"50","u":"mm"}, "= height - 2 * frameWidth - 50 mm"] },
            { "id": "handleL", "op": "use", "emit": false, "slot": "handle", "shared": true,
              "values": { "projection": "= frameDepth / 2" },
              "at": { "origin": ["= sashWidth - 40 mm", {"q":"60","u":"mm"}, "= (height - 2 * frameWidth) / 2"] } },
            { "id": "hardware", "op": "switch", "on": "= opening",
              "cases": { "left":  { "op": "place", "of": "handleL" },
                         "right": { "op": "mirror", "plane": { "x": "= sashWidth / 2" }, "of": "handleL" },
                         "fixed": { "op": "none" } } }
          ] } }
    ],
    "FootPrint": [
      { "id": "jambs", "op": "polyline", "class": "cut", "style": "frame", "closed": true,
        "when": "= cut.height > 0 m && cut.height < height",
        "points": [["= left", "= front"], ["= inL", "= front"], ["= inL", "= back"], ["= left", "= back"]] },
      { "id": "jambR", "op": "mirror", "plane": { "x": "= width / 2" }, "of": "jambs" },
      { "id": "glassLine", "op": "line", "class": "cut", "style": "glazing",
        "from": ["= inL", "= front + 35 mm"], "to": ["= inR", "= front + 35 mm"] }
    ]
  },

  "interface": {
    "anchors": { "origin": { "frame": "identity" },
                 "center": { "point": ["= width / 2", "= front", "= height / 2"] } },
    "voids": { "opening": { "op": "block", "x": ["= left", "= right"], "z": ["= bottom", "= top"],
                            "y": ["= -10 mm", "= host.thickness + 10 mm"] } },
    "envelopes": { "operation": { "kind": "operation", "op": "block",
                                  "x": ["= inL", "= inR"], "y": ["= back", "= back + sashWidth"],
                                  "z": ["= inB", "= inT"], "when": "= opening != Opening.fixed" } }
  },

  "properties": { "bsi::ifc::prop::Width": "= width", "bsi::ifc::prop::Height": "= height" },

  "migrations": [ { "from": "1.2.0", "steps": [
    { "rename": { "Width": "width", "Height": "height", "FrameW": "frameWidth" } },
    { "mapValue": { "input": "opening", "map": { "L": "left", "R": "right" } } }, { "drop": "SillHeight" } ] } ],

  "flex": [
    { "values": { "width": {"q":"1500","u":"mm"} }, "context": { "host": { "thickness": {"q":"300","u":"mm"} } },
      "expect": { "sashes": 2, "checks": { "fitsHost": "pass" } } },
    { "values": { "frameDepth": {"q":"400","u":"mm"} }, "context": { "host": { "thickness": {"q":"300","u":"mm"} } },
      "expect": { "checks": { "fitsHost": "fail" }, "geometry": "none" } } ]
}
```

Geometry conventions: a profile's origin is its lower-left corner (the IFC lowering adds
the centring offset). In `at`, local x is `refDirection`, local z is `axis`, local y is
`axis × refDirection`; the frame extrudes along -Y from `back` to `front`. An op with
`emit: false` is defined but drawn only where `place` or `mirror` refers to it.

Why it type-checks: `sashes` is `integer` from `if(bool, integer, integer)`. In
`sashWidth` the integer promotes to a dimensionless quantity, so the result is a length. A
datum name in an expression is the datum's signed offset (a length); a datum in the wrong
coordinate slot (`left` in `y`) is a load error. Enums compare only with their own type.
`ui` is outside every hash. The second flex case fails an `error` check, so no geometry is
produced. Sill height from 1.x is placement (`usd::xformop`), not a parameter. `scope`
defaults to `type`. The conformance tool also flexes every table row and range bound.

## Fragments

### Using a handle definition in a slot

`use` inserts another definition: `slot` names a slot input (swappable per type or
instance), `ref` pins one definition. Values are expressions in the parent's scope.
`shared: true` makes it a child element with its own class and baked Body, scheduled
separately; otherwise its geometry merges into the parent. Context passes only when listed
(`"context": { "host": "= host" }`). Its digest enters the parent's `sourceHash` and its
cost the parent's limit ([ADR 0019](adr/0019-nested-definitions-and-slots.md)).

```jsonc
{ "op": "use", "ref": { "definition": "example.org/hardware/lever-handle@1.0.0", "digest": "sha256-…" },
  "values": { "projection": "= frameDepth / 2" },
  "at": { "origin": ["= sashWidth - 40 mm", {"q":"60","u":"mm"}, "= leafHeight / 2"],
          "axis": [0, 1, 0], "refDirection": [1, 0, 0] },
  "shared": true }
```

### Repeat over `element`: curtain-wall panels

`repeat` with an `element` body generates child elements; each gets an IFCX path derived
from the instance path, the op id and the key ([ADR 0012](adr/0012-bounded-iteration-and-generated-identity.md),
[ADR 0020](adr/0020-child-elements.md)). Keys are grid labels, so adding a column keeps
`B3` attached to the same panel.

```jsonc
{ "id": "panel", "op": "repeat", "index": "c", "count": "= cols", "max": 60,
  "body": { "op": "repeat", "index": "r", "count": "= rows", "max": 40,
    "key": "= concat(gridLabel(c), format(r + 1, \"0\"))",
    "body": { "op": "element", "class": "IfcPlate", "predefinedType": "CURTAIN_PANEL",
      "when": "= !(c == doorCol && r == 0)",
      "at": { "origin": ["= c * bay", {"q":"0","u":"m"}, "= r * storeyModule"] },
      "properties": { "bsi::ifc::prop::Width": "= bay - mullionWidth" },
      "representations": { "Body": [ { "op": "block", "material": "= panelMaterial",
        "x": ["= mullionWidth / 2", "= bay - mullionWidth / 2"], "y": [{"q":"0","u":"m"}, "= panelThickness"],
        "z": ["= mullionWidth / 2", "= storeyModule - mullionWidth / 2"] } ] } } } }
```

`gridLabel` is a derived lookup into a string table. The nested `repeat` costs `60 × 40`
times the body's weighted cost.

### A layer set

A layer set is a value type. Each layer is swept as its own solid from an offset profile
([ADR 0021](adr/0021-materials-and-layer-sets.md)); the STEP layer slicer is not used.
IFC4 export writes `IfcMaterialLayerSetUsage` through `IfcRelAssociatesMaterial`.

```jsonc
"inputs": { "buildUp": { "type": "layerSet", "default": { "layers": [
    { "name": "render", "material": {"uri": "…/MINERAL-RENDER"}, "thickness": {"q":"15","u":"mm"}, "function": "finish" },
    { "name": "masonry", "material": {"uri": "…/CALCIUM-SILICATE"}, "thickness": {"q":"175","u":"mm"}, "function": "core" },
    { "name": "plaster", "material": {"uri": "…/GYPSUM"}, "thickness": {"q":"10","u":"mm"}, "function": "finish" } ] } } },
"derived": { "thickness": { "type": "length", "expr": "= sum(map(buildUp.layers, l => l.thickness, 16))" } },
"representations": { "Body": [ { "op": "sweepLayers", "layers": "= buildUp", "path": "= axisPath",
    "height": "= top.elevation - base.elevation", "referenceOffset": "= -thickness / 2" } ] }
```

`map` takes a declared maximum (16). `base` and `top` are two named `level` bindings.
`thickness` is published as an interface output; a hosted window's `host.thickness` reads it.

### An authored 2D door-swing symbol

2D ops are authored per view direction and classed `cut` or `projection`; `style` is a
role the host maps to its line styles ([ADR 0022](adr/0022-2d-symbols-and-representations.md)).
A lint compares the 2D extents with the 3D Body footprint.

```jsonc
"Annotation": { "targetView": "PLAN_VIEW", "ops": [
  { "id": "leafLine", "op": "line", "class": "projection", "style": "door-leaf",
    "from": ["= hingeX", "= back"], "to": ["= hingeX", "= back + leafWidth"] },
  { "id": "swing", "op": "arc", "class": "projection", "style": "door-swing",
    "center": ["= hingeX", "= back"], "radius": "= leafWidth",
    "startAngle": {"q":"0","u":"deg"}, "endAngle": {"q":"90","u":"deg"} },
  { "id": "swingR", "op": "mirror", "plane": { "x": "= width / 2" },
    "of": ["leafLine", "swing"], "when": "= hinge == Hinge.right" } ] }
```

`sin(90 deg)` is exactly 1 because trig is degree-native
([ADR 0006](adr/0006-numeric-determinism.md)), so the arc's end point lands on the leaf
line bit-exactly.

### Datums

A datum is a named plane (`x`, `y` or `z` normal in the object frame) or an axis (two
non-parallel planes). It is defined by `plane` + `at`, `offset` + `by`, `midpoint` of two
parallel planes, or `mirror` of one plane about another. An `offset` whose `by` is a single
input reference is a labelled dimension: the viewer draws it and a grip edits that input.
Datums are sugar over the expression DAG; cycles are a load error and nothing is solved
([ADR 0023](adr/0023-datums-authoring-without-solver.md)).

### One real AST fragment

The stored form of `"= if(width > 1200 mm, 2, 1)"`:

```json
{ "call": "if", "args": [
    { "call": ">", "args": [ { "ref": "width" }, { "lit": { "q": "1200", "u": "mm" } } ] },
    { "lit": 2 },
    { "lit": 1 } ] }
```

Context fields are `{ "ref": "host", "field": "thickness" }`; enum literals are
`{ "lit": { "enum": "Opening", "member": "fixed" } }`. The canonical form is RFC 8785.

## Carried in IFCX

Keys use the publisher prefix `ifclite::param::` until bSI adopts the namespace
([ADR 0002](adr/0002-ifcx-extension-namespace.md)). Values are plain SI numbers, booleans
and strings. Each definition version publishes a generated schema file listing its value
keys; files that use the definition import it.

```jsonc
// imported: https://defs.example.org/exampleorg-casement@2.0.0.schema.ifcx
"schemas": {
  "ifclite::param::value::exampleorg-casement::width":   { "value": { "dataType": "Real", "quantityKind": "Length" } },
  "ifclite::param::value::exampleorg-casement::opening": { "value": { "dataType": "Enum",
                                                           "enumRestrictions": { "options": ["left", "right", "fixed"] } } },
  "ifclite::param::value::exampleorg-casement::frameMaterial": { "value": { "dataType": "String" } }
}
```

An input id keeps its type across versions; changing a type needs a new id and a `rename`
migration, so schemas from two versions never disagree on one key.

```jsonc
{ "path": "type-w15",                                   // authored type node
  "attributes": {
    "bsi::ifc::class": { "code": "IfcWindow", "uri": "…/ifc/4.3/class/IfcWindow" },
    "bsi::ifc::prop::TypeName": "W15",
    "ifclite::param::ref": { "definition": "example.org/windows/casement@2.0.0", "digest": "sha256-…" },
    "ifclite::param::row": "W15H12",                     // information only
    "ifclite::param::value::exampleorg-casement::width":  1.5,
    "ifclite::param::value::exampleorg-casement::height": 1.2,
    "ifclite::param::value::exampleorg-casement::frameMaterial": "mat-oak" } },

{ "path": "wall-3", "children": { "Window_17": "window-17" } },   // host

{ "path": "window-17",                                  // occurrence, child of its host
  "inherits": { "type": "type-w15" },
  "children": { "Body.frameMaterial": "pbody-9f2c…", "Body.glazingMaterial": "pbody-41aa…",
                "Void": "pvoid-c07e…", "FootPrint": "pfoot-77d1…", "hardware:sash1": "<uuid5 a>",
                "hardware:sash2": "<uuid5 b>" },
  "attributes": {
    "bsi::ifc::class": { "code": "IfcWindow", "uri": "…/ifc/4.3/class/IfcWindow" },
    "usd::xformop": { "transform": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[2.4,0,0.9,1]] },
    "ifclite::param::value::exampleorg-casement::opening": "right",
    "ifclite::param::derived": {
      "inputsHash":   "sha256-…",       // raw ifclite::param::* attributes of the composed node
      "sourceHash":   "sha256-…",       // see below
      "outputDigest": { "Body": "sha256-…", "Void": "sha256-…", "FootPrint": "sha256-…" },
      "context": { "host": { "path": "wall-3", "thickness": 0.3 } },
      "evaluator": "ifc-lite-param/0.1.0", "language": "ifcx-param/1.0",
      "tolerance": 1e-6, "stale": false } } },

{ "path": "pvoid-c07e…",                                // shared by every window with equal geometry inputs
  "attributes": {
    "usd::usdgeom::mesh": { "…": "box overshooting the host by 10 mm each side" },
    "usd::usdgeom::visibility": { "visibility": "invisible" },
    "ifclite::param::baked": { "representation": "Void", "outputDigest": "sha256-…" } } },

{ "path": "pbody-9f2c…", "inherits": { "material": "mat-oak" },
  "attributes": { "usd::usdgeom::mesh": { "…": "frame and sash meshes" },
                  "ifclite::param::baked": { "representation": "Body", "outputDigest": "sha256-…" } } }
```

The three hashes ([ADR 0008](adr/0008-always-baked-geometry.md)), all
SHA-256 over RFC 8785:

- `inputsHash`: the composed node's raw `ifclite::param::ref`, `row`, `value::*` and
  `bind::*` attributes. Any reader can recompute it without an evaluator. Such a reader
  also compares the recorded `context` values with the host's current ones.
- `sourceHash`: definition evaluation digest (without `ui`, labels and messages), language
  version, nested `use` digests, normalised
  resolved values (SI doubles) and resolved context, plus the host's cut list for a host.
- `outputDigest`: canonical baked output per representation.

Baked nodes are shared by path. The path is `p<rep>-<hex>` over the inputs that reach that
representation's ops, `material` fields included. The evaluator computes that set from the
DAG; authors do not declare it. `opening` reaches only the shared handles, so left- and
right-hinged windows share one Body.

**Generated children** (`hardware:sash1`) are elements, not cache. Their path is a UUIDv5
from instance path, op id and key; they carry their own class, `ifclite::param::ref`
of the used definition and values, and are hashed into the layer id like any element.

**Definitions in the file** (alpha): one String attribute `ifclite::param::definition`
holding the canonical JSON, found by digest. Revisit after post-alpha schema features.

**Stale state.** A writer that detects staleness sets `stale: true` with a reason in the
derived record. When a type edit in party A's layer makes instances in party B's layer
stale, A writes regenerated bodies and derived records for them in A's own layer.
Non-evaluating validators compare `inputsHash` and warn; evaluating validators recompute
`sourceHash` and error. The flag travels to the IFC4 pset `IfcxParam_Values`.

**Reset to type.** Post-alpha: a `DELETE` opinion. In alpha the authoring layer removes its
own override; a `null` on a Real key fails schema validation.

**Rows.** Writing `row` expands to explicit value keys on the type node. When
`mustMatchRow` is true a validator checks the values equal the row. A project may author
its own type node with values that match no row when `mustMatchRow` is false. A table may
instead be a separate data package (`{ "package": { "id", "version", "digest" } }`) with
its own `renameRow` and `removeRow → mapTo` migrations. Non-geometric columns (article
number, price) live only in packages, so they never change the definition digest.

**Bake profile.** A project node declares which representations are baked, for example
`"ifclite::param::bakeProfile": { "representations": ["Body", "FootPrint"], "cutHeight": 1.1 }`.
Body is always baked. `cutHeight` feeds the `viewCut` context.

### Hosted openings: who cuts the host

The opening's occurrence is a child of its host and has an invisible `Void` child, as in
`apps/viewer/public/samples/hello-wall.ifcx`. ifc-lite never subtracts a Void today: the
visibility token is passed through (`packages/ifcx/src/imported-graph-source.ts:25-31`)
and invisible frames emit no mesh (`rust/imported-geometry/src/graph.rs:251-263`). The
sample's wall Body is stored already cut. So the cut is a write-time duty: readers never
subtract; any write that changes a Void under a host, or the host itself, writes the
host's re-cut Body in the same layer. The full rule is in
[ADR 0011](adr/0011-object-interface-anchors-ports-voids.md#amendments).

**Hash exclusion.** `ifclite::param::derived` and `ifclite::param::baked` are left out of
layer ids by `canonical.ts` and kept by `bake.ts`; the code changes are in
[ADR 0008](adr/0008-always-baked-geometry.md#amendments).

## Evaluation

Evaluation is a pure function of (definition digest, language version, resolved values,
resolved context, nested digests). `parseIfcx` does no network I/O.

1. **Resolve definitions** ([ADR 0027](adr/0027-definition-resolution-and-trust.md)). By digest from the content-addressed cache or the file bundle.
   A network fetch is an explicit, policy-gated step: https only, private and link-local
   ranges blocked, size cap before hashing, digest checked on raw bytes before parsing,
   import depth cap, cycles rejected. Unknown publishers in server and CI contexts default
   to "baked only". Missing definition: show baked geometry with a diagnostic. A version
   yanked for security or safety raises a blocking diagnostic unless explicitly overridden.
2. **Load.** Parse iteratively with a depth check, typecheck (dimensions included),
   reject cycles in `derived` and `datums`, compute the weighted cost against the
   resource profile. Any failure is a load error.
3. **Resolve values.** Composed value keys (rows were already expanded by the writer),
   defaults for missing keys, then context: parent host, `bind::<name>` keys, the view cut
   from the bake profile. Validate ranges, and steps on exact decimals: take the shortest
   round-trip decimal of the double and check `(v - lo) / step` in exact rationals.
4. **Derived and datums** in dependency order, then **checks**. A failed `error` check
   stops evaluation: no geometry, diagnostic, stale baked body kept. A failed `warning`
   check is a diagnostic.
5. **Geometry** per representation in the project's bake profile (Body always), skipping
   ops whose `when` is false. Unknown ops in a newer language version are an evaluator
   error, never a reader error.
6. **Mesh** through the geometry kernel with the fixed segment-count rules. A boolean
   failure is an evaluation error with a diagnostic; the stale baked body is kept.
7. **Emit** baked nodes, properties, interface outputs, the three hashes and diagnostics.
   Diagnostics go to load diagnostics and the property panel.

**Error model** ([ADR 0004](adr/0004-expression-language.md)). An `error` value
propagates strictly through every operator and call. `if` evaluates its condition, then
only the chosen branch; `&&` and `||` short-circuit left to right; an error in an
evaluated operand is the result. Errors: any non-finite result, division or `mod` by zero,
`sqrt` of a negative, integer overflow beyond ±(2^53 − 1), `count` outside `0..max` or not
an integer, a duplicate `repeat` key, a table lookup miss in `exact` mode, a string past
the length cap. An error reaching a geometry argument or an `error` check stops
evaluation as in step 4.

**Resource profile**: fixed ceilings on document size, AST depth and nodes, weighted cost
(per-op weight × enclosing `max` bounds, nested `use` included), list and string length,
table size, literal geometry, import depth, emitted records and baked output, each with a
conformance case ([ADR 0026](adr/0026-resource-limits.md)).
