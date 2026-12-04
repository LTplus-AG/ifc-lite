# ifcx-param spec sketch

**Altitude.** This is a design sketch, not the specification. It shows that the ADRs fit
together on one worked example and fixes every name, key, hash preimage and rule the ADRs
use. The normative text grammar, operator and unit tables, the op catalogue with every
field, exact hash byte vectors, record schemas and conformance vectors are M0 deliverables
(class-specific parts in M1 to M4), listed in the [plan](plan.md#milestones). Where this
sketch and an ADR state the same rule, the ADR is the short form and this sketch has the
detail. Full example objects are in [examples/](examples/README.md).

## Definition layers

A definition is one JSON document. Its members fall into layers:

| Layer | Members | In the evaluation digest |
|---|---|---|
| Identity | `id`, `version`, `language`, `class`, `licence`, `outputGrant` | `id`, `language`, `class` |
| Parameters | `enums`, `inputs`, `tables` | yes, without `label`, `description`, `ui` |
| Context | `context` | yes |
| Logic | `derived`, `checks`, `datums` | yes, without check `message` |
| Output | `representations`, `interface`, `properties`, `ifc` | yes |
| Metadata | `migrations`, `flex`, and every `label`, `description`, `ui`, `message` | no |

The definition id is `<dns-name>/<path>` (lowercase; DNS labels `[a-z0-9-]`, path segments
`[a-z0-9][a-z0-9-]*`). Input, enum member and op ids match `[a-z][A-Za-z0-9]*`. Inputs,
derived values, datums, tables, enums and context names share one namespace; a duplicate is
a load error. Op ids are unique within the definition and live in their own namespace.

## Expression forms

In a field that accepts expressions, a string that begins with `=` is expression text in
the normative text grammar. Any other value is a typed literal. A literal string that must
begin with `=` is written as an expression: `"= \"=x\""`. Fields that accept only literals:
`default`, `range`, `step`, `max`, table cells, `flex`, `migrations`, `label`, `message`,
`description`, `ui.group`, `ui.order`, `ui.tooltip`, `ui.hidden`, `ui.readOnly`. All other
value fields accept expressions, including `ui.enabled` and `ui.visible`.

| Typed literal | Meaning |
|---|---|
| `{"q": "900", "u": "mm"}` | quantity; `q` is an exact decimal string, `u` a unit spelling ([ADR 0005](adr/0005-units-in-type-system.md)) |
| `2`, `true`, `"text"` | integer, boolean, string (NFC, code-point semantics) |
| `{"enum": "Opening", "member": "left"}` | enum member |
| `{"uri": "…"}` | material reference by dictionary URI |
| `[0, -1, 0]` | dimensionless vector; a point is a list of three lengths, each a literal or an expression |

The canonical form, used for every digest, replaces each expression text by its AST. Every
AST node has one shape, `{"op": <name>, "args": [...]}`. Leaves are `lit` (one typed
literal), `ref` (a name and optional field path) and, inside `get` and `lambda`, bare name
strings. Operators use their symbol as `op` (`+ - * / < <= > >= == != && || !`, `neg` for
unary minus); functions use their name. Authors may write documents by hand in text form;
publishing tools canonicalise. `"= if(width > 1200 mm, 2, 1)"` is stored as:

```json
{"op": "if", "args": [
  {"op": ">", "args": [{"op": "ref", "args": ["width"]}, {"op": "lit", "args": [{"q": "1200", "u": "mm"}]}]},
  {"op": "lit", "args": [2]},
  {"op": "lit", "args": [1]}]}
```

`host.thickness` lowers to `{"op": "ref", "args": ["host", "thickness"]}`,
`Opening.fixed` to `{"op": "lit", "args": [{"enum": "Opening", "member": "fixed"}]}`,
`at(xs, i).thickness` to `{"op": "get", "args": [<at node>, "thickness"]}` and
`l => l.thickness` to `{"op": "lambda", "args": ["l", <body>]}`.

Typing in brief ([ADR 0004](adr/0004-expression-language.md)): an integer mixed with a
quantity promotes to a dimensionless quantity; `integer / integer` is a dimensionless
quantity; `floor`, `ceil` and `round` of a dimensionless quantity give an integer; `if` and
`switch` branches unify the same way; comparisons need equal dimensions; `atan2` of two
equal dimensions gives an angle; enums compare only with their own type. Every expression
result normalises `-0` to `+0`. Paths: `s` in `pointAt`, `tangentAt` and `frameAt` is arc
length in metres, clamped when within 1e-9 m of an end and an error beyond; `frameAt` has X
along the tangent, Z the world up projected perpendicular to X (an error if the tangent is
vertical), Y = Z × X; `offsetPath(path, dy, dz)` offsets along that Y and Z.

## Worked example: a casement window

Object frame ([ADR 0011](adr/0011-object-interface-anchors-ports-voids.md)): right-handed,
Z up, X along the width, Y from the host's exterior face towards the interior, origin at
the bottom-left of the opening on the exterior face. Seen from the exterior, +X is to the
right. `opening: left` puts the hinges on the left seen from the exterior (own convention,
to be checked against IFC handing and EN 12519). This is
[examples/casement-window.json](examples/casement-window.json):

```json
{
  "id": "example.org/windows/casement",
  "version": "2.0.0",
  "language": "ifcx-param/1.0",
  "class": "IfcWindow",
  "licence": "Apache-2.0",
  "outputGrant": "ifcx-param-output-1.0",

  "enums": { "Opening": ["left", "right", "fixed"] },

  "inputs": {
    "width": { "type": "length", "default": {"q": "900", "u": "mm"},
               "range": [{"q": "400", "u": "mm"}, {"q": "1800", "u": "mm"}], "step": {"q": "10", "u": "mm"},
               "schedulable": true, "uri": "https://example.org/dict/prop/WindowOverallWidth",
               "label": {"en": "Width", "de": "Breite"}, "ui": {"group": "dimensions", "order": 1} },
    "height": { "type": "length", "default": {"q": "1200", "u": "mm"},
                "range": [{"q": "400", "u": "mm"}, {"q": "2400", "u": "mm"}], "step": {"q": "10", "u": "mm"},
                "schedulable": true, "uri": "https://example.org/dict/prop/WindowOverallHeight",
                "label": {"en": "Height", "de": "Höhe"}, "ui": {"group": "dimensions", "order": 2} },
    "frameDepth": { "type": "length", "default": {"q": "70", "u": "mm"}, "label": {"en": "Frame depth"} },
    "frameWidth": { "type": "length", "default": {"q": "60", "u": "mm"}, "label": {"en": "Frame width"} },
    "mullionWidth": { "type": "length", "default": {"q": "80", "u": "mm"}, "label": {"en": "Mullion width"},
                      "ui": {"visible": "= width > 1200 mm"} },
    "sashBar": { "type": "length", "default": {"q": "50", "u": "mm"}, "label": {"en": "Sash bar width"} },
    "sashDepth": { "type": "length", "default": {"q": "50", "u": "mm"}, "label": {"en": "Sash depth"} },
    "glazingThickness": { "type": "length", "default": {"q": "24", "u": "mm"}, "label": {"en": "Glazing thickness"} },
    "opening": { "type": {"enum": "Opening"}, "default": {"enum": "Opening", "member": "left"},
                 "label": {"en": "Hinge side, seen from the exterior"} },
    "frameMaterial": { "type": "material",
                       "default": {"uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/WOOD"} },
    "glazingMaterial": { "type": "material",
                         "default": {"uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/GLASS"} },
    "handleModel": { "type": {"slot": {"class": "IfcDiscreteAccessory", "requires": {"inputs": {"projection": "length"}}}},
                     "default": {"definition": "example.org/hardware/lever-handle@1.0.0",
                                 "digest": "sha256-d67af689208919945c938faba70b1438a4182db2e6a380f9ee3caf7b5a19f67b",
                                 "values": {}},
                     "label": {"en": "Handle"} }
  },

  "context": {
    "host": { "from": "parent", "class": ["IfcWall"], "required": true,
              "provides": { "thickness": { "type": "length",
                                           "from": { "output": "thickness", "attribute": "bsi::ifc::prop::Width" } } } },
    "cut": { "kind": "viewCut", "required": false, "provides": { "height": { "type": "length" } } }
  },

  "tables": {
    "standard": { "mustMatchRow": false,
                  "columns": { "width": {"role": "input"}, "height": {"role": "input"} },
                  "rows": { "W09H12": { "width": {"q": "900", "u": "mm"}, "height": {"q": "1200", "u": "mm"} },
                            "W15H12": { "width": {"q": "1500", "u": "mm"}, "height": {"q": "1200", "u": "mm"} } } }
  },

  "derived": {
    "sashes": { "type": "integer", "expr": "= if(width > 1200 mm, 2, 1)" },
    "sashWidth": { "type": "length", "expr": "= (width - 2 * frameWidth - (sashes - 1) * mullionWidth) / sashes" },
    "sashHeight": { "type": "length", "expr": "= height - 2 * frameWidth" },
    "inset": { "type": "length", "expr": "= (host.thickness - frameDepth) / 2" },
    "glassMid": { "type": "length", "expr": "= 10 mm + sashDepth / 2" },
    "isCut": { "type": "boolean", "expr": "= isBound(cut) && cut.height > 0 m && cut.height < height" }
  },

  "checks": {
    "fitsHost": { "expr": "= frameDepth <= host.thickness", "severity": "error",
                  "message": {"en": "Frame deeper than the wall"} },
    "sashFits": { "expr": "= sashDepth + 10 mm <= frameDepth", "severity": "error",
                  "message": {"en": "Sash deeper than the frame"} },
    "sashMin": { "expr": "= sashWidth >= 300 mm", "severity": "warning",
                 "message": {"en": "Sash narrower than 300 mm"} }
  },

  "datums": {
    "left": { "plane": "x", "at": {"q": "0", "u": "m"} },  "right": { "offset": "left", "by": "= width" },
    "bottom": { "plane": "z", "at": {"q": "0", "u": "m"} }, "top": { "offset": "bottom", "by": "= height" },
    "face": { "plane": "y", "at": {"q": "0", "u": "m"} },  "front": { "offset": "face", "by": "= inset" },
    "back": { "offset": "front", "by": "= frameDepth" },    "mid": { "midpoint": ["inL", "inR"] },
    "inL": { "offset": "left", "by": "= frameWidth" },      "inR": { "offset": "right", "by": "= -frameWidth" },
    "inB": { "offset": "bottom", "by": "= frameWidth" },    "inT": { "offset": "top", "by": "= -frameWidth" }
  },

  "representations": [
    { "identifier": "Body", "ops": [
      { "id": "frame", "op": "extrude", "material": "= frameMaterial",
        "profile": { "op": "rectangleHollow", "x": "= width", "y": "= height", "wall": "= frameWidth" },
        "at": { "origin": ["= left", "= back", "= bottom"], "axis": [0, -1, 0], "refDirection": [1, 0, 0] },
        "depth": "= frameDepth" },
      { "id": "mullion", "op": "block", "material": "= frameMaterial", "when": "= sashes == 2",
        "x": ["= mid - mullionWidth / 2", "= mid + mullionWidth / 2"], "y": ["= front", "= back"], "z": ["= inB", "= inT"] },
      { "id": "sash", "op": "repeat", "index": "i", "count": "= sashes", "max": 2,
        "key": "= concat(\"sash\", format(i + 1, \"0\"))",
        "body": { "id": "sashGroup", "op": "group",
                  "at": { "origin": ["= inL + i * (sashWidth + mullionWidth)", "= front", "= inB"] },
                  "ops": [
          { "id": "leaf", "op": "extrude", "material": "= frameMaterial",
            "profile": { "op": "rectangleHollow", "x": "= sashWidth", "y": "= sashHeight", "wall": "= sashBar" },
            "at": { "origin": [{"q": "0", "u": "m"}, "= 10 mm + sashDepth", {"q": "0", "u": "m"}],
                    "axis": [0, -1, 0], "refDirection": [1, 0, 0] },
            "depth": "= sashDepth" },
          { "id": "glass", "op": "block", "material": "= glazingMaterial",
            "x": ["= sashBar", "= sashWidth - sashBar"],
            "y": ["= glassMid - glazingThickness / 2", "= glassMid + glazingThickness / 2"],
            "z": ["= sashBar", "= sashHeight - sashBar"] },
          { "id": "handle", "op": "use", "slot": "handleModel", "shared": true, "emit": false,
            "values": { "projection": {"q": "65", "u": "mm"} },
            "at": { "origin": ["= sashWidth - 40 mm", "= 10 mm + sashDepth", "= sashHeight / 2"],
                    "axis": [0, 1, 0], "refDirection": [1, 0, 0] } },
          { "id": "hardware", "op": "switch", "on": "= opening",
            "cases": { "left": { "op": "place", "of": ["handle"] },
                       "right": { "op": "mirror", "plane": { "x": "= sashWidth / 2" }, "of": ["handle"] } } }
        ] } }
    ] },
    { "identifier": "FootPrint", "targetView": "PLAN_VIEW", "when": "= isCut", "ops": [
      { "id": "jambL", "op": "polyline", "class": "cut", "style": "frame", "closed": true,
        "points": [["= left", "= front"], ["= inL", "= front"], ["= inL", "= back"], ["= left", "= back"]] },
      { "id": "jambR", "op": "mirror", "plane": { "x": "= width / 2" }, "of": ["jambL"] },
      { "id": "mullionCut", "op": "polyline", "class": "cut", "style": "frame", "closed": true, "when": "= sashes == 2",
        "points": [["= mid - mullionWidth / 2", "= front"], ["= mid + mullionWidth / 2", "= front"],
                   ["= mid + mullionWidth / 2", "= back"], ["= mid - mullionWidth / 2", "= back"]] },
      { "id": "glassLine", "op": "line", "class": "cut", "style": "glazing",
        "from": ["= inL", "= front + glassMid"], "to": ["= inR", "= front + glassMid"] },
      { "id": "swing", "op": "repeat", "index": "i", "count": "= sashes", "max": 2,
        "body": { "id": "swingGroup", "op": "group",
                  "at": { "origin": ["= inL + i * (sashWidth + mullionWidth)", "= back"] },
                  "ops": [
          { "id": "swingL", "op": "group", "emit": false, "ops": [
            { "id": "openSash", "op": "line", "class": "projection", "style": "window-swing",
              "from": [{"q": "0", "u": "m"}, {"q": "0", "u": "m"}], "to": [{"q": "0", "u": "m"}, "= sashWidth"] },
            { "id": "arcPath", "op": "arc", "class": "projection", "style": "window-swing",
              "center": [{"q": "0", "u": "m"}, {"q": "0", "u": "m"}], "radius": "= sashWidth",
              "start": {"q": "0", "u": "deg"}, "end": {"q": "90", "u": "deg"} } ] },
          { "id": "swingHanded", "op": "switch", "on": "= opening",
            "cases": { "left": { "op": "place", "of": ["swingL"] },
                       "right": { "op": "mirror", "plane": { "x": "= sashWidth / 2" }, "of": ["swingL"] } } }
        ] } }
    ] },
    { "identifier": "FootPrint", "targetView": "PLAN_VIEW", "when": "= isBound(cut) && !isCut", "ops": [
      { "id": "outline", "op": "polyline", "class": "projection", "closed": true,
        "style": "= if(cut.height <= 0 m, \"overhead\", \"projection\")",
        "points": [["= left", "= front"], ["= right", "= front"], ["= right", "= back"], ["= left", "= back"]] }
    ] }
  ],

  "interface": {
    "anchors": { "center": { "point": ["= width / 2", "= front", "= height / 2"] } },
    "voids": { "wallOpening": { "op": "block", "x": ["= left", "= right"], "z": ["= bottom", "= top"],
                                "y": ["= face - 10 mm", "= face + host.thickness + 10 mm"] } },
    "envelopes": { "operation": { "kind": "operation", "when": "= opening != Opening.fixed", "op": "block",
                                  "x": ["= inL", "= inR"], "y": ["= back", "= back + sashWidth"], "z": ["= inB", "= inT"] } }
  },

  "properties": { "bsi::ifc::prop::Height": "= height" },

  "ifc": {
    "type": { "PredefinedType": "WINDOW",
              "PartitioningType": "= if(sashes == 2, \"DOUBLE_PANEL_VERTICAL\", \"SINGLE_PANEL\")",
              "ParameterTakesPrecedence": false,
              "ConstructionType": "WOOD",
              "OperationType": "= if(sashes == 2, \"DOUBLE_PANEL_VERTICAL\", \"SINGLE_PANEL\")",
              "Sizeable": false },
    "occurrence": { "OverallWidth": "= width", "OverallHeight": "= height" }
  },

  "migrations": [ { "from": "1.2.0", "steps": [
    { "rename": { "Width": "width", "Height": "height", "FrameW": "frameWidth", "Hinge": "opening" } },
    { "mapValue": { "input": "opening", "map": { "L": "left", "R": "right" } } }, { "drop": "SillHeight" } ] } ],

  "flex": [
    { "values": { "width": {"q": "1500", "u": "mm"} },
      "context": { "host": { "thickness": {"q": "300", "u": "mm"} }, "cut": { "height": {"q": "500", "u": "mm"} } },
      "expect": { "derived": { "sashes": 2, "sashWidth": {"q": "650", "u": "mm"}, "inset": {"q": "115", "u": "mm"}, "isCut": true },
                  "checks": { "fitsHost": "pass", "sashFits": "pass", "sashMin": "pass" } } },
    { "values": { "width": {"q": "400", "u": "mm"} },
      "context": { "host": { "thickness": {"q": "300", "u": "mm"} }, "cut": { "height": {"q": "1500", "u": "mm"} } },
      "expect": { "derived": { "sashes": 1, "sashWidth": {"q": "280", "u": "mm"}, "isCut": false },
                  "checks": { "sashMin": "fail" } } },
    { "values": { "frameDepth": {"q": "400", "u": "mm"} },
      "context": { "host": { "thickness": {"q": "300", "u": "mm"} } },
      "expect": { "checks": { "fitsHost": "fail" }, "geometry": "none" } }
  ]
}
```

Conventions. `representations` is a list of `{identifier, targetView?, when?, ops}`;
entries with the same identifier and view merge in list order. A profile lies in the local
xy plane of its op's `at`, lower-left corner (rectangles) or centre (circles) at the
profile `origin`, default 0. In `at`, local x is `refDirection`, local z is `axis`, local y
is `axis × refDirection`; an `at` with only `origin` keeps the parent's axes. `emit: false`
ops are drawn only where a `place` or `mirror` names them. A switch member with no case
yields nothing. 2D points are object X and Y seen from above. `ifc.type` sets attributes
of the exported IFC type entity and `ifc.occurrence` those of the occurrence; an attribute
the target schema lacks is skipped.

Why it type-checks. `sashes` is `if(boolean, integer, integer)`. In `sashWidth`,
`(sashes - 1) * mullionWidth` is a length and a length divided by an integer is a length.
A datum in an expression is its signed offset, a length, in its own axis slot. The sash
group's `at` reads datums in the object frame; ops inside it use plain lengths. `isCut`
reads `cut.height` only after `isBound(cut)`, since `&&` short-circuits. `ifc.type` reads
only type-scoped values.

By hand: `W15H12` on a 0.3 m host gives 2 sashes of 0.65 m, `inset` 0.115 m; the sash
spans y 0.125 to 0.175 m inside the frame's 0.115 to 0.185 m and the glass fills exactly
the sash's hole, so no solids overlap. A 0.4 m width gives one 0.28 m sash (`sashMin`
warns); a 0.4 m frame depth fails `fitsHost`, so no geometry. Flex quantity expectations
compare with `approx` at 1e-9 SI (`sashWidth` computes to 0.6499999999999999).

