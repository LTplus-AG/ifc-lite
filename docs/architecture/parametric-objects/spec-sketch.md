# ifcx-param spec sketch

**Altitude.** This is a design sketch, not the specification. It fixes every name, key, hash
preimage and rule the ADRs use and shows them on worked examples. The normative text
grammar, operator and unit tables, the op catalogue with every field, exact hash byte
vectors, record schemas and conformance vectors are M0 deliverables, listed in the
[plan](plan.md#milestones). Where this sketch and an ADR state the same rule, the ADR is the
short form and this sketch has the detail. Full example files are in
[examples/](examples/README.md).

## Releases

One specification, released in stages. Every section below says the first release it
applies to.

| Release | Scope | Milestones | In this sketch |
|---|---|---|---|
| v1.0 | Catalog products: definitions, typed values, tables and data packages, `lookup`, ports, envelopes, materials, `use` and `element` without repeat keys, `when`/`switch`/`repeat` on geometry, geometric types, hashes, baked geometry, resolution and trust, resource profile, IFC4 and IFC4.3 export | M0, M0.5, M1a to M1d | Part 1, complete on its own |
| v1.1 | Hosted openings: host context, voids, `BodyBase`/`Body` cutting, keyed `repeat` that produces children, view cut, authored 2D, datums | M2 | Part 2 |
| v1.2 | Layered and linear systems: paths, layer sets, profile sets, joins | M3 | Part 3, design direction only |
| v1.3 | Generative assemblies: nested `repeat` over `element`, stairs, railings, curtain walls | M4 | Part 3, design direction only |

# Part 1. Catalog products

## Definition documents

*Release: v1.0.*

A definition is one JSON document. It declares `form`: `"source"` (expressions as text,
what authors write) or `"canonical"` (expressions as AST nodes, what is published, pinned
and hashed). Its members fall into layers:

| Layer | Members | In the evaluation digest |
|---|---|---|
| Identity | `form`, `id`, `version`, `language`, `class`, `manufacturer`, `uri`, `licence`, `outputGrant` | `form`, `id`, `language`, `class` |
| Parameters | `enums`, `inputs`, `tables` | yes, without the metadata listed under [Hashes](#hashes) |
| Context | `context` | yes |
| Logic | `derived`, `checks`, `datums` | yes, without check `message` |
| Output | `representations`, `interface`, `properties`, `ifc` | yes |
| Metadata | `migrations`, `flex` | no |

The definition id is `<dns-name>/<path>` (lowercase; DNS labels `[a-z0-9-]`, path segments
`[a-z0-9][a-z0-9-]*`). `manufacturer` names the publisher as it should appear on schedules.
`uri` is the https URL at which an index serves this version. Both are required for
publication and travel to every type node and export (see
[Tables and data packages](#tables-and-data-packages)). Input, enum member and op ids match
`[a-z][A-Za-z0-9]*`. Inputs, derived values, datums, tables, enums and context names share
one namespace; a duplicate is a load error. Op ids are unique within the definition and live
in their own namespace.

## Expression forms

*Release: v1.0.*

**Source form.** In a field that accepts expressions, a string that begins with `=` is
expression text in the normative text grammar; any other value is a typed literal. A
literal string that must begin with `=` is written as an expression: `"= \"=x\""`.

**Canonical form.** Text is not allowed. An expression position holds either an AST node,
an object whose only members are `op` and `args`, or a typed literal. No typed literal has
an `op` member, so the two never collide. A literal string beginning with `=` is stored as
is.

Fields that accept only literals: `default`, `range`, `step`, `max`, table cells, `flex`,
`migrations`, `label`, `message`, `description`, and in `ui` the members `group`, `order`,
`tooltip`, `hidden` and `readOnly`. In `ui`, only `enabled` and `visible` accept
expressions. Every other value field accepts expressions.

| Typed literal | Meaning |
|---|---|
| `{"q": "900", "u": "mm"}` | quantity; `q` is an exact decimal string, `u` a unit spelling ([ADR 0005](adr/0005-units-in-type-system.md)) |
| `2`, `true`, `"text"` | integer, boolean, string (NFC, code-point semantics) |
| `{"enum": "DN", "member": "dn25"}` | enum member |
| `{"uri": "…"}` | material reference by dictionary URI |
| `[0, -1, 0]` | dimensionless vector; a point is a list of three lengths, each a literal or an expression |

Every AST node has one shape, `{"op": <name>, "args": [...]}`. Leaves are `lit` (one typed
literal), `ref` (a name and optional field path) and, inside `get` and `lambda`, bare name
strings. Operators use their symbol as `op` (`+ - * / < <= > >= == != && || !`, `neg` for
unary minus); functions use their name; a list is `list`. `"= wasteDiameter <= depth / 4"`
is stored as:

```json
{"op": "<=", "args": [
  {"op": "ref", "args": ["wasteDiameter"]},
  {"op": "/", "args": [{"op": "ref", "args": ["depth"]}, {"op": "lit", "args": [4]}]}]}
```

`host.thickness` lowers to `{"op": "ref", "args": ["host", "thickness"]}`, `DN.dn25` to
`{"op": "lit", "args": [{"enum": "DN", "member": "dn25"}]}`, `at(xs, i).thickness` to
`{"op": "get", "args": [<at node>, "thickness"]}` and `l => l.thickness` to
`{"op": "lambda", "args": ["l", <body>]}`.

Typing in brief ([ADR 0004](adr/0004-expression-language.md)): an integer mixed with a
quantity promotes to a dimensionless quantity; `integer / integer` is a dimensionless
quantity; `floor`, `ceil` and `round` of a dimensionless quantity give an integer; `if` and
`switch` branches unify the same way; comparisons need equal dimensions; `atan2` of two
equal dimensions gives an angle; enums compare only with their own type. Every expression
result normalises `-0` to `+0`.

## Worked example: a wall-hung basin

*Release: v1.0.*

Object frame ([ADR 0011](adr/0011-object-interface-anchors-ports-voids.md)): right-handed,
Z up, origin on the wall face at the rim, centred on the basin; X along the width, Y from
the wall into the room. The occurrence's placement sets the rim height. This is
[examples/wall-basin.json](examples/wall-basin.json), in source form:

```json
{
  "form": "source",
  "id": "example.org/sanitary/wall-basin",
  "version": "1.0.0",
  "language": "ifcx-param/1.0",
  "class": "IfcSanitaryTerminal",
  "manufacturer": "Example Sanitary Ltd",
  "uri": "https://example.org/ifcx-param/sanitary/wall-basin/1.0.0.json",
  "licence": "Apache-2.0",
  "outputGrant": "ifcx-param-output-1.0",

  "inputs": {
    "width": { "type": "length", "default": {"q": "600", "u": "mm"},
               "range": [{"q": "400", "u": "mm"}, {"q": "900", "u": "mm"}], "step": {"q": "10", "u": "mm"},
               "schedulable": true, "uri": "https://example.org/dict/prop/BasinWidth",
               "label": {"en": "Width", "de": "Breite"}, "ui": {"group": "dimensions", "order": 1} },
    "depth": { "type": "length", "default": {"q": "450", "u": "mm"},
               "range": [{"q": "300", "u": "mm"}, {"q": "600", "u": "mm"}], "step": {"q": "10", "u": "mm"},
               "schedulable": true, "uri": "https://example.org/dict/prop/BasinProjection",
               "label": {"en": "Projection from the wall", "de": "Ausladung"}, "ui": {"group": "dimensions", "order": 2} },
    "bowlHeight": { "type": "length", "default": {"q": "160", "u": "mm"},
                    "range": [{"q": "100", "u": "mm"}, {"q": "250", "u": "mm"}], "label": {"en": "Bowl height"} },
    "wasteDiameter": { "type": "length", "default": {"q": "32", "u": "mm"}, "label": {"en": "Waste outlet diameter"} },
    "tailLength": { "type": "length", "default": {"q": "300", "u": "mm"},
                    "range": [{"q": "100", "u": "mm"}, {"q": "500", "u": "mm"}], "label": {"en": "Waste tail length"} },
    "material": { "type": "material",
                  "default": {"uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/CERAMIC"} }
  },

  "tables": {
    "sizes": { "catalog": "example.org/sanitary/wall-basin-catalog", "mustMatchRow": true }
  },

  "derived": {
    "wasteY": { "type": "length", "expr": "= depth / 2" },
    "tailBottom": { "type": "length", "expr": "= -(bowlHeight + tailLength)" }
  },

  "checks": {
    "wasteFits": { "expr": "= wasteDiameter <= depth / 4", "severity": "error",
                   "message": {"en": "Waste outlet too large for the bowl"} }
  },

  "representations": [
    { "identifier": "Body", "ops": [
      { "id": "bowl", "op": "block", "material": "= material",
        "x": ["= -width / 2", "= width / 2"], "y": [{"q": "0", "u": "m"}, "= depth"], "z": ["= -bowlHeight", {"q": "0", "u": "m"}] },
      { "id": "tail", "op": "extrude", "material": "= material",
        "profile": { "op": "circle", "radius": "= wasteDiameter / 2" },
        "at": { "origin": [{"q": "0", "u": "m"}, "= wasteY", "= -bowlHeight"], "axis": [0, 0, -1], "refDirection": [1, 0, 0] },
        "depth": "= tailLength" }
    ] }
  ],

  "interface": {
    "anchors": { "wallCentre": { "point": [{"q": "0", "u": "m"}, {"q": "0", "u": "m"}, {"q": "0", "u": "m"}] } },
    "ports": {
      "waste": { "frame": { "origin": [{"q": "0", "u": "m"}, "= wasteY", "= tailBottom"],
                            "axis": [0, 0, -1], "refDirection": [1, 0, 0] },
                 "domain": "PIPE", "flow": "SOURCE", "system": "DRAINAGE", "connection": "compression", "size": "= wasteDiameter" },
      "supply": { "frame": { "origin": [{"q": "0", "u": "m"}, {"q": "60", "u": "mm"}, "= -bowlHeight"],
                             "axis": [0, 0, -1], "refDirection": [1, 0, 0] },
                  "domain": "PIPE", "flow": "SINK", "system": "DOMESTICCOLDWATER", "connection": "G1/2", "size": {"q": "15", "u": "mm"} }
    },
    "envelopes": { "installation": { "kind": "installation", "op": "block",
                                     "x": ["= -width / 2", "= width / 2"], "y": [{"q": "0", "u": "m"}, "= depth"],
                                     "z": ["= tailBottom", {"q": "0", "u": "m"}] } }
  },

  "properties": { "bsi::ifc::prop::Width": "= width", "bsi::ifc::prop::Depth": "= depth" },

  "ifc": { "type": { "PredefinedType": "WASHHANDBASIN" } },

  "flex": [
    { "values": { "width": {"q": "500", "u": "mm"}, "depth": {"q": "400", "u": "mm"} },
      "expect": { "derived": { "wasteY": {"q": "200", "u": "mm"}, "tailBottom": {"q": "-460", "u": "mm"} },
                  "checks": { "wasteFits": "pass" } } },
    { "values": { "depth": {"q": "300", "u": "mm"}, "wasteDiameter": {"q": "90", "u": "mm"} },
      "expect": { "checks": { "wasteFits": "fail" }, "geometry": "none" } }
  ]
}
```

Its catalog is a separate data package,
[examples/wall-basin-catalog.json](examples/wall-basin-catalog.json) (canonical), with rows
`B500`, `B600` and `B700`, two `input` columns (`width`, `depth`) and one `article` column.

Conventions. `representations` is a list of `{identifier, targetView?, when?, ops}`;
entries with the same identifier and view merge in list order. A profile lies in the local
xy plane of its op's `at`, lower-left corner (rectangles) or centre (circles) at the
profile `origin`, default 0. In `at`, local x is `refDirection`, local z is `axis`, local y
is `axis × refDirection`; an `at` with only `origin` keeps the parent's axes. `emit: false`
ops are drawn only where a `place` or `mirror` names them. A switch member with no case
yields nothing. `ifc.type` sets attributes of the exported IFC type entity and
`ifc.occurrence` those of the occurrence; an attribute the target schema lacks is skipped.

Why it type-checks. Every input is a length or a material. `wasteY` is a length divided by
an integer; `tailBottom` negates a sum of lengths. `wasteFits` compares two lengths. Port
origins are lists of three lengths, axes are dimensionless vectors, `size` is a length.

By hand, row `B600`: the bowl is a 0.6 × 0.45 × 0.16 m block from z −0.16 to 0; the tail is
a 32 mm cylinder from z −0.16 down to −0.46 at y 0.225; the waste port sits at
(0, 0.225, −0.46) pointing down. Volume ≈ 0.0432 + 0.00024 m³. `wasteFits`:
0.032 ≤ 0.1125, pass. The second flex case fails it (0.09 > 0.075), so nothing is baked.
The baked mesh in [catalog-products.ifcx](examples/catalog-products.ifcx) has these
extents and volume (examples README, "What was run").

## Tables and data packages

*Release: v1.0.*

A table has typed `columns`, `rows` keyed by a row id, and optionally `keys`, the ordered
list of lookup key column ids. A column's `role` is:

| Role | Meaning |
|---|---|
| `input` | type from the input; writing a row sets that input's value key |
| `property` | with `type`, target `property` key and `uri`; writing a row sets that property on the type node |
| `article` | the row's article number; writing a row sets `articleNumber` in `ifclite::param::catalog` |
| `lookup` | with `type`; read only by `lookup` |

`lookup(table, keys, column, mode)` takes one key value per entry of the table's `keys`
list, in that order. `exact` compares with `==`; `nearest` and `range` take one numeric key
column. The result type is the column's type, known at load because `column` must be a
string literal. Canonicalisation sorts object members, so column order never carries
meaning; `keys` is a list for that reason.

A table may live in a separate data package, a canonical document with `package`,
`version`, `for`, `language`, `licence`, `outputGrant`, `columns` and `rows`. Who pins it
depends on what reads it:

* **Lookup package.** The definition declares `{"package": "<id>@<version>", "digest"}`.
  Only packages whose `lookup` columns evaluation reads are pinned here.
* **Catalog package.** The definition declares `{"catalog": "<package id>",
  "mustMatchRow"?}`. The type node pins the exact version in `ifclite::param::catalog`
  (`package`, `digest`). Evaluation never reads a catalog package: its `input` columns
  arrive as value keys. With `mustMatchRow`, a validator checks that the type node's
  values equal the named row of the pinned package.

A price or article change is a new package version. The writer repins the type nodes that
use it and rewrites the properties and `articleNumber` it copied. No definition pin,
`inputsHash` or `sourceHash` changes. Package migrations add `renameRow` and
`removeRow → mapTo`.

**Catalog fields.** Every type node written from a definition carries
`ifclite::param::catalog` with `manufacturer` and `uri` copied from the definition, and
`articleNumber` when the row came from a table with an `article` column. These fields are
attribution inside the data; nothing reports their use. Export keeps them
([ADR 0015](adr/0015-ifc4-export.md)).

## Ports

*Release: v1.0.*

`interface.ports` maps a port id to `{frame, domain, flow, system?, connection, size}`. The
frame's `axis` points out of the object. `domain` maps to `IfcDistributionPort.PredefinedType`
(`PIPE`, `DUCT`, `CABLE`, ...), `flow` to `FlowDirection`, `system` to `SystemType`;
`connection` and `size` become port properties. The derived record repeats the evaluated
ports in the object frame (`ports`, SI values), so a reader can connect objects without an
evaluator ([ADR 0011](adr/0011-object-interface-anchors-ports-voids.md),
[examples/pipe-elbow.json](examples/pipe-elbow.json),
[examples/wall-basin.json](examples/wall-basin.json)).

## IFCX carrier

*Release: v1.0.*

Keys use the publisher prefix `ifclite::param::` until buildingSMART adopts the namespace
([ADR 0002](adr/0002-ifcx-extension-namespace.md)). The `definitionKey` is derived from the
definition id: reversed DNS labels joined by `.`, then `::`, then the path segments joined
by `.`. `example.org/sanitary/wall-basin` gives `org.example::sanitary.wall-basin`.

| Key | Schema | Meaning |
|---|---|---|
| `ifclite::param::value::<definitionKey>::<inputId>` | generated | one input value |
| `ifclite::param::slot::<definitionKey>::<inputId>` | generated | one slot value |
| `ifclite::param::bind::<definitionKey>::<contextName>` | generated | a non-parent context binding (v1.1) |
| `ifclite::param::ref` | core | the pin: `{definition: "<id>@<version>", digest}` |
| `ifclite::param::row` | core | the row a writer expanded |
| `ifclite::param::catalog` | core | on a type node: `{manufacturer, uri, articleNumber?, package?, digest?}` |
| `ifclite::param::derived` | core | the derived record |
| `ifclite::param::baked` | core | marks a baked node: `{outputDigest}` |
| `ifclite::param::bakeProfile` | core | on the project node: `{representations, cutHeight?}` |
| `ifclite::param::definition` | core | an embedded canonical document (definition or data package) as one string |
| `ifclite::param::stale` | core | `{status: stale \| failed, reason}` set by the owning writer |

**Types and occurrences.** A type node carries the class, `ref`, `catalog`, `row`, the value
keys a writer set and the type-scoped `properties`. An occurrence inherits its type through
the edge named after its class: drop `Ifc`, lower-case the first letter, append `Type`
(`IfcWindow` gives `windowType`, `IfcSanitaryTerminal` gives `sanitaryTerminalType`), as
in hello-wall. Materials are inherited through `material`. The derived record and the
baked children sit on each occurrence; equal bakes share one baked node by content path
(see [Hashes](#hashes)), so nothing is gained by putting them on the type.

**Core schema.** Published once by ifcx-param, version 1; exact JSON in
[catalog-products.ifcx](examples/catalog-products.ifcx). `derived` is an Object with
`inputsHash` (String, optional), `sourceHash`, `outputDigest` (Object: child name to
digest), `context`, `outputs` and `ports` (Objects, optional), `cuts` (Array, optional),
`baseKnown` (Boolean, optional), `evaluator`, `language` and `tolerance` (optional).

**Generated schema.** Produced from the pinned definition: one entry per input. An input's
type, including an enum's option list, is fixed for its id: changing it needs a new id and
a `rename` migration. Complete for the basin:

| Key suffix after `ifclite::param::` | dataType |
|---|---|
| `value::org.example::sanitary.wall-basin::` + `width`, `depth`, `bowlHeight`, `wasteDiameter`, `tailLength` | Real, quantityKind Length |
| `value::org.example::sanitary.wall-basin::material` | Object `{ref: String}` |

An enum input is `Enum` with its options; an angle is `Real`, quantityKind `PlaneAngle`; a
slot is Object `{definition: String, digest: String, values?: Object}`.

**Schemas in files.** A file inlines every schema it uses, the stock `bsi::` and `usd::`
entries included, so it validates through a single-file load with nothing fetched. A file
lists no import whose URL does not serve content. A validator that knows ifcx-param
regenerates the core and generated schemas from the pinned definitions and rejects a file
whose inline copy differs. Offline validation disables document-driven imports. With an
unresolved definition, a reader treats the object as baked only and does not trust its
inline generated schema.

**Structured values** use alpha Object and Array schemas. Numbers are SI; angles are
radians.

| Type | IFCX value |
|---|---|
| point, vector | Array of 3 Real |
| frame | Object `{origin: point, axis: vector, refDirection: vector}` |
| material | Object `{ref: "<material node path>"}` |
| slot value | Object `{definition: "<id>@<version>", digest, values: {<inputId>: value}}` |
| binding (v1.1) | Object `{node: {ref: "<path>"}, anchor?: String}` |
| path, layerSet (v1.2) | see [Part 3](#v12-layered-and-linear-systems) |

**Nodes.** Abbreviated from [catalog-products.ifcx](examples/catalog-products.ifcx); digests
are shortened here only.

```jsonc
{ "path": "f0a59a2d-77de-54d5-8145-ee357aaf21d8",               // type node, row B600
  "attributes": {
    "bsi::ifc::class": { "code": "IfcSanitaryTerminal", "uri": "…" },
    "bsi::ifc::prop::TypeName": "B600",
    "ifclite::param::ref": { "definition": "example.org/sanitary/wall-basin@1.0.0", "digest": "sha256-d1ff…" },
    "ifclite::param::row": "B600",
    "ifclite::param::catalog": { "manufacturer": "Example Sanitary Ltd", "uri": "https://example.org/…/1.0.0.json",
      "articleNumber": "WB-600-450", "package": "example.org/sanitary/wall-basin-catalog@2026.1.0", "digest": "sha256-436a…" },
    "ifclite::param::value::org.example::sanitary.wall-basin::width": 0.6,
    "ifclite::param::value::org.example::sanitary.wall-basin::depth": 0.45,
    "ifclite::param::value::org.example::sanitary.wall-basin::material": { "ref": "a243b7a1-…" },
    "bsi::ifc::prop::Width": 0.6, "bsi::ifc::prop::Depth": 0.45 } },

{ "path": "039e09fd-5c07-5fb4-887b-a3f57836d52d",               // occurrence
  "inherits": { "sanitaryTerminalType": "f0a59a2d-77de-54d5-8145-ee357aaf21d8" },
  "children": { "Body": "26b0b80a-852a-5dfc-a30c-56144eaf7433" },
  "attributes": { "bsi::ifc::class": { "code": "IfcSanitaryTerminal", "uri": "…" },
    "usd::xformop": { "transform": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[1,0,0.85,1]] },
    "ifclite::param::derived": { "inputsHash": "sha256-8416…", "sourceHash": "sha256-bdd7…",
      "outputDigest": { "Body": "sha256-df8d…" },
      "ports": { "waste": { "frame": { "origin": [0, 0.225, -0.45999999999999996], "axis": [0,0,-1], "refDirection": [1,0,0] },
                            "domain": "PIPE", "flow": "SOURCE", "system": "DRAINAGE", "connection": "compression", "size": 0.032 },
                 "supply": { … } },
      "evaluator": "ifc-lite-param/0.1.0", "language": "ifcx-param/1.0", "tolerance": 1e-06 } } },

{ "path": "26b0b80a-852a-5dfc-a30c-56144eaf7433",               // baked Body, shared by both B600 occurrences
  "inherits": { "material": "a243b7a1-…" },
  "attributes": { "usd::usdgeom::mesh": { "faceVertexIndices": [ … ], "points": [ … ] },
                  "ifclite::param::baked": { "outputDigest": "sha256-df8d…" } } }
```

Baked child names are `<identifier>`, plus `@<targetView>` when the entry has one, plus
`.<part>` when the representation is split. Solids split by part: an op whose `material` is
a bare reference to a material input belongs to the part named after that input; any other
`material` expression needs an explicit `part` on the op. A representation whose solids
resolve to one part is stored unsplit, as `Body`. Each part's node inherits its material
node.

**Embedded documents.** A canonical definition or data package travels in a file as a node
carrying `ifclite::param::definition`, a string holding the canonical JSON. The node is a
child of the project named `definition:<hex digest>`; its path is UUIDv5(identity
namespace, `"definition/" + document digest`). The digest is over the UTF-8 bytes of that
string. Embedded documents are identified by digest only.

**Bake profile.** `{"representations": ["Axis", "Body"]}` on the project node. `Body` is
always baked. The effective profile of a definition is `Body` plus the listed identifiers it
declares, sorted, plus `cutHeight` when it declares a view cut (v1.1). The elbow's is
`["Axis", "Body"]`, the basin's `["Body"]`.

**Rows.** Writing a row is described under [Tables and data packages](#tables-and-data-packages)
and records `ifclite::param::row`.

**Reset to type.** Post-alpha a `DELETE` opinion (IFC5-development PR #105, unmerged); in
alpha the authoring layer removes its own override.

## Hashes

*Release: v1.0.*

All ifcx-param hashes are SHA-256 over RFC 8785 bytes of the stated preimage, written
`sha256-<lowercase hex>` everywhere, `integrity` fields included. Numbers in preimages are
binary64 serialised as RFC 8785 does (ECMAScript form, so `1.0` is `1`). `rust/param`
computes all of them; a small TypeScript module in `packages/ifcx` computes `inputsHash`
for readers without an evaluator. ifc-lite's own layer ids keep their existing scheme and
are not part of the standard.

| Hash | Preimage | Used for |
|---|---|---|
| document digest | the canonical document, all bytes | pins (`ref`, slot `digest`, package `digest`) |
| evaluation digest | the canonical definition minus metadata (below) | `sourceHash` |
| package evaluation digest | the canonical package minus `version`, `licence`, `outputGrant`, `migrations`, `label`, `description`, and its `property` and `article` columns and cells | `sourceHash` of definitions that look it up |
| `inputsHash` | `{"v": "ifcx-param-inputs/1", "attributes": A}` | recheck trigger without an evaluator |
| `sourceHash` | `{"v": "ifcx-param-source/1", "language", "definition", "uses", "packages", "bakeProfile", "values", "context", "cuts"}` | stale check by an evaluator |
| `outputDigest` | `{"attributes", "inherits"}` of one baked node, without its `ifclite::param::baked` marker | byte consistency of stored geometry; baked node path |
| body key | as `sourceHash`, restricted to what reaches one representation, plus `representation` | local result caches only; never stored, never an identity |

**Evaluation digest.** Metadata is removed only at these locations, never by key name
elsewhere: top-level `version`, `licence`, `outputGrant`, `migrations`, `flex`, `label`,
`description`, `manufacturer`, `uri`; `label`, `description` and `ui` of each input;
`message` of each check; `property` and `article` columns and their cells in inline tables.
Pins reduce to ids: a `use` op's `ref` becomes `{definition: "<id>"}`, a slot default
keeps `definition` as the id and drops `digest`, a lookup package keeps `package` as the id
and drops `digest`. The resolved versions enter `sourceHash` through `uses` and `packages`.

**`inputsHash`.** `A` holds, from the composed node, every attribute whose key is
`ifclite::param::ref`, `ifclite::param::row`, or starts with `ifclite::param::value::`,
`ifclite::param::bind::` or `ifclite::param::slot::`, keyed by full key. Absent keys are
omitted. A reader without an evaluator can detect one thing with it: the raw inputs on this
node changed since the bake. It cannot detect a change to the bake profile, a data package,
a host or its cuts, or the content behind a pin. Those need an evaluator. A mismatch is a
recheck trigger, not an error: an evaluating writer recomputes `sourceHash`; if it is
unchanged (a metadata-only repin, for example), the writer refreshes `inputsHash` without
re-meshing; otherwise the object is stale.

**`sourceHash`**, field by field:

- `language`: the root definition's language version.
- `definition`: the root's evaluation digest.
- `uses`: one entry per expanded `use`, keyed by its use site, the generated-child name path
  from the root (`handle:sash1`; nested sites joined by `/`), valued by the evaluation
  digest of the definition resolved there. Not deduplicated. `{}` when there are none.
- `packages`: one entry per lookup package that evaluation reads, keyed by table name
  (prefixed by the use site for nested definitions), valued by its package evaluation
  digest.
- `bakeProfile`: the effective bake profile.
- `values`: every declared input of the root, after defaults, normalised: quantities as SI
  doubles (angles in radians), integers, booleans, NFC strings, enums as member names,
  materials as node paths, slots as `{definition: "<id>", values}`, structured values in
  their IFCX encoding.
- `context`: binding name to provided field to normalised value, never node paths. It holds
  `handedness` when an expression in the root or a nested definition names it, and always
  for an element produced by a `use`, whose mesh is baked mirrored when it is mirrored.
- `cuts`: `[]` except on a cut host (v1.1, [Hosts and cutting](#hosts-and-cutting)).

**`outputDigest` and baked node paths.** The derived record's `outputDigest` maps each
stored representation child name to its digest; there is no aggregate. The baked node's
path is UUIDv5(identity namespace, `"baked/" + outputDigest`), so equal content gives one
node, and two writers with different bytes never meet at one path. The marker repeats the
digest. A reader that uses baked geometry for analysis or export recomputes each composed
baked child's digest and compares it with the path and the record; on a mismatch it
withholds that geometry from analysis and export and shows it with a diagnostic. The check
is bounded by the intake limits ([ADR 0026](adr/0026-resource-limits.md)).

**What a hash supports.** Three separate statements, and only these:

1. *Byte consistency*: each digest matches the bytes it names.
2. *Input match*: the stored stamps match the current inputs.
3. *Local output comparison*: a reader re-evaluated and its result matched the stored
   geometry within a tolerance that reader chose. This result is never stored; the stored
   `tolerance` is informational.

No hash says how geometry was made, who made it, that it is current, or that it may be
reused. v1 is unsigned. Its only stronger claims are byte equality to a digest obtained
independently of the file, and authorisation by a locally managed pin
([ADR 0027](adr/0027-definition-resolution-and-trust.md)). Result caches keyed by body key
hold only output this evaluator computed.

**Layer hashing.** Derived records, `baked` markers and mesh payloads are ordinary layer
data, hashed like any other. A layer id therefore covers its geometry; no change to
canonical layer hashing is needed. `bake.ts` keeps `inherits` for ifcx-param content
([ADR 0008](adr/0008-always-baked-geometry.md)).

## `use` and slots

*Release: v1.0.*

`use` inserts another definition. It has a required `id`, and either `ref`
(`{definition: "<id>@<version>", digest}`) or `slot` (the name of a slot input). `values`
binds the nested inputs with expressions in the parent scope; `context` passes bindings
only when listed (`{"host": "= host"}`); `at` places it. `shared: true` makes the result a
child element with its own class, pin, values and baked `Body`; otherwise its geometry
merges into the parent's representations. A slot input declares an IFC class and the inputs
and ports a candidate must have; its value is `{definition, digest, values}` in the
definition and in IFCX.

**Scope.** A slot input is an ordinary input: type-scoped by default, per instance only
with `"scope": "instance"`.

**Nested value precedence**, highest first: the `use` op's `values`; the slot value's
`values`; the nested definition's defaults. A slot value's `values` may set only inputs the
`use` does not bind; setting a bound one is a validation error.

**Generated children carry output, not overrides.** A shared child has no type node. The
writer stores the resolved value of every input of its definition on the child, as
evaluator output, so a reader sees them without evaluating. Scope rules do not apply to
them, and they are not edited directly: edit the parent or its slot value.

**Mirroring** a `use` passes `handedness: mirrored`; the child is placed at the reflected
frame with local x negated, so its placement stays rigid, and its mesh is baked mirrored
([ADR 0019](adr/0019-nested-definitions-and-slots.md),
[ADR 0025](adr/0025-geometric-types-and-transforms.md)).

## Generated identity

*Release: v1.0; keyed repeats that produce children from v1.1; nested generative repeats from v1.3.*

Every `element` and `use` op has a required `id`. A generated child's path is
UUIDv5(identity namespace, `<parent path> "/" <op id>` plus `"/" <key>` for each enclosing
`repeat`, outermost first), over UTF-8. The identity namespace is
`6694cf7f-4e93-5e1a-b699-8a6a365d411b`, which is UUIDv5(URL namespace,
`urn:ifcx-param:identity:1`). The child's name in its parent's `children` is `<op id>`,
plus `:<key>` per enclosing repeat. Keys match `[A-Za-z0-9_.-]{1,64}`. `group`, `place`,
`mirror` and `switch` add nothing to identity; placing one `use` twice is a duplicate-key
error. Elements may nest; the parent path is then the enclosing element's path. The IFC
GlobalId is the path's 128 bits in the IFC base-64 form: `handle:sash1` in
[casement-in-wall.ifcx](examples/casement-in-wall.ifcx) has path
`c79d1f0d-8531-5a03-ac5b-b70f4e291478` and GlobalId `37dHyDXJ5Q0wnRjmzEAHHu`.

`repeat` takes `count`, a literal `max` and an `index` binding. `key` is required when the
repeat's body produces child elements (an `element` or a shared `use`) and optional
otherwise. A key built from the index alone gets a lint warning unless the repeat says
`"keyKind": "ordinal"`. When an evaluation no longer produces a key, the writer deletes
that child in its own layer and reports it
([ADR 0012](adr/0012-bounded-iteration-and-generated-identity.md),
[ADR 0020](adr/0020-child-elements.md)).

## Evaluation and errors

*Release: v1.0. Steps marked v1.1 apply from that release.*

1. **Intake.** Aggregate caps on file bytes, embedded documents, mesh and curve elements and
   structural complexity apply before parsing materialises anything; an over-limit payload
   is not rendered ([ADR 0026](adr/0026-resource-limits.md)).
2. **Resolve** each pinned definition and package from the file bundle, then the
   content-addressed cache; a network fetch only as an explicit policy-gated step. A digest
   not on the locally provisioned pin list, or whose document's id and version differ from
   the reference, is not evaluated: the baked geometry is shown with a diagnostic
   ([ADR 0027](adr/0027-definition-resolution-and-trust.md)).
3. **Load.** Check the digest on the raw bytes, parse with a depth cap, reject bytes that are
   not in canonical form, typecheck (dimensions included), reject cycles in `derived`,
   `datums`, op references and bindings, and compute the static cost bound, charging every
   expanded `use`.
4. **Resolve values and context.** Composed value and slot keys, defaults for missing keys,
   then context: `handedness`; from v1.1 the parent host (its `interface.outputs` if
   parametric, else the declared attribute), `bind` keys and the view cut; from v1.2 joins.
   An instance override of a type-scoped input is a validation error. Ranges are checked;
   steps on lengths are checked on the shortest round-trip decimal of the stored double in
   exact rationals; steps on angles are checked by the writer on the declared-unit decimal
   before conversion.
5. **Derived, datums, checks** in dependency order. A failed `error` check stops
   evaluation; a failed `warning` check is a diagnostic.
6. **Geometry** per representation in the effective bake profile. An op whose `when` is
   false yields nothing and its arguments are not evaluated.
7. **Mesh** in an isolatable, cancellable worker under a hard peak-memory limit that refuses
   an allocation before it is made. Curves use the fixed segment-count rules.
8. **Cut** hosts (v1.1).
9. **Emit** atomically: baked nodes, derived record, properties, `ifc` attributes, generated
   children, diagnostics. A fatal error writes nothing; the stored body stays, shown with a
   diagnostic, and the owning writer may set `ifclite::param::stale` to `failed`.

**Error model** ([ADR 0004](adr/0004-expression-language.md)). An error value propagates
strictly. `if`, `switch`, `&&` and `||` evaluate lazily left to right. Errors: a non-finite
result, division or `mod` by zero, `sqrt` of a negative, integer overflow past ±(2^53 − 1),
`count` outside `0..max`, a duplicate or malformed key, an exact `lookup` miss, `at` out of
range, reading an unbound optional context, a string or list over its cap. An error that
reaches a geometry argument, an `ifc` or property value, or an `error` check stops
evaluation as in step 5.

## Federation and merge

*Release: v1.0.*

A party writes derived records and baked nodes only in its own layers
([ADR 0008](adr/0008-always-baked-geometry.md)). Instances that another party's type edit
makes stale stay stale in storage; evaluating readers re-evaluate them in memory under
budget and show current, pending or failed; the owner rebakes at its next save.

Derived records never conflict in a merge. A merge that changes a node's inputs drops that
node's derived record and marks it stale; the next evaluating writer rebakes. Any layer may
write a baked node, since equal content means an equal path and equal bytes. A writer
deletes a baked node from its own layer when no child entry in that layer points at it.

## Resource accounting

*Release: v1.0.*

Limits, phases and errors are in [ADR 0026](adr/0026-resource-limits.md): deterministic
semantic counters (static cost, expansion, lookup key cells and string comparisons, text
and list bytes) are conformance-tested and fail the same way in every implementation;
peak memory, kernel work and wall time are implementation watchdogs that leave the object
pending, not failed.

# Part 2. Hosted openings

## Worked example: a casement window

*Release: v1.1 (preview).*

[examples/casement-window.json](examples/casement-window.json) is the v1.1 worked example
and [examples/casement-in-wall.ifcx](examples/casement-in-wall.ifcx) its carrier. Object
frame: right-handed, Z up, X along the width, Y from the host's exterior face towards the
interior, origin at the bottom-left of the opening on the exterior face. Seen from the
exterior, +X is to the right. `opening: left` puts the hinges on the left seen from the
exterior (own convention, to be checked against IFC handing and EN 12519).

The window shows what v1.1 adds to Part 1: a `host` context from the parent with
`thickness` read from `bsi::ifc::prop::Width`; an optional `viewCut` context; datums; a
keyed `repeat` over a shared `use` of the [lever handle](examples/lever-handle.json)
through a type-scoped slot; a `Void`; and authored plan symbols. The plan's cut classes
follow the cut's actual height:

```json
"isCut": { "type": "boolean", "expr": "= isBound(cut) && cut.height > 0 m && cut.height < height" },
"cutsSill": { "type": "boolean", "expr": "= isCut && (cut.height < frameWidth || cut.height > height - frameWidth)" },
"cutsSashBar": { "type": "boolean",
                 "expr": "= isCut && !cutsSill && (cut.height < frameWidth + sashBar || cut.height > height - frameWidth - sashBar)" },
"cutsGlass": { "type": "boolean", "expr": "= isCut && !cutsSill && !cutsSashBar" }
```

A sill or head cut draws one frame section across the width. Otherwise the jambs and
mullion are cut and, per sash, either the sash bar (one section) or two stiles and one
glazing line between the inner bar faces. The plan's per-sash `repeat` has no `key`: it
produces no children.

By hand: `W15H12` on a 0.3 m host gives 2 sashes of 0.65 m, `inset` 0.115 m; the sash spans
y 0.125 to 0.175 m inside the frame's 0.115 to 0.185 m and the glass (y 0.138 to 0.162 m)
fills the sash's hole, so no solids overlap. Glazing is cut between 110 mm and 1090 mm; a
10 mm cut is a sill cut and an 80 mm cut crosses the sash bars (flex cases 4 and 5). A
0.4 m width gives one 0.28 m sash (`sashMin` warns); a 0.4 m frame depth fails `fitsHost`,
so no geometry. Flex quantity expectations compare with `approx` at 1e-9 SI (`sashWidth`
computes to 0.6499999999999999).

In the carrier, the type node comes from row `W15H12` of the inline table, inherited through
`windowType`. The occurrence is a child of a plain IFCX wall, carries the `Height` property
the definition emits, and has `Body.frameMaterial`, `Body.glazingMaterial`, `Void` and two
generated handles; both handles point at one shared baked `Body`. The window and handle
definitions are embedded under the project, so the file evaluates offline. The bake profile
there is `["Body"]`: the 2D carrier for several styled curves per child is an open v1.1
point ([examples/README.md](examples/README.md)).

## Hosts and cutting

*Release: v1.1.*

Three stages, scheduled by param-runtime
([ADR 0029](adr/0029-runtime-ownership-and-performance.md)), so no cycle arises:

1. **Host evaluation** produces the uncut body, stored as `BodyBase`, and the host's
   `interface.outputs` (a wall's `thickness`), recorded in its derived record's `outputs`.
2. **Opening evaluation** reads the host's outputs through context and produces each
   opening's `Void`.
3. **Cutting** produces `Body` = `BodyBase` minus every hosted `Void` at its
   occurrence-to-host transform, in sorted child-path order.

A cut host's `sourceHash` adds `base` (the `BodyBase` digest) and lists `cuts`, sorted by
`child` then `void`: `{child: <occurrence path>, void: <Void child name>, digest: <Void
outputDigest>, transform: <occurrence-to-host 4×4>}`. A plain (non-parametric) host's
`sourceHash` is over `{"v": "ifcx-param-source/1", "base", "cuts"}`.

**Who writes.** A writer with write authority over the host's layer cuts and writes the
host's `Body` and record in the same write as the opening change. A writer without that
authority writes only the opening. The host is then *cut pending*: its composed opening
children have a `Void` (or a digest or transform) that its `cuts` stamp does not list, which
any reader can check without evaluating. Evaluating readers cut in memory under budget;
any party with write authority on the host's layer rebakes at its next save. A reparented
opening makes both the old and the new host cut pending.

**Uses.** `Body` is authoritative for display, clash and net quantities. `BodyBase` is used
only for re-cutting, gross quantities and as the export base. `Void` and `BodyBase` are
invisible and are not clash inputs. Tools check that a host is not cut pending before
authoritative analysis or export.

**Known base.** `BodyBase` is written only by an evaluator, or by a writer that knows the
geometry is uncut. Otherwise the host's record carries `baseKnown: false`: its stored `Body`
may already contain holes (hello-wall stores its wall cut), so removing or moving an
opening is refused with a diagnostic, and export uses the documented baked-only route
instead of cutting again ([ADR 0015](adr/0015-ifc4-export.md)).

**Placement.** v1.1 restricts hosted placements to upright hosts and upright openings
(rotation about Z only), so a storey's cut plane is a horizontal plane in every object frame.
IFC export writes the uncut `BodyBase` with `IfcOpeningElement`, `IfcRelVoidsElement` and
`IfcRelFillsElement`, the opening placed relative to the host and not spatially contained.

## View cut and authored 2D

*Release: v1.1.*

The bake profile's `cutHeight` is measured from the occurrence's storey. The `viewCut`
context's `height` is `cutHeight` minus the elevation of the occurrence origin above that
storey, so it is a local plane in the object frame (0.5 m for a window at 1.0 m with a
1.5 m cut). Authored 2D ops (`line`, `arc`, `polyline`, `fill`, `textAnchor`) carry
`class: cut | projection` and a `style` role
([ADR 0022](adr/0022-2d-symbols-and-representations.md)). 2D points are object X and Y seen
from above.

## Datums

*Release: v1.1.*

A datum is a plane normal to x, y or z, or an axis where two such planes meet, in a named
frame: the object frame by default, or a frame datum given by `in`. Planes are defined by
`plane` + `at`, `offset` + `by`, `midpoint` of two parallel planes, or `mirror` of one plane
about another. An `offset` whose `by` is a single input reference is a labelled dimension
the viewer draws with a grip. In an expression a datum is its signed offset, a length. A
datum may be used only where coordinates are in its frame; elsewhere it is a load error
([ADR 0023](adr/0023-datums-authoring-without-solver.md)). From the window:

```json
"left": { "plane": "x", "at": {"q": "0", "u": "m"} },  "right": { "offset": "left", "by": "= width" },
"face": { "plane": "y", "at": {"q": "0", "u": "m"} },  "front": { "offset": "face", "by": "= inset" },
"mid": { "midpoint": ["inL", "inR"] }
```

The door ([examples/interior-door.json](examples/interior-door.json)) derives its hinge
anchor and operation envelope from the same handing choices that mirror its body
(`hingeX`, `swingFace`, `swingReach`), and its outward-right flex case asserts them.

# Part 3. Design direction

These sections record direction only. They are not specified further until their release
is planned; findings against their draft examples are open points in
[examples/README.md](examples/README.md).

## v1.2 layered and linear systems

*Release: v1.2.*

Path inputs (a start point and line or arc segments, `pointAt`, `tangentAt`, `frameAt`,
`offsetPath`), `layerSet` and `profileSet` values, `sweepLayers` and join records applied as
`clips` on solids. Draft: [examples/wall.json](examples/wall.json).

### Layer set and join clips

A `layerSet` lists layers exterior first, each with name, material, thickness and function.
`sweepLayers` sweeps one rectangle per layer along a path; a join is `{end, plane: {point,
normal}, mode: butt | miter}` and solids take `clips: list<plane>`
([ADR 0021](adr/0021-materials-and-layer-sets.md)). The join seam, the material partition of
a layered body and branch-to-interior joins are unresolved.

## v1.3 generative assemblies

*Release: v1.3.*

Nested `repeat` over `element` with key-derived identity, frame datums derived from
expressions (a stair's pitch frame), `range` and `map` at scale. Drafts:
[examples/railing.json](examples/railing.json), [examples/stair.json](examples/stair.json).
