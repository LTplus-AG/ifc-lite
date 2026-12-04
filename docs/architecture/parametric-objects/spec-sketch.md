# ifcx-param spec sketch

This is a design sketch, not the specification. It fixes the names, keys, hash preimages and
rules the [ADRs](adr/README.md) use and shows them on worked examples. The normative text
grammar, the op catalogue with every field, hash byte vectors, record schemas and
conformance vectors are M0 deliverables. Where this sketch and an ADR state the same rule,
the ADR is the short form. Full example files are in [examples/](examples/README.md).

## Glossary

| Term | Meaning |
|---|---|
| definition | A JSON document that describes one parametric object: inputs, logic, geometry, interface. |
| data package | A JSON document that holds one table's rows outside a definition (`kind: "package"`). |
| source form | A document with expressions written as text that starts with `=`. Authors write this. |
| canonical form | A document with expressions as AST nodes, serialised as RFC 8785 bytes. Published and pinned. |
| lowering | The fixed translation from source form to canonical form ([Lowering](#lowering)). |
| document digest | SHA-256 of a canonical document's bytes. A pin names a document by `id@version` plus this digest. |
| procedural record | A geometry record an op emits, which a kernel meshes. |
| canonical record | A procedural or derived record serialised as RFC 8785 bytes under the record schema (M0). |
| segment-count rule | The fixed rule, per curved op, for how many segments a kernel meshes a curve with ([Tessellation](#tessellation)). |
| evaluation digest | SHA-256 of a definition without its metadata. Metadata edits leave it unchanged. |
| type node | The IFCX node for one product type: class, pin, values, catalog fields. |
| occurrence | A placed instance that inherits a type node and carries the baked geometry. |
| instance | An occurrence or a generated child: the unit that is evaluated and stamped. |
| derived record | `ifclite::param::derived` on an occurrence: hashes, dependencies, ports, evaluator. |
| stamp | The hashes and dependency list in a derived record. |
| stale | An instance whose stamps no longer match its inputs; its stored geometry stays until it is rebaked. |
| failed | An instance whose evaluation hit an error or a deterministic limit; it stores no new result. |
| pending | An instance whose evaluation a watchdog cancelled, or that waits for evaluation; not an error. |
| current, unverified | A reader's status for an instance: `current` only after it evaluated the instance locally; `unverified` when it checked only stamps and digests, or skipped the digest check. |
| cut pending | A host whose composed openings have a `Void`, digest or transform its `cuts` stamp does not list ([Hosts and cutting](#hosts-and-cutting)). |
| baked node | A node holding evaluated geometry, addressed by the digest of its content. |
| bake profile | The representation identifiers a project stores, such as `Body` and `Clearance`. |
| use site | The name path of a nested definition inside its parent, repeat keys included (`handle:sash1`). |
| port | A typed connection frame on an object, such as a drain outlet. |
| envelope | A box of space an object needs. Mapped to the ISO 16757-2 space types in the [proposal](proposal.md#iso-16757-and-vdi-3805). |
| flex case | A stored test: input values plus the derived values and check results they must produce. |
| frame convention | The declared origin and axes of the object frame, for example `etim-mc`. |

## Releases

The scope of each release is in the [README](README.md#releases). Every section below says
the first release it applies to. Part 1 covers v1.0; Part 2
covers v1.1; Part 3 gives direction for v1.2 and v1.3.

The v1.0 ops and their members are in [Ops](#ops); later op groups are in
[ADR 0005](adr/0005-geometry-ops-emit-procedural-tier.md). v1.0 bakes no curves: `Axis` and
the 3D curve ops are not in v1.0.

# Part 1. Catalog products

## Definition documents

*Release: v1.0.*

Every document declares `form` (`"source"` or `"canonical"`), `kind` (`"definition"` or
`"package"`), and is identified by `id` and `version`. A definition's members fall into
layers:

| Layer | Members | In the evaluation digest |
|---|---|---|
| Identity | `form`, `kind`, `id`, `version`, `language`, `class`, `manufacturer`, `uri`, `classification`, `frameConvention`, `licence`, `outputGrant`, `disclaimer` | `form`, `kind`, `id`, `language`, `class` |
| Parameters | `enums`, `inputs`, `tables` | yes, without the metadata listed under [Hashes](#hashes) |
| Context | `context` | yes |
| Logic | `derived`, `checks`, `datums` (v1.1) | yes, without check `message` |
| Output | `representations`, `interface`, `properties`, `ifc` | yes |
| Metadata | `migrations`, `flex` | no |

The id is `<dns-name>/<path>` (lowercase; DNS labels `[a-z0-9-]`, path segments
`[a-z0-9][a-z0-9-]*`), and `version` follows Semantic Versioning 2.0.0. `manufacturer` names
the publisher as it should appear on schedules. `uri` is a URL at which this version can be
fetched. Both are required for publication and travel to every type node and export.
`classification` is a list of `{system, code, version?, uri?}`, copied to type nodes and
exported with `IfcRelAssociatesClassification`; ETIM product classes (EC) and modelling
classes (MC) are different systems (`ETIM`, `ETIM MC`). `disclaimer` is a localised text
shown with the product; a localised text is an object keyed by BCP 47 language tags.
Input, enum member and op ids match `[a-z][A-Za-z0-9]*`. Inputs, derived values, datums (v1.1),
tables, enums and context names share one namespace; a duplicate is a load error. Op ids are
unique within the definition and live in their own namespace.

**Inputs.** An input has `type`, and optionally `default`, `range`, `step`, `optional`,
`scope` (`type` or `instance`, default `type`), `schedulable`, `uri`, `portCode`,
`displayUnit`, `label` (localised), `description` and `ui`. Values are stored in SI;
`displayUnit` only sets how an editor shows them. A `step` is positive; zero or a negative
step is a load error. Only an `"optional": true` input may lack
a default. A schedulable input needs `uri`; its identity on schedules is `(uri, portCode?)`:
`portCode` tells apart two inputs with the same `uri`, such as the drain diameter of port 1
and port 2. v1.0 input types are the value types below, `material`, `{"enum": "<name>"}`
and slot inputs ([`use` and slots](#use-and-slots)); any other type is a load error. A
material `default` is a `{uri}` literal; a writer resolves it to a material node and writes
`{ref}`, so no value key or hash holds the URI.

| Value type | Dimension | IFCX `dataType`, `quantityKind` |
|---|---|---|
| `length`, `angle` | `{"m": 1}`, `{"rad": 1}` | `Real`, `Length`; `Real`, `Plane angle` |
| `area`, `volume`, `mass` | `{"m": 2}`, `{"m": 3}`, `{"kg": 1}` | `Real` with `Area`, `Volume`, `Mass` |
| `power`, `temperatureDifference` | `{"kg": 1, "m": 2, "s": -3}`, `{"K": 1}` | `Real` with `Power`, `Thermodynamic temperature` |
| `integer`, `boolean`, `string` | none | `Integer`, `Boolean`, `String` |
| `{"enum": "<name>"}` | none | `String` holding the member id |

Inputs, derived values, interface outputs and table columns take these types.

**Logic and output.** A derived value, and an interface output (v1.1), is `{type, expr}`. A check is
`{expr, severity, message}` with severity `error` or `warning`; any other severity is a load
error. `interface.anchors` maps an id to `{point}`. `properties` maps a property key to an
expression, or to `{expr, displayUnit}`, where `displayUnit` is metadata like an input's
([Hashes](#hashes)); a writer puts it on the type
node when every input it reads is type-scoped, otherwise on each occurrence. A type node
written from a row also carries `bsi::ifc::prop::TypeName` set to the row id.

**Unset.** A value is unset when its key is absent or its row cell is `null`. Reading an
unset input yields its declared default. Without a default the read is an error, except as
the argument of `isSet(name)`, which is false exactly when the input is unset and has no
default. Arithmetic on an unset value is an error.

**Enums.** `enums` maps a name to its members, each a string id or `{id, code?, label?}`.
`code` is the external value the member stands for, such as a catalog code (`"22"`), written
where an export needs a code. A new version may add members; removing or renaming one needs
a migration and a new input id.
In IFCX an enum value is a `String` holding the member id ([IFCX carrier](#ifcx-carrier)).

**Frame convention.** `"frameConvention": "etim-mc"` declares the ETIM MC frame: X to the
right, Y away from the viewer, Z up; a surface-mounted object has its origin at the mounting
surface, and an object with several connectors at the intersection of their centrelines. A
lint (M1b) checks evaluated defaults against it.

## Expression forms

*Release: v1.0.*

**Source form.** In a field that accepts expressions, a string that begins with `=` is
expression text; any other value is a typed literal. A literal string that must begin with
`=` is written as an expression: `"= \"=x\""`.

**Canonical form.** Text is not allowed. An expression position holds an AST node only, an
object whose only members are `op` and `args`; typed literals appear only in literal-only
members.

| Typed literal | Meaning |
|---|---|
| `{"q": "900", "u": "mm"}` | quantity; `q` is an exact decimal string (`-?[0-9]+(\.[0-9]+)?`: no exponent, no `+`), `u` a unit ([Units](#units)) |
| `2`, `true`, `"text"` | integer, boolean, string (NFC, code-point semantics) |
| `{"enum": "DN", "member": "dn25"}` | enum member |
| `{"uri": "…"}` | material reference by dictionary URI; only in a material input's `default` |
| `[0, -1, 0]` | a list; in an expression position it lowers to one `list` node ([rule 9](#lowering)) |

**Member kinds.** Each member of a document part is an expression position, structural (a
JSON literal; expression text or an AST node there, at any depth, is a load error) or
literal-only (typed literals; an AST node there is a load error, and a string beginning with
`=` is a string). Map keys (input, derived, check, port, case and property ids) are names,
never expressions. An object is allowed in an expression position only where a row below
gives its members (a frame, a mirror plane); any other object there is a load error. Where
this sketch lists a part's members (inputs, ports, envelopes, checks, flex cases, records,
catalog fields), any other member is a load error.

| Part | Expressions | Structural | Literal-only | Release |
|---|---|---|---|---|
| Input | `ui.enabled`, `ui.visible` | `type`, `optional`, `scope`, `schedulable`, `uri`, `portCode`, `displayUnit` | `default`, `range`, `step`, `label`, `description`, other `ui` members | v1.0 |
| Derived value | `expr` | `type` | | v1.0 |
| Interface output | `expr` | `type` | | v1.1 |
| Check | `expr` | `severity` | `message` | v1.0 |
| Table, package | | `catalog`, `package`, `digest`, `mustMatchRow`, `keys`, `columns` | row cells | v1.0 |
| Representation entry | `when` | `identifier`, `targetView`, `ops` (a list of ops) | `label` | v1.0 |
| Op ([Ops](#ops)) | every other member, including `when`, `at`, `material` | `id`, `op`, `of`, `ref`, `slot`, `shared`, `emit`, `index`, `keyKind`, `part`, `kind`, `class`, `style`, `closed` (these three v1.1, 2D ops), `identifier`, `targetView`; op-valued `body` (one op or a list), `profile` (one op), `cases`, `ops` | `max`, `label`, `description` | v1.0 |
| `use` op `values` (an id map) | each value | the keys | | v1.0 |
| `element` op `representations` | a list of representation entries, each as its row | | | v1.0 |
| Frame (`at`, port `frame`, datum `frame` (v1.3)), or an expression | `origin`, `axis`, `refDirection`, each a `list` | | | v1.0 |
| Frame `rotate` (`{axis, angle}`) | `axis`, `angle` | | | v1.3 |
| `mirror` op `plane`, or an expression | one of `x`, `y`, `z` | | | v1.0 |
| Port | `frame`, `size`, `nominalSize`, `code`, `connectionTypes`, `when` | `domain`, `flow`, `system` | | v1.0 |
| Envelope | as its op (`block`: `x`, `y`, `z`) | `kind`, `op` | | v1.0 |
| `interface.voids` (an id map) | each value is one op or a list, as the Op row | the keys | | v1.1 |
| Anchor | `point` | | `label` | v1.0 |
| `properties`, `ifc.type`, `ifc.occurrence`, `element` op `ifc` | each value, or a property's `expr` | the keys, a property's `displayUnit` | `label`, `description` in `ifc` | v1.0 |
| Datum | `at`, `by`; `frame` (v1.3) | `plane`, `offset`, `midpoint`, `mirror`, `about`; `in` (v1.3) | | v1.1 |
| Context declaration ([Context](#context)) | | every member | | v1.1 |
| Document | | identity members | `flex`, `migrations` | v1.0 |

The closed member list per op is open.

Every AST node has one shape, `{"op": <name>, "args": [...]}`. Leaves are `lit` and `ref`.
Operators use their symbol as `op` (`+ - * / < <= > >= == != && || !`, `neg` for unary
minus); functions use their name ([Builtins](#builtins)); a list is `list`. `get` (v1.2)
reads a field of a value that is not a name, with args `[value, "<field>"]`; `lambda` (v1.2)
is `[variable, body]`. A string in expression text uses JSON string syntax and escapes. `"= wasteDiameter <= depth / 4"` is
stored as:

```json
{"op": "<=", "args": [
  {"op": "ref", "args": ["wasteDiameter"]},
  {"op": "/", "args": [{"op": "ref", "args": ["depth"]}, {"op": "lit", "args": [4]}]}]}
```

Typing: an integer mixed with a quantity promotes to a dimensionless quantity;
`integer / integer` is a dimensionless quantity; a quantity divided by a dimensionless value
keeps its dimension; a quantity divided by a quantity subtracts exponents (`length / length`
is dimensionless, `volume / length` an area); `floor`, `ceil` and `round` of a
dimensionless quantity give an integer; `atan2` of two equal dimensions gives an angle. Every
result normalises `-0` to `+0`. Two types unify when equal; integer with dimensionless gives
dimensionless; integer with any other dimension is a load error. `if` and `switch` branches
unify this way. A builtin that takes a quantity accepts an integer as dimensionless; `min`,
`max` and `abs` of integers give an integer. Because `rad` is a base exponent, `r * θ` has
dimension `{m: 1, rad: 1}`, not a length; write `r * θ / 1 rad`. There is no `pi`; write
`180 deg`. Operands:

| Operator | Operands | Result |
|---|---|---|
| `+`, `-` | equal dimensions after promotion | that dimension; `integer ± integer` is an integer |
| `*` | numbers | exponents add; `integer * integer` is an integer |
| `/` | numbers | exponents subtract; always a quantity |
| `<`, `<=`, `>`, `>=` | numbers of equal dimension | boolean |
| `==`, `!=` | numbers of equal dimension, two booleans, two strings, or two members of one enum | boolean |
| `&&`, `\|\|`, `!` | booleans | boolean |
| unary `-` | a number | the same type |

Lists are not comparable. Any other operand combination is a load error where the types are
static. Integer results are range-checked ([Error model](#evaluation-and-errors)).

## Lowering

*Release: v1.0.*

Lowering is a pure function from source to canonical form. Two implementations that follow
these rules and the [operator table](#operators) produce the same bytes and so the same
digests.

Expression text is a sequence of tokens: a numeral `0|[1-9][0-9]*` with an optional `.` and
one or more fraction digits (no sign, exponent, bare `.5` or trailing `1.`), a name
`[A-Za-z_][A-Za-z0-9_]*`, a JSON string, and the operators and punctuation of the
[operator table](#operators). Whitespace (space, tab, LF, CR) between two tokens is ignored, so `2mm` and `2 mm`
are the same. A trailing comma in a call or list, and any other character, is
a load error. Lowering writes every string in NFC; a lone surrogate is a load error, and a
loader rejects a document whose ids or keys are not NFC.

1. A quantity literal lowers to `{"op": "lit", "args": [<SI double>, <dimension>]}`. The
   dimension is an object of base-unit exponents (`{"m": 1}`, `{"rad": 1}`,
   `{"kg": 1, "m": -1, "s": -2}`). The double is the exact decimal times the unit's exact
   factor, rounded once to the nearest binary64, ties to even. A dimension omits zero
   exponents; a canonical `lit` never holds `{q, u}`.
2. `deg` is the one exception: the decimal is rounded to binary64, then multiplied once by
   the fixed double `0.017453292519943295`.
3. A JSON number in an expression position lowers to `lit` with no dimension when its value
   is an integer within ±(2^53 − 1), otherwise to `lit` with dimension `{}`. In expression
   text the lexeme decides: `1` is an integer, `1.0` dimensionless; an integer lexeme outside
   ±(2^53 − 1) is a load error, as is a JSON number that does not round to a finite binary64.
   A boolean, string or enum member lowers to `lit` with its value and no dimension.
4. A unary minus whose next token is a numeral folds into that literal, with or without
   whitespace: `-0.5 m` and `- 0.5 m` are `{"op": "lit", "args": [-0.5, {"m": 1}]}`, and
   `- -2` is `neg` of `lit -2`. Anywhere else it is `neg`.
5. Input, derived, datum (v1.1), table and context names lower to `ref`; a field path adds
   arguments (`host.thickness` is `{"op": "ref", "args": ["host", "thickness"]}`). `DN.dn25`
   is `{"op": "lit", "args": [{"enum": "DN", "member": "dn25"}]}`; an unknown member or a
   bare enum name is a load error. A field after any other expression, a parenthesised name
   included, is `get`. A builtin name followed by `(` is a call and otherwise a name, so
   `floor` and `len` are valid ids; `true` and `false` are literals and not valid ids.
6. A unit name directly after a numeric literal is that literal's unit; anywhere else it is a
   name. Unit names are not reserved.
7. `pow(x, n)` takes an integer literal `n` from 0 to the exponent limit
   ([Resource limits](#resource-limits)) and evaluates as `1 * x * x ...`, left to right, `n`
   multiplications.
8. `format(x, pattern)` takes an integer or dimensionless `x` (divide a length by a unit
   first) and a string literal matching `0+(\.0+)?` (`"0"`, `"00"`, `"0.000"`). It rounds the
   exact decimal expansion of the double half to even at the last pattern digit, pads with
   leading zeros, keeps integer digits beyond the pattern, and prefixes `-` to a negative
   value unless it rounds to zero.
9. A JSON array in an expression position and the text `[a, b]` both lower to one `list`
   node, element by element: `[0, -1, 0]` is a `list` of three integer `lit`s. This is the
   only form of a vector, point or list.
10. A call to a name that is not a [builtin](#builtins) is a load error. A structural member
    holding expression text or an AST node is a load error ([Member kinds](#expression-forms)).
    Builtin arity, literal-only arguments and argument types are checked at load, in untaken
    branches too.

The examples were produced by a non-conforming [example tool](examples/README.md).

### Units

| Unit | Factor to SI | Dimension |
|---|---|---|
| `m`, `mm`, `cm`, `in`, `ft` | 1, 1/1000, 1/100, 254/10000, 3048/10000 | `{"m": 1}` |
| `m2`, `m3`, `l` | 1, 1, 1/1000 | `{"m": 2}`, `{"m": 3}`, `{"m": 3}` |
| `kg`, `s`, `K` | 1 | `{"kg": 1}`, `{"s": 1}`, `{"K": 1}` |
| `Pa`, `bar` | 1, 100000 | `{"kg": 1, "m": -1, "s": -2}` |
| `W`, `kW` | 1, 1000 | `{"kg": 1, "m": 2, "s": -3}` |
| `l/s` | 1/1000 | `{"m": 3, "s": -1}`; in expression text write `l / 1 s` |
| `rad`, `deg` | 1, rule 2 above | `{"rad": 1}` |

The full table, with the other catalog units, the remaining base units and a compound-unit
grammar (`kg/m3`, `W/(m2.K)`), is an M0 deliverable. Temperatures are differences only; there
is no offset unit.

### Operators

Lowest precedence first. Binary operators are left-associative; `=>` is right-associative
(`x => y => x` is `x => (y => x)`) and its left side is one name. Unary `-` and `!` bind
tighter than every binary operator (`!a == b` is `(!a) == b`); a field `.` and a call bind
tightest.

| Precedence | Operators |
|---|---|
| 1 | `=>` (lambda, v1.2) |
| 2 | `\|\|` |
| 3 | `&&` |
| 4 | `==`, `!=` |
| 5 | `<`, `>`, `<=`, `>=` |
| 6 | `+`, `-` |
| 7 | `*`, `/` |
| 8 | unary `-`, `!` |

### Builtins

Dimensions follow [Typing](#expression-forms).

| Function | Arguments | Result | Release |
|---|---|---|---|
| `if(c, a, b)` | `c` boolean; `a`, `b` unify | the unified type; only the taken branch is evaluated | v1.0 |
| `min`, `max` | two or more of equal dimension | that dimension | v1.0 |
| `abs(x)` | quantity or integer | same | v1.0 |
| `floor`, `ceil`, `round` | one quantity, taken as its SI double | same dimension; integer when dimensionless; `round` rounds half to even | v1.0 |
| `roundTo(x, step)` | equal dimensions, `step` > 0 | `round(x / step) * step` in binary64 | v1.0 |
| `approx(a, b, tol)` | equal dimensions | `abs(a - b) <= tol` | v1.0 |
| `sqrt(x)` | quantity with even exponents | halved exponents | v1.0 |
| `pow(x, n)` | quantity; `n` a non-negative integer literal ([rule 7](#lowering)) | exponents times `n` | v1.0 |
| `div(a, b)`, `mod(a, b)` | two integers | integer; `div` floors; `mod` is `a - b * div(a, b)`, with the sign of `b` | v1.0 |
| `sin`, `cos`, `tan` | one angle | dimensionless | v1.0 |
| `atan2(y, x)` | two of equal dimension | angle | v1.0 |
| `isSet(name)` | an input name | boolean ([Unset](#definition-documents)) | v1.0 |
| `lookup(table, keys, column, mode)` | a table name, a `list`, two string literals; `mode` is `exact`, `nearest` or `range` ([Tables](#tables-and-data-packages)) | the column's type | v1.0 |
| `concat` | two or more strings | string | v1.0 |
| `format(x, pattern)` | an integer or dimensionless number and a pattern literal ([rule 8](#lowering)) | string | v1.0 |
| `switch`, `len`, `at`, `sum`, `flatten` | signature pending (M0) | | v1.0 |
| `isBound(name)` | a context name | boolean | v1.1 |
| `range`, `map` | signature pending (M0); `map` takes a lambda | list | v1.2 |
| `length`, `pointAt`, `tangentAt`, `frameAt`, `offsetPath` | a path ([ADR 0015](adr/0015-materials-and-layer-sets.md)); signature pending | | v1.2 |

To test a step exactly, compare integers: `mod(round(length / 1 mm), 200) == 0` holds at
1400 mm, while `round(length / 200 mm) * 200 mm == length` does not (1.4 / 0.2 is
6.999999999999999).

## Worked example: a wall-hung basin

*Release: v1.0.*

The object frame is `etim-mc`: origin on the wall face at the rim, centred on the basin;
X along the width, Y away from a viewer facing the wall, so the basin lies at y ≤ 0; Z up.
The occurrence's placement sets the rim height. The definition is classified as ETIM MC
class MC000287 (washbasin, hanging). This is [examples/wall-basin.json](examples/wall-basin.json)
without its labels, `ui` hints and second language:

```json
{
  "form": "source", "kind": "definition",
  "id": "example.org/sanitary/wall-basin", "version": "1.0.0",
  "language": "ifcx-param/1.0", "class": "IfcSanitaryTerminal",
  "classification": [ { "system": "ETIM MC", "code": "MC000287", "version": "3",
      "uri": "https://identifier.buildingsmart.org/uri/etim/etim-mc/2025/class/MC000287" } ],
  "frameConvention": "etim-mc", "manufacturer": "Example Sanitary Ltd",
  "uri": "https://example.org/ifcx-param/sanitary/wall-basin/1.0.0.json",
  "licence": "Apache-2.0", "outputGrant": "ifcx-param-output-1.0",
  "disclaimer": { "en": "Planning geometry. Check the product data sheet before ordering." },

  "inputs": {
    "width": { "type": "length", "default": {"q": "600", "u": "mm"}, "displayUnit": "mm",
               "range": [{"q": "400", "u": "mm"}, {"q": "900", "u": "mm"}], "step": {"q": "10", "u": "mm"},
               "schedulable": true, "uri": "https://identifier.buildingsmart.org/uri/etim/etim/10.0/prop/EF004567" },
    "depth": { "type": "length", "default": {"q": "450", "u": "mm"}, "displayUnit": "mm",
               "range": [{"q": "300", "u": "mm"}, {"q": "600", "u": "mm"}], "step": {"q": "10", "u": "mm"},
               "schedulable": true, "uri": "https://identifier.buildingsmart.org/uri/etim/etim/10.0/prop/EF000049" },
    "bowlHeight": { "type": "length", "default": {"q": "160", "u": "mm"}, "displayUnit": "mm",
                    "range": [{"q": "100", "u": "mm"}, {"q": "250", "u": "mm"}] },
    "wasteDiameter": { "type": "length", "default": {"q": "32", "u": "mm"}, "displayUnit": "mm", "portCode": "1",
                       "schedulable": true, "uri": "https://identifier.buildingsmart.org/uri/etim/etim/10.0/prop/EF020710" },
    "tailLength": { "type": "length", "default": {"q": "300", "u": "mm"}, "displayUnit": "mm",
                    "range": [{"q": "100", "u": "mm"}, {"q": "500", "u": "mm"}] },
    "tapHoleOffset": { "type": "length", "optional": true, "displayUnit": "mm",
                       "schedulable": true, "uri": "https://identifier.buildingsmart.org/uri/etim/etim-mc/2025/prop/EF011468" },
    "material": { "type": "material", "default": {"uri": "https://identifier.buildingsmart.org/uri/fish/midas-materials/26/class/CERAMIC"} }
  },

  "tables": { "sizes": { "catalog": "example.org/sanitary/wall-basin-catalog", "mustMatchRow": true } },

  "derived": { "wasteY": { "type": "length", "expr": "= -depth / 2" },
               "tailBottom": { "type": "length", "expr": "= -(bowlHeight + tailLength)" } },

  "checks": {
    "wasteFits": { "expr": "= wasteDiameter <= depth / 4", "severity": "error",
                   "message": {"en": "Waste outlet too large for the bowl"} },
    "tapHoleOnRim": { "expr": "= !isSet(tapHoleOffset) || tapHoleOffset < depth", "severity": "error",
                      "message": {"en": "Tap hole outside the rim"} }
  },

  "representations": [
    { "identifier": "Body", "ops": [
      { "id": "bowl", "op": "block", "material": "= material",
        "x": ["= -width / 2", "= width / 2"], "y": ["= -depth", {"q": "0", "u": "m"}], "z": ["= -bowlHeight", {"q": "0", "u": "m"}] },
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
                 "domain": "PIPE", "flow": "SOURCE", "system": "DRAINAGE", "code": "1",
                 "connectionTypes": ["https://identifier.buildingsmart.org/uri/etim/etim-mc/2025/class/CT000001"],
                 "nominalSize": "1 1/4 inch", "size": "= wasteDiameter" },
      "supply": { "frame": { "origin": [{"q": "0", "u": "m"}, {"q": "-60", "u": "mm"}, "= -bowlHeight"],
                             "axis": [0, 0, -1], "refDirection": [1, 0, 0] },
                  "domain": "PIPE", "flow": "SINK", "system": "DOMESTICCOLDWATER",
                  "nominalSize": "1/2 inch", "size": {"q": "15", "u": "mm"} }
    },
    "envelopes": {
      "installation": { "kind": "installation", "op": "block",
                        "x": ["= -width / 2", "= width / 2"], "y": ["= -depth", {"q": "0", "u": "m"}],
                        "z": ["= tailBottom", {"q": "0", "u": "m"}] },
      "functional": { "kind": "functional", "op": "block",
                      "x": ["= -width / 2", "= width / 2"], "y": ["= -depth - 550 mm", "= -depth"],
                      "z": ["= tailBottom", {"q": "0", "u": "m"}] }
    }
  },

  "properties": { "bsi::ifc::prop::Width": "= width", "bsi::ifc::prop::Depth": "= depth" },
  "ifc": { "type": { "PredefinedType": "WASHHANDBASIN" } },
  "flex": [ … ]
}
```

The catalog is a separate data
package, [examples/wall-basin-catalog.json](examples/wall-basin-catalog.json), with rows
`B500`, `B600` and `B700` ([Tables and data packages](#tables-and-data-packages)).

**Conventions.** `representations` is a list of `{identifier, targetView?, when?, ops}`;
entries with the same identifier and view merge in list order. A profile lies in the local
xy plane of its op's `at`, lower-left corner (rectangles) or centre (circles) at the
profile `origin`, default 0. In `at`, local x is `refDirection`, local z is `axis`, local y
is `axis × refDirection`; an `at` with only `origin` keeps the parent's axes. `emit: false`
ops are drawn only where a `place` or `mirror` names them. A switch member with no case
yields nothing. A `switch` case, `body` and void hold one op or a list of ops. `ifc.type`
sets attributes of the exported IFC type entity and `ifc.occurrence` those of the
occurrence, each value an expression. Only attributes on a closed per-class allowlist (M0)
are settable: identity, placement, representation and relationship attributes never are, and
an enumeration value must be a member of the schema enumeration; anything else is a load
error. An allowlisted attribute the target schema lacks is skipped.

**Flex cases** are `{values, context?, expect: {derived?, checks?, ports?, properties?, error?,
geometry?: "none"}}` and compare bit-exact: an expected quantity is a decimal that converts to
exactly the evaluated double, and `ports` are compared as the derived record stores them.
`"none"` holds exactly when an `error` check fails. `error` names the error the case must
raise: `range` or `step` for a rejected value, or an error code (M0). Every check is
evaluated. The
basin has three. Width 500 mm and depth 400 mm expect `wasteY`
`-0.2 m` and `tailBottom` `-0.45999999999999996 m`, the double that `-(0.16 + 0.3)` gives.
Depth 300 mm with a 90 mm waste expects `wasteFits` to fail and no geometry. Depth 400 mm
with `tapHoleOffset` 420 mm expects `tapHoleOnRim` to fail.

**By hand, row `B600`.** The bowl is a 0.6 × 0.45 × 0.16 m block, y −0.45 to 0, z −0.16 to 0.
The tail is a 32 mm cylinder at y −0.225 from z −0.16 down to −0.46. The waste port sits at
(0, −0.225, −0.46) pointing down. Volume 0.0432 + 0.000241 = 0.043441 m³. `wasteFits`:
0.032 ≤ 0.1125, pass. `tapHoleOnRim`: 0.09 < 0.45, pass. The baked mesh in [catalog-products.ifcx](examples/catalog-products.ifcx) has these extents
and a volume of 0.043435 m³, since the tail is a 16-gon
([examples/README.md](examples/README.md#what-was-run)).

## Tables and data packages

*Release: v1.0.*

A table has typed `columns`, `rows` keyed by a row id, and optionally `keys`, the ordered
list of lookup key column ids. A column's `role` is one of:

| Role | Meaning | Affects evaluation |
|---|---|---|
| `input` | type from the input; writing a row sets that input's value key | through the value only |
| `lookup` | with `type` (a value type); read by `lookup` | yes |
| `property` | with `type`, target `property` key, `uri` and optionally `displayUnit`; writing a row sets that property on the type node | no |
| `article` | the article number; copied to `articleNumber` in `ifclite::param::catalog` | no |
| `gtin`, `gln` | GS1 trade item and location numbers, copied to `catalog` | no |
| `status` | `active` or `discontinued`, copied to `catalog` | no |
| `successor` | the row that replaces a discontinued row: its id, or `<package id>#<row id>` in another package | no |
| `validFrom`, `validTo` | ISO 8601 dates of availability | no |
| `text` | a localised description, copied to `catalog.text` | no |

A cell may be `null`. A null `input` cell writes no value key, so the input is unset
([Unset](#definition-documents)); the basin's `B500` has no tap hole. Packages carry no prices.

`lookup(table, keys, column, mode)` takes one key value per entry of `keys`, in that order,
and may read only columns whose role is `lookup`, key columns included; inputs reach
evaluation through value resolution, never through `lookup`. `keys` is a `list` expression;
`column` and `mode` are string literals, so the result type is known at load. Key tuples are
unique within a table; a duplicate is a load error. `exact` compares with `==`; `nearest` and
`range` take one numeric key column. `nearest` returns the row with the least `abs(key - k)`,
the smaller key on a tie; `range` returns the row with the greatest key `<= k`, an error if
none. A row whose key cell is `null` is skipped by every mode.

**Data packages.** A data package is a canonical document with `kind: "package"`, `id`,
`version`, `for` (the definition id), `language`, `licence`, `outputGrant`, `columns`,
`rows` and, for a lookup package, `keys`. Who pins it depends on what reads it:

* **Lookup package.** The definition declares `{"package": "<id>@<version>", "digest"}`.
  Only packages whose `lookup` columns evaluation reads are pinned here.
* **Catalog package.** The definition declares `{"catalog": "<package id>",
  "mustMatchRow"?}`. The type node pins the exact version in `ifclite::param::catalog`
  (`package`, `digest`). Evaluation never reads a catalog package. With `mustMatchRow`, a
  validator checks that the type node's input values equal the named row of the pinned
  package. It does not check occurrences, which may override instance-scoped inputs.
  Without `mustMatchRow` the type node's values stand.

A change to commercial cells only (article, GTIN, GLN, status, successor, dates, text) is a
new package version. The writer repins the type nodes that use it and rewrites the fields
it copied; no definition pin, `inputsHash` or `sourceHash` changes. A change to an `input`
cell is not commercial: under `mustMatchRow` it needs new type values, and so new hashes. Package migrations add `renameRow` and `removeRow → mapTo`.

**Splitting.** A catalog larger than the table limits ([Resource limits](#resource-limits))
is published as several packages with the same `for`, split along a column the publisher
chooses, such as a product series. A type node pins the one package that holds its row.
The limits that force a split are placeholders.

**Catalog fields.** Every type node written from a definition carries
`ifclite::param::catalog` with `manufacturer` and `uri` from the definition. `disclaimer`,
`ifclite::param::classification` and each role field are present exactly when the
definition or the row supplies a value. `property` cells are written to their target
property on the type node. Conformant exporters keep every field through the mapping in
[ADR 0012](adr/0012-ifc4-export.md); nothing prevents a third party from stripping them.

## Ports

*Release: v1.0.*

`interface.ports` maps a port id to `{frame, domain, flow, system?, code?,
connectionTypes?, nominalSize?, size?, when?}`. A port whose `when` is false is absent. The frame's
`axis` points out of the object.
`domain` maps to `IfcDistributionPort.PredefinedType` (`PIPE`, `DUCT`, `CABLE`, ...), `flow`
to `FlowDirection`, `system` to `SystemType`. `code` is the manufacturer's port code (ETIM
PortCode). `connectionTypes` lists connection type URIs (ETIM CT classes in bSDD).
`nominalSize` is the trade size as a string (`"1 1/4 inch"`, `"DN 50"`, or the elbow's
`"= sizeLabel"`); `size` is the evaluated diameter. Member kinds are in
[Expression forms](#expression-forms). The
derived record repeats the evaluated ports in the object frame (SI values), so a reader can
connect objects without an evaluator. A validation contract for
ports on objects read as baked only is an M1b item.

**Optionality.** `frame`, `domain` and `flow` are required, and `size` unless `domain` is
`CABLE`. The other fields are optional; an optional field the definition omits is absent
from the evaluated port. IFC export writes ports on the type only when every
occurrence of that type has the same evaluated ports; otherwise it writes them on each
occurrence.

## Ops

*Release: v1.0, except where a row says otherwise.*

Every op takes `id` (required on `element` and `use`; unique in the definition), `when`
(false gives an empty result and its arguments are not evaluated), `emit` (default `true`)
and `at` (a rigid frame, [Conventions](#worked-example-a-wall-hung-basin)). Solids also take
`material` ([ADR 0015](adr/0015-materials-and-layer-sets.md)) and `part`
([Baked children](#ifcx-carrier)). A length interval is a `list` of two lengths; sizes are
lengths.

| Op | Members | Release |
|---|---|---|
| `rectangle`, `rectangleHollow` | `x`, `y` (sizes), `wall` (hollow only), `origin`? | v1.0 |
| `circle`, `circleHollow` | `radius`, `wall` (hollow only), `origin`? | v1.0 |
| `polygon` | `points`, a `list` of 2D points | v1.0 |
| `block` | `x`, `y`, `z`, each an interval | v1.0; between datums v1.1 |
| `extrude` | `profile` (one profile op), `depth` along local z | v1.0 |
| `revolve` | `profile`, `angle`, about local y; the profile lies at x ≥ 0 and may touch the axis, `angle` is in (0, 360 deg], 360 deg closes the solid, and profile winding is ignored | v1.0 |
| `difference`, `union` | `of`, op ids; `difference` subtracts the rest from the first | v1.0 |
| `group` | `ops` | v1.0 |
| `place`, `mirror` | `of`, a list of op ids; `mirror` also `plane` | v1.0 |
| `switch` | `on`, `cases` (a member id to one op or a list) | v1.0 |
| `repeat` | `count`, `max` (literal), `index` (an integer name, 0 to `count` − 1, bound in `key` and `body` only), `key`, `keyKind`, `body` | v1.0; keyed shared `use` v1.1; over `element` v1.3 |
| `use` | `ref` or `slot`, `values`, `context`, `shared` ([`use` and slots](#use-and-slots)) | v1.0 |
| `element` | `class`, `material`, `ifc`, `representations`, `properties` | v1.0 |

A canonical document keeps the `block` op; evaluation turns it into an extrusion record. Authored 2D ops are v1.1
([View cut and authored 2D](#view-cut-and-authored-2d)); sweeps are v1.2.

**Envelopes.** `interface.envelopes` maps an id to one solid op (v1.0: `block`) with a
structural `kind`: `installation`, `operation`, `maintenance` or `functional`. Each is baked
as `Clearance.<id>` ([What is stored](#ifcx-carrier)).

## IFCX carrier

*Release: v1.0.*

This carrier targets the IFCX alpha encoding and will be redone for the post-alpha IFCX
encoding. Files use the header of the TypeSpec model (`ifcxVersion`, `dataVersion`) and UUID
paths.

> **Observed in the alpha reference code (non-normative).** At commit 1a63082 of the IFCX
> development repository: the loader accepts the TypeSpec header and UUID paths, although the
> generated OpenAPI file still requires `version` and a path pattern that rejects UUIDs. The
> order of `imports` does not give the layer order. Several `inherits` edges apply in member
> order, later edges winning. The composer turns the children of a removed node into roots,
> rejects `null` in a typed attribute, and carries an old derived record and old geometry over
> a changed input unchanged. The validator checks only that a number is a number and an
> array's items. The viewer fetches every import URL without an integrity check, and shows
> baked nodes that no record lists. The rules below do not depend on any of this.

Keys use the provisional publisher prefix `ifclite::param::`; schema authority, version
collisions and migration ownership are open ([ADR 0001](adr/0001-ifcx-extension-namespace.md)). The `definitionKey` is derived from the
definition id: reversed DNS labels joined by `.`, then `::`, then the path segments joined
by `.`. `example.org/sanitary/wall-basin` gives `org.example::sanitary.wall-basin`.

| Key | Schema | Meaning |
|---|---|---|
| `ifclite::param::value::<definitionKey>::<inputId>` | generated | one input value |
| `ifclite::param::slot::<definitionKey>::<inputId>` | generated | one slot value |
| `ifclite::param::bind::<definitionKey>::<contextName>` | generated | a non-parent context binding (v1.1) |
| `ifclite::param::ref` | core | the pin: `{definition: "<id>@<version>", digest}` |
| `ifclite::param::row` | core | the row a writer expanded |
| `ifclite::param::catalog` | core | on a type node: `{manufacturer, uri, disclaimer?, articleNumber?, gtin?, gln?, status?, successor?, validFrom?, validTo?, text?, package?, digest?}` |
| `ifclite::param::classification` | core | on a type node: the definition's `classification` list |
| `ifclite::param::derived` | core | the derived record |
| `ifclite::param::baked` | core | marks a baked node: `{outputDigest}` |
| `ifclite::param::bakeProfile` | core | on the project node: `{representations, cutHeight?}` |
| `ifclite::param::definition` | core | an embedded canonical document as one string |
| `ifclite::param::stale` | core | `{status: stale \| failed, reason}` set by the owning writer |

**Types and occurrences.** A type node carries the class, `ref`, `catalog`,
`classification`, `row`, the value keys a writer set and the type-scoped `properties`. An
occurrence inherits its type through the edge named after its class: drop `Ifc`, lower-case
the first letter, append `Type` (`IfcSanitaryTerminal` gives `sanitaryTerminalType`).
Materials are inherited through `material`. The derived record and the baked children sit on
each occurrence; equal bakes share one baked node by content path. A type node is a node an
occurrence inherits through a `*Type` edge, or a node with no `*Type` edge of its own that
has a `*Type` class, `ifclite::param::row` or `ifclite::param::catalog`. It carries no
derived record and no baked children. The composed node reads the type node's attributes
first and the occurrence's over them.

**Layering.** The writer states the layer order explicitly. A later opinion replaces an
attribute value whole, never merging its members. Child names never contain `/`, which
addresses a path. A writer never lets two `inherits` edges of one node supply the same
attribute. An opinion addressed through a child path (`<occurrence>/Body`) changes that use
of a baked node only, so `outputDigest` is checked on the composed node at each use. An
ifcx-param reader does not show the children of a removed node. A writer never writes `null`
into a typed attribute.

**Core schema.** Published once by ifcx-param, version 1; exact JSON in
[catalog-products.ifcx](examples/catalog-products.ifcx). Every file carries the same
descriptors, so files federate in either order. `derived` is one Object schema that requires
only `sourceHash`, `outputDigest` (child name to digest) and `evaluator`. The members a
record must have depend on its role, an ifcx-param check:

| Role | Required | Optional |
|---|---|---|
| Occurrence, generated child | `inputsHash`, `sourceHash`, `dependencies`, `outputDigest`, `evaluator`, `language`, `tolerance` | `context`, `outputs`, `ports` |
| Cut host (v1.1) | as an occurrence, plus `cuts`, `baseKnown` | as an occurrence |
| Plain host (v1.1) | `sourceHash`, `outputDigest`, `cuts`, `baseKnown`, `evaluator` | none |

An `ifclite::param::` key the key table above does not list is a validation error.
ifcx-param validation does its own shape checks (integers, array bounds, enum membership,
references that resolve) and does not rely on the IFCX validator for them.

**Generated schema.** Produced from the pinned definition: one entry per input, typed after
the [value-type table](#definition-documents); a material Object `{ref: String}`; a slot
Object `{definition: String, digest: String, values?: Object}`. ifcx-param validation checks
enum membership against the pinned definition, so a key's generated schema stays the same
when members are appended. Changing an input's type needs a new id and a `rename` migration.

**Schemas in files.** A file inlines every schema it uses, the stock `bsi::` and `usd::`
entries included, and its `imports` is empty. A loader that works offline or on pinned
content never follows an import URL. A property the stock schemas lack goes under a publisher key, never under
`bsi::`: the elbow's nominal diameter is `org.example::prop::NominalDiameter`. A validator
that knows ifcx-param regenerates the core and generated schemas from the pinned definitions
and rejects a file whose inline copy differs. With an unresolved definition, a reader treats
the object as baked only and does not trust its inline generated schema.

**Structured values.** Numbers are SI; angles are radians. A point or vector is an Array of
3 Real; a frame is `{origin, axis, refDirection}`; a material `{ref: "<material node
path>"}`; a slot value `{definition: "<id>@<version>", digest, values}`; a binding (v1.1)
`{node: {ref: "<path>"}, anchor?}`.

**Nodes.** Abbreviated from [catalog-products.ifcx](examples/catalog-products.ifcx).

```jsonc
{ "path": "f0a59a2d-77de-54d5-8145-ee357aaf21d8",               // type node, row B600
  "attributes": {
    "bsi::ifc::class": { "code": "IfcSanitaryTerminal", "uri": "…" },
    "bsi::ifc::prop::TypeName": "B600",
    "ifclite::param::ref": { "definition": "example.org/sanitary/wall-basin@1.0.0", "digest": "sha256-6693…" },
    "ifclite::param::row": "B600",
    "ifclite::param::catalog": { "manufacturer": "Example Sanitary Ltd", "articleNumber": "WB-600-450",
      "gtin": "9520000006006", "status": "active", …, "digest": "sha256-f34c…" },
    "ifclite::param::classification": [ { "system": "ETIM MC", "code": "MC000287", "version": "3", "uri": "…" } ],
    "ifclite::param::value::org.example::sanitary.wall-basin::width": 0.6,
    "ifclite::param::value::org.example::sanitary.wall-basin::tapHoleOffset": 0.09,
    …, "bsi::ifc::prop::Width": 0.6, "bsi::ifc::prop::Depth": 0.45 } },

{ "path": "039e09fd-5c07-5fb4-887b-a3f57836d52d",               // occurrence
  "inherits": { "sanitaryTerminalType": "f0a59a2d-77de-54d5-8145-ee357aaf21d8" },
  "children": { "Body": "734254ad-…", "Clearance.installation": "c171ed23-…", "Clearance.functional": "a0b824ec-…" },
  "attributes": { "bsi::ifc::class": { "code": "IfcSanitaryTerminal", "uri": "…" },
    "usd::xformop": { "transform": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[1,0,0.85,1]] },
    "ifclite::param::derived": { "inputsHash": "sha256-32a3…", "sourceHash": "sha256-09f5…",
      "dependencies": { "definition": "sha256-6693…", "uses": {}, "packages": {} },
      "outputDigest": { "Body": "sha256-b4af…", "Clearance.installation": "sha256-7849…", "Clearance.functional": "sha256-f2d9…" },
      "ports": { "waste": { "frame": { "origin": [0, -0.225, -0.45999999999999996], "axis": [0,0,-1], "refDirection": [1,0,0] },
                            "domain": "PIPE", "flow": "SOURCE", "system": "DRAINAGE", "code": "1",
                            "connectionTypes": ["…/CT000001"], "nominalSize": "1 1/4 inch", "size": 0.032 }, … },
      "evaluator": "ifcx-param-example-build/1", "language": "ifcx-param/1.0", "tolerance": 1e-06 } } }
```

The baked `Body` node `734254ad-…`, shared by both `B600` occurrences, holds
`usd::usdgeom::mesh`, inherits `material`, and carries `ifclite::param::baked` with
`outputDigest` `sha256-b4af…`.

**Baked children.** Names are `<identifier>`, plus `@<targetView>` when the entry has one,
plus `.<part>` when the representation is split. Solids split by part: an op whose `material`
is a bare reference to a material input belongs to the part named after that input; any
other `material` expression needs an explicit `part` on the op. A representation whose
solids resolve to one part is stored unsplit. Each part's node inherits its material node.

**What is stored.** `Body` is stored when the definition's `Body` representation yields
geometry. A definition whose output is only child elements stores no `Body`. When the
effective bake profile includes `Clearance`, each envelope is stored as
`Clearance.<envelope id>`, a closed mesh with `usd::usdgeom::visibility` set to
`invisible`, and is exported as a `Clearance` representation where the target schema has
that identifier. An instance whose first evaluation fails stores no body and a diagnostic.
Every pinned node other than a type node that has baked children carries a derived record;
a pinned node without one has no baked children (a failed first evaluation).

**Embedded documents.** A canonical definition or data package travels in a file as a node
carrying `ifclite::param::definition`, a string holding the canonical JSON. The node is a
child of the project named `definition:<hex digest>`; its path is UUIDv5(identity
namespace, `"definition/" + document digest`). The digest is over the UTF-8 bytes of that
string.

**Bake profile.** `{"representations": [<identifier>, …], "cutHeight"?}` on the project
node, for example `{"representations": ["Body", "Clearance"]}`. The effective profile of a
definition has the same shape: `Body` plus the listed identifiers it declares, sorted, plus
`cutHeight` when it declares a view cut (v1.1). A definition with at least one envelope
declares `Clearance`. Envelopes are baked only when the
effective profile includes `Clearance`; a project profile of `["Body"]` bakes none. The
basin's is `["Body", "Clearance"]`, the elbow's `["Body"]`.

## Hashes

*Release: v1.0.*

All hashes are SHA-256 over RFC 8785 bytes of the stated preimage, written
`sha256-<lowercase hex>`. Numbers in preimages are binary64 serialised as RFC 8785 does
(`1.0` is `1`).

| Hash | Preimage | Used for |
|---|---|---|
| document digest | the canonical document, all bytes | pins (`ref`, slot `digest`, package `digest`) |
| evaluation digest | the canonical definition minus metadata (below) | `sourceHash` |
| package evaluation digest | the canonical package minus `version`, `licence`, `outputGrant`, `migrations`, `label`, `description`, and every column whose role is not `input` or `lookup`, with its cells; each row keeps its id even when no cell remains | `sourceHash` of definitions that look it up |
| `inputsHash` | `{"v": "ifcx-param-inputs/1", "attributes": A}` | recheck trigger without an evaluator |
| `sourceHash` | `{"v": "ifcx-param-source/1", "language", "definition", "uses", "packages", "bakeProfile", "values", "context", "cuts"}` | stale check by an evaluator |
| `outputDigest` | `{"attributes", "inherits"}` of one baked node (below) | byte consistency of stored geometry; baked node path |
| body key | as `sourceHash`, restricted to what reaches one representation, plus `representation` | local result caches only; never stored |

**Evaluation digest.** Metadata is removed only at these locations: top-level `version`,
`licence`, `outputGrant`, `disclaimer`, `migrations`, `flex`, `label`, `description`,
`manufacturer`, `uri`, `classification` and `frameConvention`; `label` and `code` of each
enum member; `label`, `description`, `ui` and `displayUnit` of each input; `displayUnit` of
each property in the top-level `properties` and in an op's `properties`, a property written
`{expr, displayUnit}` becoming its bare expression; `message` of each check; columns whose
role is not `input` or `lookup`, with their cells (a property column's `displayUnit` with
them), in inline tables. Pins reduce to ids: a `use` op's `ref` becomes `{definition: "<id>"}`, a slot default
keeps `definition` as the id and drops `digest`, a lookup package keeps `package` as the id
and drops `digest`. The resolved versions enter `sourceHash` through `uses` and `packages`,
so a metadata-only repin of a nested definition leaves `sourceHash` unchanged.

**`inputsHash`.** `A` holds, from the composed node, `ifclite::param::ref`,
`ifclite::param::row`, and the value, bind and slot keys of the pinned definition's
`definitionKey` that name a declared input or context; any other key with those prefixes is a
validation error. Absent keys are omitted. A mismatch is
a recheck trigger, not an error: an evaluating writer recomputes `sourceHash`; if it is
unchanged, the writer refreshes `inputsHash` without re-meshing; otherwise the object is
stale.

**`dependencies`.** The record lists the document digests evaluation read: `definition`,
`uses` (use site to digest) and `packages` (table name, prefixed by the use site when nested,
to digest). A reader without an
evaluator can check two things: the raw inputs match `inputsHash`, and each listed document
is the one now pinned and present. It cannot check a change to the bake profile, a host or
its cuts, or whether the stored geometry is what the definition computes. Those need an
evaluator.

**`sourceHash`** fields: `language` is the root's language version; `definition` its
evaluation digest; `uses` maps each expanded `use` site to the evaluation digest resolved
there, not deduplicated; `packages` maps each lookup table that evaluation reads (prefixed by
the use site when nested) to its package evaluation digest; `bakeProfile` is the effective
profile; `values` holds every declared input of the root after defaults (quantities as SI
doubles, enums as member ids, unset inputs without a default as `null`, materials as node paths
(never a URI), slots
as `{definition: "<id>", values}` with the slot value's own `values` as stored, neither the
`use` op's bindings nor the child's defaults, which enter the child's own `values`);
`context` maps each bound context the definition reads to an object of the fields it reads,
in SI, and omits unbound contexts and absent fields (a bare name reads every field; a
context read only by `isBound` is `{}` when bound); `handedness` is a top-level string,
`normal` by default, present when an expression names it and always for an element produced
by a `use`; `cuts` is `[]` except on a cut host (v1.1, [Hosts and cutting](#hosts-and-cutting)).

**`outputDigest` and baked node paths.** The preimage is the baked node's own attributes in
layer-composed form, without its `ifclite::param::baked` marker, and its own `inherits`, `{}`
when it has none. Writers and verifiers use this one rule. The derived record's
`outputDigest` maps each stored child name to its digest; there is no aggregate. The baked
node's path is UUIDv5(identity namespace, `"baked/" + outputDigest`), so equal content gives
one node. A node a baked node inherits carries no geometry, visibility or transform
attribute, since those would change the baked result outside its digest; a verifier checks
it. A baked mesh has finite points and triangle indices that are integers within its points.
A reader that uses baked geometry for analysis or export recomputes each digest and checks
the mesh; on a failure it withholds that geometry from analysis and export and shows it with
a diagnostic.

**What a hash supports.** Byte consistency (each digest matches the bytes it names) and
input match (the stamps match the current inputs). A reader that re-evaluates may also
compare its result with the stored geometry within a tolerance it chooses; that result is
never stored. No hash says how geometry was made, who made it, or that it may be reused.
v1.0 is unsigned: a publisher name in a document is a claim, anyone can publish a definition
under any name, and only locally provisioned digest pins authorise evaluation
([ADR 0011](adr/0011-versioning-distribution-and-resolution.md)). Reader status is defined
in the [glossary](#glossary).

**Strings are data.** No string from a definition, package or layer is interpreted as
markup, a path, a formula or STEP syntax; exporters and viewers encode every string for their
target. URI members are absolute `https` URIs without user information. A loader takes fetch
locations only from local policy, never from model data. A duplicate member name in a definition, a
package or an extension attribute is a load error.

## `use` and slots

*Release: v1.0.*

`use` inserts another definition. It has a required `id`, and either `ref`
(`{definition: "<id>@<version>", digest}`) or `slot` (the name of a slot input). `values`
binds the nested inputs with expressions in the parent scope; `context` passes bindings
only when listed; `at` places it. `shared: true` makes the result a child element with its
own class, pin, values and baked `Body`; otherwise its geometry merges into the parent's
representations. A slot input declares an IFC class and the inputs and ports a candidate
must have; its value is `{definition, digest, values}`. A slot input is type-scoped unless it
says `"scope": "instance"`.

**Nested value precedence**, highest first: the `use` op's `values`; the slot value's
`values`; the nested definition's defaults. A slot value may set only inputs the `use` does
not bind.

**Generated children carry output, not overrides.** A shared child has no type node. The
writer stores the resolved value of every input of its definition on the child, so a reader
sees them without evaluating. They are not edited directly: edit the parent or its slot
value.

**Mirroring** a `use` passes `handedness: mirrored`; the child is placed at the reflected
frame with local x negated, so its placement stays rigid, and its mesh is baked mirrored
([ADR 0010](adr/0010-composition-iteration-and-generated-identity.md)).

## Generated identity

*Release: v1.0; keyed repeats that produce shared-use children from v1.1; `repeat` over `element` from v1.3.*

Every `element` and `use` op has a required `id`. A generated child's path is
UUIDv5(identity namespace, `<parent path>` then, for each enclosing non-shared `use` and the
op itself, `"/" <op id>` plus `"/" <key>` for each enclosing `repeat`, outermost first), over
UTF-8, so a shared `use` nested in two non-shared uses gets two GlobalIds. The identity
namespace is `6694cf7f-4e93-5e1a-b699-8a6a365d411b`, which is UUIDv5(URL namespace,
`urn:ifcx-param:identity:1`). A use site is `<op id>` plus `:<key>` per enclosing repeat;
nested use sites join with `/`. The child's name in its parent's `children` is its use site
with `/` replaced by `~`, since a child name never contains `/`. Keys match
`[A-Za-z0-9_.-]{1,64}`. `group`, `place`, `mirror` and `switch` add nothing to identity;
placing one `use` twice is a duplicate-key error. The IFC GlobalId is the path's 128 bits in
IFC base-64: `handle:sash1` in [casement-in-wall.ifcx](examples/casement-in-wall.ifcx) has
path `c79d1f0d-8531-5a03-ac5b-b70f4e291478` and GlobalId `37dHyDXJ5Q0wnRjmzEAHHu`.

`repeat` takes `count`, a literal `max` and an `index` binding. `key` is required when the
body contains `use` or `element`; a keyless repeat is for plain geometry only. Keys must be
distinct within one repeat, so every expanded use site and generated child has its own
address. A verifier identifies generated children from the definition's `use` and `element`
op ids, not from the form of the name. A key built from the index alone gets
a lint warning unless the repeat says `"keyKind": "ordinal"`. When an evaluation no longer
produces a key, the writer deletes that child in its own layer and reports it.

## Evaluation and errors

*Release: v1.0. Steps marked v1.1 apply from that release.*

1. **Intake.** The intake limits apply before parsing materialises anything; an over-limit
   payload is not rendered ([Resource limits](#resource-limits)).
2. **Resolve** each pinned definition and package from the file bundle, then the
   content-addressed cache; a network fetch only as an explicit policy-gated step. A digest
   not on the locally provisioned pin list, or whose document's id and version differ from
   the reference, is not evaluated: the baked geometry is shown with a diagnostic. v1.0 has
   no yank mechanism; the index that will carry yanks ships later.
3. **Load.** Check the digest on the raw bytes, parse with the document depth cap, reject
   bytes that are not in canonical form, typecheck, reject cycles in `derived`, `datums`
   (v1.1), op references and bindings, and compute the static cost bound, charging every
   expanded `use`; a slot `use` is charged at the candidate its slot value resolves to, read
   before the bound.
4. **Resolve values and context.** Composed value and slot keys, defaults for missing keys,
   then context: `handedness`; from v1.1 the parent host, `bind` keys and the view cut
   (`kind: "viewCut"`). A context bound to `null` is unbound, a bare name reads the whole
   binding, and a missing field is an error. An
   instance override of a type-scoped input is a validation error. Ranges and steps are
   checked; a length step is measured from the range's lower bound, or 0, on the shortest
   round-trip decimals of the stored doubles.
5. **Checks**, reading derived values and datums (v1.1). Every check is evaluated.
   A failed `error` check means no geometry and no outputs; a failed `warning` check is a
   diagnostic. An error in a check's expression fails that check with severity `error`; the
   other checks are still evaluated. A check's expression is boolean.
6. **Geometry** per representation in the effective bake profile. An op whose `when` is
   false yields nothing and its arguments are not evaluated.
7. **Mesh** in a cancellable worker, under the [segment-count rule](#tessellation). A boolean
   the kernel rejects is an error. A deterministic limit or a watchdog ends the instance
   [failed or pending](#glossary).
8. **Cut** hosts (v1.1).
9. **Emit** atomically: baked nodes, derived record, properties, `ifc` attributes, generated
   children, diagnostics. A fatal error writes nothing; a stored body stays, shown with a
   diagnostic, and the owning writer may set `ifclite::param::stale` to `failed`.

**Error model** ([ADR 0003](adr/0003-expression-language-units-and-geometric-types.md)). An
error propagates strictly. `if`, `switch`, `&&` and `||` evaluate lazily left to right.
Errors: a non-finite result, division or `mod` by zero, `sqrt` of a negative, integer
overflow past ±(2^53 − 1), `count` outside `0..max`, a duplicate or malformed key, an exact
`lookup` miss, `at` out of range, reading an unset input that has no default outside
`isSet`, arithmetic on an unset value, unbound optional context, a string or list over its
cap. Derived values are evaluated on demand: an error stops evaluation only when it reaches
a geometry argument, an output, or an `ifc` or property value; one that reaches a check fails
that check (step 5). An error in a derived value nothing reads has no effect.

**Numbers.** Scalars must be bit-exact across implementations: `sin`, `cos`, `tan` and `atan2`
come from one pinned reference math library, chosen in M0, and
`sqrt` and arithmetic are IEEE 754 binary64 ([ADR 0004](adr/0004-numeric-determinism.md)). Geometry is compared within a
tolerance.

### Tessellation

A kernel meshes each curved op, circles and arcs included, with a fixed number of segments.
The segment counts are normative because they determine the meshes and so the output
digests. The rule itself is pending ([M0 deliverable 8](implementation.md#m0-specification-deliverables)).

## Federation and merge

*Release: v1.0.*

A party writes derived records and baked nodes only in its own layers
([ADR 0006](adr/0006-always-baked-geometry.md)), composed by the [layering](#ifcx-carrier)
rules. Detecting stale and cut-pending instances is the ifcx-param reader's job, since
composition does not invalidate a record: it compares the composed inputs, `Void`, placement
and stamps. Instances that another party's
type edit makes stale stay stale in storage; evaluating readers re-evaluate them in memory
under budget and show current, pending or failed, other readers show them unverified; the
owner rebakes at its next save.

Derived records never conflict in a merge. A merge that changes a node's inputs keeps that
node's derived record and sets `ifclite::param::stale`. Any layer may write a baked node,
since equal content means an equal path and equal bytes. Re-evaluation that changes an occurrence's
output points that occurrence at a new baked node, masking its reference to the old one in
the writer's layer; it never removes the old node, which other occurrences may share. No
per-layer operation removes a baked node: zero references in one layer do not show that no
other layer uses it. Removal is a compaction over the composed stack, which sees every
reference. Before compaction a file may hold baked nodes that no record lists; ifcx-param
readers ignore them.

## Resource limits

*Release: v1.0.*

Semantic counters (static cost, expansion, lookup work, text and list bytes) are meant to
be deterministic: exceeding one is an error with a specified error code, and the draft
proposes a conformance case for each. Peak memory, kernel work and wall time are
implementation watchdogs and are not conformance-tested. Which outcome each gives is in the
[glossary](#glossary) under failed and pending ([ADR 0017](adr/0017-resource-limits.md)).

| Phase | Limit | Placeholder |
|---|---|---|
| Intake | File bytes, before parsing materialises anything | 512 MiB |
| Intake | Embedded definition string, decoded, before allocation | 4 MiB each, 64 MiB per file |
| Intake | Baked mesh or curve read from a file / all in one file | 1,000,000 vertices per node / 50,000,000 elements |
| Intake | Nodes, attributes and nesting depth of the IFCX structure | 1,000,000 / 10,000,000 / 64 |
| Resolution | Import depth; cycles rejected | 8 |
| Resolution | Expanded `use` occurrences, each charged, repeated and shared slots included | 4,096 |
| Load | JSON nesting depth of a document, enforced while parsing | 600 |
| Load | AST depth / nodes per definition | 256 / 100,000 |
| Load | `pow` exponent | 16 |
| Load | Weighted cost: per-op weights × enclosing iteration bounds × `use` expansion | 10,000,000 units |
| Load | Table size / points in one literal | 10,000 rows, 1,000,000 cells / 100,000 |
| Evaluation | List length (`range`, `map`, declared `max`) | 10,000 |
| Evaluation | `lookup` key cells checked and string comparison work, metered before the scan | 10,000,000 units per instance |
| Evaluation | String length; `format` metered before allocation | 4,096 code points |
| Evaluation | Aggregate list bytes, metered before allocation | 16 MiB per instance |
| Kernel (watchdog) | Peak memory of the geometry job, cancellable | 1 GiB |
| Kernel (watchdog) | Kernel steps, cancellable | 10,000,000 steps per instance |
| Bake | Emitted records / baked output per instance | 100,000 / 1,000,000 vertices, 64 MiB |
| Per file | Instances evaluated, vertices baked / wall time (watchdog) | 100,000 / 50,000,000 / 120 s |
| Per file | Weighted cost and `lookup` units over all instances and flex cases | 1,000,000,000 units each |

All numbers are placeholders. Intake, resolution, load and evaluation limits are calibrated
and frozen in M0; kernel weights and watchdog values in M1. AST depth counts the nodes on the
longest root-to-leaf path, a `lit`'s arguments adding none, and lowering enforces the same cap.

# Part 2. Hosted openings

## Worked example: a casement window

*Release: v1.1 (preview).*

[examples/casement-window.json](examples/casement-window.json) is the v1.1 worked example
and [examples/casement-in-wall.ifcx](examples/casement-in-wall.ifcx) its carrier. Object
frame: right-handed, Z up, X along the width, Y from the host's exterior face towards the
interior, origin at the bottom-left of the opening on the exterior face. `opening: left`
puts the hinges on the left seen from the exterior (own convention, to be checked against
IFC handing and EN 12519).

The window adds to Part 1: a `host` context from the parent with `thickness` read from
`bsi::ifc::prop::Width`; an optional `cut` context of kind `viewCut`; datums; a keyed `repeat` over a
shared `use` of the [lever handle](examples/lever-handle.json) through a type-scoped slot; a
`Void`; and authored plan symbols. The plan's cut classes follow the cut's actual height:

```json
"isCut": { "type": "boolean", "expr": "= isBound(cut) && cut.height > 0 m && cut.height < height" }
```

In the carrier, the type node comes from row `W15H12` of the inline table. The occurrence
is a child of a plain IFCX wall and has `Body.frameMaterial`, `Body.glazingMaterial`, `Void`
and two generated handles that share one baked `Body`. The window and handle definitions
are embedded, so the file evaluates offline. The bake profile there is `["Body"]`: the 2D
carrier for several styled curves per child is an open v1.1 point.

## Context

*Release: v1.1; the reserved `handedness` context is v1.0.*

`handedness` reads as a bare name in any definition and is `normal` unless a mirroring
`use` produced the element. `context` maps a context name to a declaration: `from`
(`"parent"`) or `kind` (`viewCut`; `level` and `joins` from v1.2), optionally `class` (the
IFC classes a parent may have), `required`, `provides` and, for a list context, `max`. `provides` maps each field the definition reads to
`{type, from?}`, where `from` is `{output?, attribute?}`: the host's interface output of that
name, else the host attribute, which is how a plain host supplies a field. How context
values enter `sourceHash` is in [Hashes](#hashes).

## Hosts and cutting

*Release: v1.1.*

Three stages, in this order, so no cycle arises:

1. **Host evaluation** produces the uncut body, stored as `BodyBase`, and the host's
   `interface.outputs` (a wall's `thickness`), recorded in its derived record's `outputs`.
2. **Opening evaluation** reads the host's outputs through context and produces each
   opening's `Void`, whatever the bake profile; `Void` is stored as a child but is not part of
   the hashed effective profile.
3. **Cutting** produces `Body` = `BodyBase` minus every hosted `Void` at its
   occurrence-to-host transform, in sorted child-path order.

A cut host's `sourceHash` adds `base` (the `BodyBase` digest) and lists `cuts`, sorted by
`child` then `void`: `{child, void, digest, transform}`. A plain (non-parametric) host's
`sourceHash` is over `{"v": "ifcx-param-source/1", "base", "cuts"}`; its record has the
plain-host members of the [core schema](#ifcx-carrier).

**Who writes.** A writer with write authority over the host's layer cuts and writes the
host's `Body` and record in the same write as the opening change. A writer without that
authority writes only the opening. The host is then *cut pending*: its composed opening
children have a `Void`, digest or transform that its `cuts` stamp does not list, which any
reader can check without evaluating. Readers keep showing the stored `Body` until the host's
owner recuts.

**Uses.** `Body` is authoritative for display, clash and net quantities. `BodyBase` serves
re-cutting, gross quantities and export; it and `Void` are invisible and not clash inputs.

**Known base.** `BodyBase` is written only by an evaluator, or by a writer that knows the
geometry is uncut. Otherwise the host's record carries `baseKnown: false`: removing or moving
an opening is refused with a diagnostic, and export uses the baked-only route
([ADR 0012](adr/0012-ifc4-export.md)).

**Placement.** v1.1 restricts hosted placements to upright hosts and openings (rotation
about Z only). IFC export writes the uncut `BodyBase` with `IfcOpeningElement`,
`IfcRelVoidsElement` and `IfcRelFillsElement`.

## View cut and authored 2D

*Release: v1.1.*

The bake profile's `cutHeight` is measured from the occurrence's storey. A `viewCut`
context's `height` is `cutHeight` minus the elevation of the occurrence origin above that
storey, so it is a local plane in the object frame. Authored 2D ops (`line`, `arc`,
`polyline`, `fill`, `textAnchor`) carry `class: cut | projection` and a `style` role
([ADR 0016](adr/0016-2d-symbols-and-representations.md)).

## Datums

*Release: v1.1.*

A datum is a plane normal to x, y or z, or an axis where two such planes meet, in a named
frame: the object frame by default, or (v1.3) a frame datum given by `in`. Planes are defined by
`plane` + `at`, `offset` + `by`, `midpoint` of two parallel planes, or `mirror` + `about`
(the plane `mirror` reflected about the plane `about`). An `offset` whose `by` is a single input reference is a labelled dimension
the viewer draws with a grip. In an expression a datum is its signed offset, a length
([ADR 0002](adr/0002-declarative-core-and-datums.md)). From the window:

```json
"left": { "plane": "x", "at": {"q": "0", "u": "m"} },  "right": { "offset": "left", "by": "= width" },
"mid": { "midpoint": ["inL", "inR"] }
```

# Part 3. Design direction

These sections record direction only. Findings against their draft examples are open
points in [examples/README.md](examples/README.md).

## v1.2 and v1.3

*Release: v1.2 and v1.3.*

v1.2 adds path inputs (a start point and line or arc segments, `pointAt`, `tangentAt`,
`frameAt`, `offsetPath`), `layerSet` and `profileSet` values, `sweepLayers`, and join records
`{end, plane: {point, normal}, mode: butt | miter}` applied as `clips` on solids
([ADR 0015](adr/0015-materials-and-layer-sets.md)). The join seam, the material partition
of a layered body and branch-to-interior joins are unresolved. v1.3 adds nested `repeat`
over `element` and frame datums derived from expressions (a stair's pitch frame). Drafts: [wall.json](examples/wall.json),
[railing.json](examples/railing.json), [stair.json](examples/stair.json).