## IFCX carrier

Keys use the publisher prefix `ifclite::param::` until buildingSMART adopts the namespace
([ADR 0002](adr/0002-ifcx-extension-namespace.md)). The `definitionKey` is derived from
the definition id: reversed DNS labels joined by `.`, then `::`, then the path segments
joined by `.`. `example.org/windows/casement` gives `org.example::windows.casement`. There
is no self-assigned key.

| Key | Schema | Meaning |
|---|---|---|
| `ifclite::param::value::<definitionKey>::<inputId>` | generated | one input value |
| `ifclite::param::slot::<definitionKey>::<inputId>` | generated | one slot value |
| `ifclite::param::bind::<definitionKey>::<contextName>` | generated | a non-parent context binding |
| `ifclite::param::ref` | core | the pin: `{definition: "<id>@<version>", digest}` |
| `ifclite::param::row` | core | the row a writer expanded (information only) |
| `ifclite::param::derived` | core | the derived record |
| `ifclite::param::baked` | core | marks a baked representation node: `{representation, outputDigest}` |
| `ifclite::param::bakeProfile` | core | on the project node: `{representations, cutHeight}` |
| `ifclite::param::definition` | core | an embedded definition: canonical JSON as one string |
| `ifclite::param::stale` | core | `{status: stale \| failed, reason}` set by the owning writer |

**Core schema.** Published once by ifcx-param, version 1. Exact JSON is in
[casement-in-wall.ifcx](examples/casement-in-wall.ifcx). `derived` is an Object with
`inputsHash` (String, optional), `sourceHash`, `outputDigest` (Object: child name to
digest), `context` and `outputs` (Objects, optional), `cuts` (Array, optional),
`evaluator`, `language` and `tolerance` (optional).

**Generated schema.** Produced locally from the pinned definition, inlined in the file's
`schemas`, and listed in `imports` with an `integrity` digest; nothing fetches it during
loading or evaluation. An input's type, including an enum's option list, is fixed for its
id: changing it needs a new id and a `rename` migration. Complete for the window:

| Key suffix after `ifclite::param::` | dataType |
|---|---|
| `value::org.example::windows.casement::` + `width`, `height`, `frameDepth`, `frameWidth`, `mullionWidth`, `sashBar`, `sashDepth`, `glazingThickness` | Real, quantityKind Length |
| `value::org.example::windows.casement::opening` | Enum `left`, `right`, `fixed` |
| `value::org.example::windows.casement::frameMaterial`, `glazingMaterial` | Reference |
| `slot::org.example::windows.casement::handleModel` | Object `{definition: String, digest: String, values?: Object}` |

The window has no `bind` keys: the host comes from the parent and the view cut from the
bake profile.

**Structured values** use alpha Object and Array schemas. Numbers are SI; angles are
radians.

| Type | IFCX value |
|---|---|
| point, vector | Array of 3 Real |
| frame | Object `{origin: point, axis: vector, refDirection: vector}` |
| path | Object `{start: point, segments: Array of {kind: line \| arc, mid?: point, end: point}}`; an arc passes through `mid` |
| layerSet | Object `{layers: Array of {name: String, material: Reference, thickness: Real, function: Enum core \| finish \| insulation \| membrane}}` |
| material | Reference `{"ref": "<material node path>"}` |
| slot value | Object `{definition: "<id>@<version>", digest, values: {<inputId>: value}}` |
| binding | Object `{node: Reference, anchor?: String}` |

**Nodes.** Abbreviated from the example file; digests are shortened here only.

```jsonc
{ "path": "1ba1352c-f6a0-4b51-aebb-467acc43a45b",              // authored type node
  "attributes": {
    "bsi::ifc::class": { "code": "IfcWindow", "uri": "…/ifc/4.3/class/IfcWindow" },
    "ifclite::param::ref": { "definition": "example.org/windows/casement@2.0.0", "digest": "sha256-d8ff…" },
    "ifclite::param::row": "W15H12",
    "ifclite::param::value::org.example::windows.casement::width": 1.5,
    "ifclite::param::value::org.example::windows.casement::height": 1.2,
    "ifclite::param::value::org.example::windows.casement::frameMaterial": { "ref": "c8cf22ad-…" },
    "ifclite::param::slot::org.example::windows.casement::handleModel":
      { "definition": "example.org/hardware/lever-handle@1.0.0", "digest": "sha256-d67a…", "values": {} } } },

{ "path": "3e303896-3c3e-4f07-85b2-92b6df02df72",              // plain host wall
  "children": { "BodyBase": "fc7e04dd-…", "Body": "1fb07d1b-…", "Window_17": "aad3cf1a-…" },
  "attributes": { "bsi::ifc::class": { "code": "IfcWall", "uri": "…" }, "bsi::ifc::prop::Width": 0.3,
    "ifclite::param::derived": { "sourceHash": "sha256-bc2a…",
      "outputDigest": { "BodyBase": "sha256-0263…", "Body": "sha256-92a2…" },
      "cuts": [ { "child": "aad3cf1a-…", "void": "Void", "digest": "sha256-ed5c…",
                  "transform": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[2.4,0,1.0,1]] } ],
      "evaluator": "ifc-lite-param/0.1.0" } } },

{ "path": "aad3cf1a-bd58-4c55-825a-21ebfacaa264",              // occurrence, child of its host
  "inherits": { "type": "1ba1352c-f6a0-4b51-aebb-467acc43a45b" },
  "children": { "Body.frameMaterial": "b291bb49-…", "Body.glazingMaterial": "2b882fe9-…",
                "FootPrint@PLAN_VIEW": "68d9ee9e-…", "Void": "2fba17c9-…",
                "handle:sash1": "c79d1f0d-8531-5a03-ac5b-b70f4e291478", "handle:sash2": "2a29978f-…" },
  "attributes": { "bsi::ifc::class": { "code": "IfcWindow", "uri": "…" },
    "usd::xformop": { "transform": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[2.4,0,1.0,1]] },
    "ifclite::param::derived": {
      "inputsHash": "sha256-4d84…", "sourceHash": "sha256-8210…",
      "outputDigest": { "Body.frameMaterial": "sha256-…", "Body.glazingMaterial": "sha256-…",
                        "FootPrint@PLAN_VIEW": "sha256-5925…", "Void": "sha256-ed5c…" },
      "context": { "cut": { "height": 0.5 }, "handedness": "normal", "host": { "thickness": 0.3 } },
      "outputs": {}, "evaluator": "ifc-lite-param/0.1.0", "language": "ifcx-param/1.0", "tolerance": 1e-6 } } },

{ "path": "2fba17c9-4455-5fb0-82a6-34bf95ff799a",              // Void, baked from interface.voids
  "attributes": { "usd::usdgeom::mesh": { "…": "box x 0..1.5, y -0.01..0.31, z 0..1.2" },
                  "usd::usdgeom::visibility": { "visibility": "invisible" },
                  "ifclite::param::baked": { "representation": "Void", "outputDigest": "sha256-ed5c…" } } }
```

Representation child names are `<identifier>`, plus `@<targetView>` when the entry has one,
plus `.<part>` when the representation is split (by material input for solids, by void id
when a definition declares more than one void). Baked nodes are invisible when they are
`Void` or `BodyBase`. The window's `Void` depends on `host.thickness`, an instance context
value, so it is an occurrence child. A void that depends on no instance input or context is
a child of the type node and reaches occurrences through `inherits`, as in hello-wall.

**Rows.** Writing a row expands its `input` columns to explicit value keys on the type node
and its `property` columns to the named property keys, and records `ifclite::param::row`.
With `mustMatchRow` a validator checks the values equal the row.

**Reset to type.** Post-alpha a `DELETE` opinion (IFC5-development PR #105, unmerged);
in alpha the authoring layer removes its own override.

**Bake profile.** `{"representations": ["Body", "FootPrint"], "cutHeight": 1.5}` on the
project node. `Body` is always baked. The `viewCut` context's `height` is `cutHeight`
minus the elevation of the occurrence origin above its storey, so it is in the object frame
(0.5 m for the example window at 1.0 m).

**Embedded definitions.** A node whose path is UUIDv5(identity namespace,
`"definition/" + document digest`) carries `ifclite::param::definition`, a string holding
the canonical JSON. The digest is over the UTF-8 bytes of that string. Embedded definitions
are identified by digest only.

## Hashes

All hashes are SHA-256, written `sha256-<lowercase hex>`, over RFC 8785 bytes of the stated
preimage. Numbers in preimages are binary64 with `-0` written as `0`.

| Hash | Preimage | Used for |
|---|---|---|
| document digest | the canonical definition document, all bytes | pins (`ref`, slot `digest`, package `digest`) |
| evaluation digest | the canonical document minus `version`, `licence`, `outputGrant`, `migrations`, `flex` and every `label`, `description`, `ui` and `message` member, with each nested pin reduced to the definition or package id | `sourceHash`, body keys |
| `inputsHash` | `{"v": "ifcx-param-inputs/1", "attributes": A}` | stale check without an evaluator |
| `sourceHash` | `{"v": "ifcx-param-source/1", "language", "definitions", "packages", "values", "context", "cuts"}` | stale check by an evaluator |
| `outputDigest` | `{<payload key>: <payload value>}` of one baked node | integrity of stored geometry |
| body key | `{"v": "ifcx-param-body/1", "definitions", "representation", "bakeProfile", "values", "context", "cuts"}` | body sharing and result caches |

`inputsHash`. `A` holds, from the composed node, every attribute whose key is
`ifclite::param::ref`, `ifclite::param::row`, or starts with `ifclite::param::value::`,
`ifclite::param::bind::` or `ifclite::param::slot::`, keyed by full key. Absent keys are
omitted. `derived`, `baked` and `stale` are never included. Any reader can recompute it.

`sourceHash`, field by field:

- `language`: the root definition's language version.
- `definitions`: evaluation digests, root first, then each nested definition resolved for
  this evaluation in first-visit order of a depth-first walk over `use` ops in canonical
  document order, each listed once.
- `packages`: table name to package evaluation digest (the package without `property`
  columns), for packages read by `lookup`; `{}` otherwise.
- `values`: every declared input of the root, after defaults, normalised: quantities as SI
  doubles (angles in radians), integers, booleans, NFC strings, enums as member names,
  materials as node paths, slots as `{definition: "<id>", values}`, structured values in
  their IFCX encoding.
- `context`: binding name to provided field to normalised value, plus `handedness`
  (`normal` or `mirrored`). Values only, never node paths.
- `cuts`: for a host, one entry per hosted void, sorted by `child` then `void`:
  `{child: <occurrence path>, void: <Void child name>, digest: <Void outputDigest>,
  transform: <occurrence-to-host 4×4>}`. Otherwise `[]`.

A plain (non-parametric) host's `sourceHash` is over
`{"v": "ifcx-param-source/1", "base": <BodyBase outputDigest>, "cuts"}`.

`outputDigest`. The payload keys are `usd::usdgeom::mesh` and `usd::usdgeom::basiscurves`.
The digest covers the stored bytes projection: the payload values as stored, so it proves
integrity, not geometric equivalence. The derived record's `outputDigest` maps each stored
representation child name to its digest; there is no aggregate. The node's own
`ifclite::param::baked.outputDigest` repeats it.

Body key. `definitions` as in `sourceHash`; `representation` is the child name;
`bakeProfile` the project's normalised profile; `values` and `context` only the inputs and
context fields that reach that representation's ops, computed from the DAG. Baked node
path = UUIDv5(identity namespace, `"baked/" + <body key hex>`). Equal body keys share one
node. A plain host's `Body` and `BodyBase` paths are UUIDv5(identity namespace,
`<host path> + "/" + <child name>`).

**What hashes prove.** Consistency, not correctness. A matching `sourceHash` says the
record was made from these inputs; a matching `outputDigest` says the payload is the one
the record names. Neither says the geometry is right. "Verified" is a local result: a
reader re-evaluates and compares the meshes within a tolerance it chooses
([ADR 0016](adr/0016-conformance-and-second-implementation.md)). It is never stored. The
stored `tolerance` is informational. Result caches keyed by `sourceHash` or body key hold
only output this evaluator computed.

**Layer hashing.** The derived record and the `baked` marker are ordinary hashed layer
data. Canonical layer hashing omits only the payload attributes of nodes that carry
`ifclite::param::baked`; `outputDigest` binds them, and a registry or store checks each
payload against it when it accepts a layer. So a layer id covers geometry transitively
([ADR 0008](adr/0008-always-baked-geometry.md) has the code changes).

## Hosts and cutting

Three stages, scheduled by param-runtime
([ADR 0029](adr/0029-runtime-ownership-and-performance.md)), so no cycle arises:

1. **Host evaluation** produces the uncut body, stored as `BodyBase`, and the host's
   `interface.outputs` (a wall's `thickness`), recorded in its derived record's `outputs`.
2. **Opening evaluation** reads the host's outputs through context and produces each
   opening's `Void`.
3. **Cutting** produces `Body` = `BodyBase` minus every hosted `Void` at its
   occurrence-to-host transform, in sorted child-path order. The same list enters the
   host's `sourceHash` as `cuts`.

The writer that adds, moves or deletes an opening, or changes a host, cuts and writes the
host's `Body` and derived record in the same write. Readers never cut on load. An
evaluating reader may re-cut in memory when the stored `cuts` differ from the composed
voids and transforms. Moving an opening changes its transform and so the host's
`sourceHash`. A plain host has no `BodyBase` until its first cut, when the writer stores the
uncut body. Adding a void to a plain host without `BodyBase` cuts its stored `Body`; moving
or deleting one needs `BodyBase`, and without it the writer reports a diagnostic and leaves
the host untouched. IFC export writes the uncut `BodyBase` with `IfcOpeningElement`,
`IfcRelVoidsElement` and `IfcRelFillsElement`, the opening placed relative to the host and
not spatially contained; with no `BodyBase`, the cut body is exported and the loss stated
([ADR 0015](adr/0015-ifc4-export.md)).

## Evaluation and errors

1. **Intake.** Caps on embedded definition strings and baked meshes apply before
   allocation.
2. **Resolve** each pinned definition and package from the file bundle, then the
   content-addressed cache; a network fetch only as an explicit policy-gated step
   ([ADR 0027](adr/0027-definition-resolution-and-trust.md)). The trust policy lists exact
   digests, transitive slot dependencies included. A missing or untrusted definition
   leaves the baked geometry shown with a diagnostic.
3. **Load.** Check the digest on the raw bytes, parse with a depth cap, reject bytes that
   are not in canonical form, typecheck (dimensions included), reject cycles in `derived`,
   `datums`, op references and bindings, and compute the static cost, charging every
   expanded `use`.
4. **Resolve values and context.** Composed value and slot keys, defaults for missing keys,
   then context: the parent host (its `interface.outputs` if parametric, else the declared
   attribute), `bind` keys, the view cut from the bake profile, joins from the join seam,
   `handedness`. An instance override of a type-scoped input is a validation error. Ranges
   are checked; steps on lengths are checked on the shortest round-trip decimal of the
   stored double in exact rationals; steps on angles are checked by the writer on the
   declared-unit decimal before conversion.
5. **Derived, datums, checks** in dependency order. A failed `error` check stops
   evaluation; a failed `warning` check is a diagnostic.
6. **Geometry** per representation in the bake profile, `Body` always. An op whose `when`
   is false yields nothing and its arguments are not evaluated.
7. **Mesh** in an isolatable, cancellable worker, metered by intermediate primitives and
   kernel steps. Curves use the fixed segment-count rules.
8. **Cut** hosts, as above.
9. **Emit** atomically: baked nodes, derived record, properties, `ifc` attributes, generated
   children, diagnostics. A fatal error writes nothing; the stored body stays and the owning
   writer may set `ifclite::param::stale` to `failed`.

**Error model** ([ADR 0004](adr/0004-expression-language.md)). An error value propagates
strictly. `if`, `switch`, `&&` and `||` evaluate lazily left to right. Errors: a non-finite
result, division or `mod` by zero, `sqrt` of a negative, integer overflow past ±(2^53 − 1),
`count` outside `0..max`, a duplicate or malformed key, an exact `lookup` miss, `at` out of
range, reading an unbound optional context, a string or list over its cap. An error that
reaches a geometry argument, an `ifc` or property value, or an `error` check stops
evaluation as in step 5.

**Federation** ([ADR 0008](adr/0008-always-baked-geometry.md)). A party writes derived
records and baked nodes only for nodes in its own layers. Instances another party's type
edit stales stay stale in storage; evaluating readers re-evaluate them in memory under
budget and show current, pending or failed; the owner rebakes at its next save.

## Resource accounting

Limits, phases and errors are in [ADR 0026](adr/0026-resource-limits.md): static cost
charges every expanded `use`; lookup scans, text and list bytes are metered before
allocation; kernel work is metered and cancellable; intake caps cover embedded definitions
and baked meshes; per-file budgets sit beside per-instance ones.

## Fragments

### `use` and slots

`use` inserts another definition. It has a required `id`, and either `ref`
(`{definition: "<id>@<version>", digest}`) or `slot` (the name of a slot input). `values`
binds the nested inputs with expressions in the parent scope; `context` passes bindings
only when listed (`{"host": "= host"}`); `at` places it. `shared: true` makes the result a
child element with its own class, pin, values and baked `Body`; otherwise its geometry
merges into the parent's representations. A slot input declares an IFC class and the
inputs and ports a candidate must have; its value is a slot value
`{definition, digest, values}` in the definition and in IFCX. Mirroring a `use` passes
`handedness: mirrored`; the child is placed at the reflected frame with local x negated,
so its placement stays rigid, and its mesh is baked mirrored
([ADR 0019](adr/0019-nested-definitions-and-slots.md),
[ADR 0025](adr/0025-geometric-types-and-transforms.md)).

### Generated identity

Every `element` and `use` op has a required `id`. A generated child's path is
UUIDv5(identity namespace, `<parent path> "/" <op id>` plus `"/" <key>` for each enclosing
`repeat`, outermost first), over UTF-8. The identity namespace is
`6694cf7f-4e93-5e1a-b699-8a6a365d411b`, which is UUIDv5(URL namespace,
`urn:ifcx-param:identity:1`). The child's name in its parent's `children` is `<op id>`,
plus `:<key>` per enclosing repeat. Keys match `[A-Za-z0-9_.-]{1,64}`. `group`, `place`,
`mirror` and `switch` add nothing to identity; placing one `use` twice is a duplicate-key
error. Elements may nest; the parent path is then the enclosing element's path. The IFC
GlobalId is the path's 128 bits in the IFC base-64 form: `handle:sash1` of the example has
path `c79d1f0d-8531-5a03-ac5b-b70f4e291478` and GlobalId `37dHyDXJ5Q0wnRjmzEAHHu`. A key
built from the index alone gets a lint warning unless the repeat says `"keyKind":
"ordinal"` (stair steps, railing posts). When an evaluation no longer produces a key, the
writer deletes that child in its own layer and reports it
([ADR 0012](adr/0012-bounded-iteration-and-generated-identity.md),
[ADR 0020](adr/0020-child-elements.md)).

[examples/railing.json](examples/railing.json) shows posts and nested balusters.

### Layer set and join clips

A `layerSet` value lists layers exterior first, each with name, material, thickness and
function. `sweepLayers` sweeps one rectangle per layer along `path`; layers stack from
`offset` towards −Y of the path frame. A join is `{end: start | end, plane: {point,
normal}, mode: butt | miter}`; the `joins` context provides a list of them, computed by the
M3 join seam from both members' declared anchors. Solid ops take `clips: list<plane>`; a
clip keeps the side the normal points away from. Layer-priority cleanup (core joins core,
finishes wrap) is out of v1 ([ADR 0021](adr/0021-materials-and-layer-sets.md)). From
[examples/wall.json](examples/wall.json):

```json
{ "id": "layers", "op": "sweepLayers", "layers": "= buildUp", "path": "= axis", "height": "= height",
  "offset": "= refOffset", "clips": "= map(joins, j => j.plane, 8)",
  "at": { "origin": [{"q": "0", "u": "m"}, {"q": "0", "u": "m"}, "= bottomZ"] } }
```

### Ports

`interface.ports` maps a port id to `{frame, domain, flow, system?, connection, size}`. The
frame's `axis` points out of the object. `domain` maps to `IfcDistributionPort.PredefinedType`
(`PIPE`, `DUCT`, `CABLE`, ...), `flow` to `FlowDirection`, `system` to `SystemType`;
`connection` and `size` become port properties
([ADR 0011](adr/0011-object-interface-anchors-ports-voids.md),
[examples/pipe-elbow.json](examples/pipe-elbow.json)).

### Tables and data packages

A table has typed `columns` and `rows` keyed by a row id. A column's `role` is `input`
(type from the input; a row expands to that value key), `property` (with `type`, target
`property` key and `uri`; a row writes it on the type node) or `lookup` (with `type`; read
by `lookup`). Columns marked `"key": true` are the lookup keys: `lookup(table, keys,
column, mode)` takes one key value per key column in declared order; `exact` compares with
`==`, `nearest` and `range` take one numeric key column. The result type is the column's
type, known at load because `column` must be a string literal. A table may instead be a
separate data package, pinned as `{"package": "<id>@<version>", "digest"}`, whose document
holds the columns and rows; package migrations add `renameRow` and `removeRow → mapTo`.
Property columns in a package never change the definition digest or any `sourceHash`. See
[examples/interior-door-catalog.json](examples/interior-door-catalog.json).

### Datums

A datum is a plane normal to x, y or z, or an axis where two such planes meet, in a named
frame: the object frame by default, or a frame datum given by `in`. A frame datum is
`{"frame": <frame>}` and may be derived from expressions, such as a stair's pitch frame.
Planes are defined by `plane` + `at`, `offset` + `by`, `midpoint` of two parallel planes,
or `mirror` of one plane about another. An `offset` whose `by` is a single input reference
is a labelled dimension the viewer draws with a grip. A datum may be used only where
coordinates are in its frame (an op's coordinates, or an `at` evaluated in that frame);
elsewhere it is a load error. Datums target catalog products, openings and framed
assemblies; path-driven systems use path functions instead
([ADR 0023](adr/0023-datums-authoring-without-solver.md)). From
[examples/stair.json](examples/stair.json):

```json
"pitchFrame": { "frame": { "origin": [{"q": "0", "u": "m"}, {"q": "0", "u": "m"}, {"q": "0", "u": "m"}],
                           "rotate": { "axis": [1, 0, 0], "angle": "= pitch" } } },
"stringerTop": { "plane": "z", "in": "pitchFrame", "at": "= riser" }
```
