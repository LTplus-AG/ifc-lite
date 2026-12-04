# ifcx-param spec sketch

This is a design sketch, not yet a specification, but it governs where documents differ. It fixes
the names, keys, hash preimages and rules the [ADRs](adr/README.md) use and shows them on worked
examples. The normative text grammar, the op catalogue with every field, hash byte vectors, record
schemas and conformance vectors are open: they are deliverables of the M0
[milestone](implementation.md#milestones), which has no date. An ADR records a decision and its
reasons. Full example files are in [examples/](examples/README.md).

**Conventions.** Part 1 is the proposed normative text for v1.0, except its examples and its rows
for later releases ([Release](#definition-documents)). Example files are illustrative, the core
schema descriptors they carry included ([Core schema](#ifcx-carrier)). Parts 2 and 3 are design direction and the annexes are
informative. Every rule in Part 1 names its consequence, one of the [error kinds](#error-kinds).
Duties on writers, readers, validators and exporters use MUST and MUST NOT as in BCP 14 (RFC 2119,
RFC 8174) when, and only when, they appear in capitals. Placeholders and undecided rules are listed
in [Annex C](#annex-c-open-items).

## Releases

The Release columns of this sketch's tables give the release of each construct
([Release](#definition-documents)); the [README](README.md#releases) summarises the releases in
plain words. Part 2 covers v1.1; Part 3 gives direction for v1.2 and v1.3. A document declares its
release in `language` ([Definition documents](#definition-documents)). Annex A holds worked
examples, Annex B observations about other implementations and Annex C the open items.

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
| segment-count rule | The rule that fixes how many segments a kernel uses for each curved op ([Tessellation](#tessellation)). |
| evaluation digest | SHA-256 of a definition without the metadata listed under [Hashes](#hashes). |
| type node | The IFCX node for one product type: class, pin, values, catalog fields. |
| occurrence | A placed instance that inherits a type node and carries the baked geometry. |
| instance | An occurrence or a generated child: the unit that is stamped. Errors in a generated child belong to its top-level instance ([Error kinds](#error-kinds)). |
| derived record | `ifcxparam::derived` on an occurrence: hashes, dependencies, ports, evaluator. |
| stamp | The hashes `inputsHash` and `sourceHash` and the dependency list in a derived record ([Hashes](#hashes)). |
| stale, failed, pending, not evaluable, current, unverified | Instance statuses ([Instance status](#instance-status)); `stale` and `failed` are also stored markers. |
| cut pending | See [Hosts and cutting](#hosts-and-cutting). |
| baked node | A node holding evaluated geometry, addressed by the digest of its content. |
| bake profile, effective profile | The representation identifiers a project stores, such as `Body` and `Clearance`; the part of them one definition declares ([Bake profile](#ifcx-carrier)). |
| use site | The name path of a nested definition inside its parent, repeat keys included (`handle:sash1`). |
| port | A typed connection frame on an object, such as a drain outlet. |
| envelope | A box of space an object needs, such as room to operate or maintain it, or the round cut-out a recessed product needs ([Envelopes](#envelopes)). |
| supplied mesh | A triangle mesh the publisher supplies, named by its mesh digest and placed by the `mesh` op ([Supplied meshes](#supplied-meshes)). |
| flex case | A stored test: input values plus the derived values and check results they must produce. |
| frame convention | The declared origin and axes of the object frame, for example `etim-mc`. |
| `handedness` | The reserved context, `normal` or `mirrored` ([Mirroring](#use-and-slots)). |
| value key | The attribute on a node that holds one input's value ([Stored values](#stored-values)). |
| pinned node | A node whose composed attributes hold `ifcxparam::ref`: a type node, an occurrence that inherits one, or a generated child. |
| candidate | The definition a slot value names, tested against the slot input's `requires`. |
| static cost bound | The weighted cost of a definition, computed at load ([Resource limits](#resource-limits)). |
| per-file limit | A limit in a Per file row of [Resource limits](#resource-limits). |
| watchdog | A non-deterministic limit: memory, kernel steps or wall time ([Resource limits](#resource-limits)). |
| diagnostic | A message a tool reports to its user ([Error kinds](#error-kinds)). |
| file bundle | The IFCX files being composed, with the documents they embed. |
| content-addressed cache | A local store of documents keyed by their document digest. |
| writer, evaluating writer | A tool that writes IFCX files holding ifcx-param keys; an evaluating writer also evaluates definitions. |
| reader, evaluating reader | A tool that reads such files; an evaluating reader also evaluates definitions. An ifcx-param reader is a reader that applies this sketch's rules. |
| loader | The part of a reader or writer that resolves, checks and loads documents ([steps](#steps) 1 to 3). |
| validator | A tool that checks a file against this sketch's rules and reports what breaks them. |
| exporter, viewer | A tool that writes IFC from a file ([export mapping](export-ifc4.md)); a reader that displays a file. |
| kernel | The geometry library that meshes procedural records. |
| party, layer | A party is a person or organisation that writes files; a layer is one IFCX file in a composed stack. A party's own layers are those it writes; the writer of an instance's layer is the party whose layer holds its derived record or, when no layer holds one, the party that writes the topmost layer with an opinion on the instance's node. |

# Part 1. ifcx-param v1.0

Rows and members marked 1.1 or later are described in Parts 2 and 3. A document that declares
`ifcx-param/1.0` and uses one is a load error ([Release](#definition-documents)), so a v1.0
implementation can skip them.

## Error kinds

A failing rule in Part 1 has one of these consequences. A watchdog or a per-file limit is not an
error; it leaves instances pending ([Resource limits](#resource-limits)).

* A *load error* means the document cannot be used at all: a loader rejects it, and nothing that
  pins it is evaluated.
* An *evaluation error* fails one instance, and none of its outputs is written ([step 9](#steps)). An
  error while evaluating a generated child is an evaluation error of the top-level instance that
  generates it. The [Error model](#error-model) lists the evaluation errors and says how errors
  propagate.
* A *validation error* means a file or a node breaks a carrier rule, and a validator reports it
  against that file or node. What a reader or evaluator then does with a failed node is open
  ([Annex C](#annex-c-open-items) item 52).
* A *lint warning* is reported; nothing fails.

One failure has one kind. A load error never depends on a node's values. A validator that
evaluates reports an evaluation error of a node as a validation error of that node. An evaluation
error or a rejected value while expanding a type node is a validation error of that type node
([step 7](#expanding-a-type-node)). A file that breaks a writer MUST is a validation error unless
the rule states another kind.

No carrier key holds a diagnostic in v1.0.

## Definition documents

Every document declares `form` (`"source"` or `"canonical"`), `kind` (`"definition"` or
`"package"`) and `language` ([Release](#definition-documents)), and is identified by `id` and
`version`. A `form` or `kind` outside these values is a load error. A definition's members fall
into layers. [Hashes](#hashes) lists the metadata the evaluation digest leaves out.

| Layer | Members | Release |
|---|---|---|
| Identity | `form`, `kind`, `id`, `version`, `language`, `class`, `manufacturer`, `uri`, `classification`, `frameConvention`, `licence`, `outputGrant`, `disclaimer` | 1.0 |
| Parameters | `enums`, `inputs`, `tables` | 1.0 |
| Context | `context` ([Context](#context)) | 1.1 |
| Logic | `derived`, `checks`, `datums` (1.1) | 1.0 |
| Output | `representations`, `interface` (`anchors`, `ports`, `envelopes`, `outputs` (1.1), `voids` (1.1), `label`, `description`), `properties`, `ifc` | 1.0 |
| Metadata | `migrations`, `flex`, `label`, `description` | 1.0 |

The id is `<dns-name>/<path>` (lowercase; DNS labels `[a-z0-9-]`, path segments
`[a-z0-9][a-z0-9-]*`), and `version` follows Semantic Versioning 2.0.0; any other id or version is a
load error. `licence` and `outputGrant` are optional on a definition and required on a data package
([Data packages](#tables-and-data-packages)); a data package that lacks either, or a document in which either
is `null`, is a load error.
`manufacturer` names the publisher as it should appear on schedules. `uri` is a URL at which this
version can be fetched. Both are expected for publication, and a definition without them
gets a lint warning; they travel to every type node and export, and writing a type node from a
definition that lacks either is a validation error. `classification` is a list of
`{system, code, version?, uri?}`, copied to type nodes and exported with
`IfcRelAssociatesClassification`; ETIM product classes (EC) and modelling classes (MC) are different
systems (`ETIM`, `ETIM MC`). `disclaimer` is a localised text shown with the product; a localised
text is an object keyed by BCP 47 language tags. Input, enum member and op ids match
`[a-z][A-Za-z0-9]*`; any other id is a load error. Inputs, derived values, tables, enums, datum
names (1.1) and context names (1.1) share one namespace, the shared namespace; a duplicate is a load
error. Op ids live in their own namespace; a duplicate op id is a load error.

**Release.** `language` is `ifcx-param/1.0`, `ifcx-param/1.1`, `ifcx-param/1.2` or
`ifcx-param/1.3`, in definitions and data packages alike; a missing or other value is a load error.
A construct's release is the Release column of the table that lists it, or the release in
parentheses after its name, such as `datums` (1.1); anything else Part 1 lists is 1.0. Every member
list is closed in every release. A document that uses a construct of a later release than it
declares, or one that no list allows, is a load error, whichever loader reads it. A document that
declares a later release than its constructs need gets a lint warning. A loader that implements
release N MUST reject a document that declares a later release (a load error) and loads one that
declares N or an earlier one under N's rules. In the [IFCX carrier](#ifcx-carrier), a record member or a key on an instance
whose release is later than the record's `language` is a validation error; the rule reads values on
nodes, never the schema descriptors a file carries.

## Expression forms

**Source form.** In a field that accepts expressions, a string that begins with `=` is expression
text; any other value is a typed literal. A literal string that must begin with `=` is written as an
expression: `"= \"=x\""`.

**Canonical form.** An expression position holds an AST node, an object whose only members are
`op` and `args`, or an object of a shape a [Member kinds](#member-kinds) row allows there (a frame,
its `rotate`, a mirror plane), each member in turn as that row says. Expression text or a typed
literal there is a load error. Typed literals appear only in literal-only members, written as in
source form: a quantity stays `{q, u}` ([Stored values](#stored-values)).

| Typed literal | Meaning |
|---|---|
| `{"q": "900", "u": "mm"}` | quantity; `q` is an exact decimal string (`-?[0-9]+(\.[0-9]+)?`: no exponent, no `+`), `u` a unit ([Units](#units)) |
| `2`, `true`, `"text"` | integer, boolean, string (NFC, code-point semantics) |
| `{"enum": "DN", "member": "dn25"}` | enum member |
| `{"uri": "…"}` | material reference by dictionary URI; only in a material input's `default` |
| `{"definition": "<id>@<version>", "digest": "sha256-…", "values"?: {…}}` | slot value; only in a slot input's `default`; `values` maps nested input ids to typed literals |
| `[0, -1, 0]` | a list; in an expression position it lowers to one `list` node ([rule 9](#lowering)) |

Every AST node has one shape, `{"op": <name>, "args": [...]}`. Leaves are `lit` and `ref`. Operators
use their symbol as `op` (`+ - * / < <= > >= == != && || !`, `neg` for unary minus); functions use
their name ([Builtins](#builtins)); a list is `list`. A string in expression text uses JSON string
syntax and escapes ([Annex A](#a-canonical-expression)).

### Operators

Lowest precedence first. Binary operators other than `=>` are left-associative; `=>` is
right-associative ([Part 3](#part-3-v12-and-v13-design-direction)). Unary `-` and `!` bind tighter than
every binary operator (`!a == b` is `(!a) == b`); a field `.` and a call bind tightest.

| Precedence | Operators |
|---|---|
| 1 | `=>` (1.2, [Builtins](#builtins)) |
| 2 | `\|\|` |
| 3 | `&&` |
| 4 | `==`, `!=` |
| 5 | `<`, `>`, `<=`, `>=` |
| 6 | `+`, `-` |
| 7 | `*`, `/` |
| 8 | unary `-`, `!` |

### Typing

An integer mixed with a quantity promotes to a dimensionless quantity; `integer / integer` is a
dimensionless quantity; a quantity divided by a dimensionless value keeps its dimension; a quantity
divided by a quantity subtracts exponents (`length / length` is dimensionless, `volume / length` an
area); `floor`, `ceil` and `round` of a dimensionless quantity give an integer; `atan2` of two equal
dimensions gives an angle. Every result normalises `-0` to `+0`. Two types unify when equal; integer
with dimensionless gives dimensionless; integer with any other dimension is a load error. The
branches of `if` and of the `switch` builtin (1.1) unify this way. A builtin that takes a quantity accepts an integer as
dimensionless; `min`, `max` and `abs` of integers give an integer. Because `rad` is a base exponent,
`r * θ` has dimension `{m: 1, rad: 1}`, not a length; write `r * θ / 1 rad`. There is no `pi`; write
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

Lists are not comparable. Any other operand combination is a load error; every v1.0 type is known at
load ([rule 10](#lowering)). Integer results are range-checked ([Error model](#error-model)).

### Lowering

Lowering is a pure function from source to canonical form. Two implementations that follow these
rules and the [operator table](#operators) produce the same bytes and so the same digests.

Expression text is a sequence of tokens: a numeral `0|[1-9][0-9]*` with an optional `.` and one or
more fraction digits (no sign, exponent, bare `.5` or trailing `1.`), a name
`[A-Za-z_][A-Za-z0-9_]*`, a JSON string, the operators of the [operator table](#operators), and the
punctuation `(`, `)`, `[`, `]`, `,` and `.`. Whitespace (space, tab, LF, CR) between two tokens is
ignored, so `2mm` and `2 mm` are the same. A trailing comma in a call or list, and any other
character, is a load error. Lowering writes every string in NFC; a lone surrogate is a load error,
and so is an id or key that is not NFC.

1. A quantity literal lowers to `{"op": "lit", "args": [<SI double>, <dimension>]}`. The dimension
   is an object of base-unit exponents (`{"m": 1}`, `{"rad": 1}`, `{"kg": 1, "m": -1, "s": -2}`).
   The double is the exact decimal times the unit's exact factor, rounded once to the nearest
   binary64, ties to even. A dimension omits zero exponents; a canonical `lit` never holds `{q, u}`.
2. `deg` is the one exception: the decimal is rounded to binary64, then multiplied once by the fixed
   double `0.017453292519943295`.
3. A JSON number in an expression position lowers to `lit` with no dimension when its value is an
   integer within ±(2^53 − 1), otherwise to `lit` with dimension `{}`. In expression text the lexeme
   decides: `1` is an integer, `1.0` dimensionless; an integer lexeme outside ±(2^53 − 1) is a load
   error, as is a JSON number that does not round to a finite binary64. A boolean, string or enum
   member lowers to `lit` with its value and no dimension.
4. A unary minus whose next token is a numeral folds into that literal, with or without whitespace:
   `-0.5 m` and `- 0.5 m` are `{"op": "lit", "args": [-0.5, {"m": 1}]}`, and `- -2` is `neg` of
   `lit -2`. Anywhere else it is `neg`.
5. A declared enum's name followed by `.` and a field is an enum member, and this case is decided
   first, except where a lambda variable shadows the name ([Builtins](#builtins)): `DN.dn25` is `{"op": "lit", "args": [{"enum": "DN", "member": "dn25"}]}`; an unknown
   member or a bare enum name is a load error. Input, derived and table names, datum names (1.1),
   context names (1.1), `handedness`, and a `repeat` index name within that repeat's `key` and
   `body` lower to `ref` (`{"op": "ref", "args": ["depth"]}`); a name that is not declared or bound
   there is a load error. A repeat index is in scope in that repeat's `key` and `body` only. One
   equal to a name declared in the [shared namespace](#definition-documents), `handedness`
   included, is a load error. Two repeats that are not nested may use the same index name; whether
   a nested repeat may reuse an outer index is open ([Annex C](#annex-c-open-items) item 46). Any
   other name followed by `.` and a field is a field path, which lowers to one `ref` whose args are the name and then each
   field, `{"op": "ref", "args": ["host", "thickness"]}` (the field-path row of
   [Builtins](#builtins)). A field path is allowed only on a context name; on a datum, a table, a
   derived value, `handedness`, a `repeat` index or an input of any type other than `layerSet` and
   `profileSet` it is a load error, and on other names (a `layerSet` or `profileSet` input, a lambda
   variable) it is pending ([Annex C](#annex-c-open-items) item 37). A builtin name followed by `(`
   is a call and otherwise a name, so `floor` and `len` are valid ids; `true` and `false` are
   literals and not valid ids.
6. A unit name directly after a numeric literal is that literal's unit; anywhere else it is a name.
   Unit names are not reserved.
7. `pow(x, n)` takes an integer literal `n` from 0 to the exponent limit
   ([Resource limits](#resource-limits)) and evaluates as `1 * x * x ...`, left to right, `n`
   multiplications. v1.0 has no `pow` with a real exponent.
8. `format(x, pattern)` takes an integer or dimensionless `x` (divide a length by a unit first) and
   a string literal matching `0+(\.0+)?` (`"0"`, `"00"`, `"0.000"`). It rounds the exact decimal
   expansion of the double half to even at the last pattern digit, pads with leading zeros, keeps
   integer digits beyond the pattern, and prefixes `-` to a negative value unless it rounds to zero.
9. A JSON array in an expression position and the text `[a, b]` both lower to one `list` node,
   element by element: `[0, -1, 0]` is a `list` of three integer `lit`s. This is the only form of a
   vector, point or list.
10. A call to a name that is not a [builtin](#builtins) is a load error. A structural member holding
    expression text or an AST node is a load error ([Member kinds](#member-kinds)). Builtin arity,
    literal-only arguments and argument types are checked at load, in untaken branches too. For a
    builtin whose signature is pending, only its name, its release and the constraints in its
    [Builtins](#builtins) row are checked at load, and an expression containing the call is not
    typechecked further ([Annex C](#annex-c-open-items) items 6 and 37).

### Builtins

| Function | Release | Arguments | Result |
|---|---|---|---|
| operators, `lit`, `ref`, `list`, `neg` | 1.0 | as in [Lowering](#lowering) | |
| `if(c, a, b)` | 1.0 | `c` boolean; `a`, `b` unify | the unified type; only the taken branch is evaluated |
| `min`, `max` | 1.0 | two or more of equal dimension | that dimension |
| `abs(x)` | 1.0 | quantity or integer | same |
| `floor`, `ceil`, `round` | 1.0 | one quantity, taken as its SI double | same dimension; integer when dimensionless; `round` rounds half to even |
| `roundTo(x, step)` | 1.0 | equal dimensions, checked at load; a `step` that is not positive is an evaluation error, a literal one included | `round(x / step) * step` in binary64 |
| `approx(a, b, tol)` | 1.0 | equal dimensions | `abs(a - b) <= tol` |
| `sqrt(x)` | 1.0 | quantity with even exponents | halved exponents |
| `pow(x, n)` | 1.0 | quantity; `n` a non-negative integer literal ([rule 7](#lowering)) | exponents times `n` |
| `div(a, b)`, `mod(a, b)` | 1.0 | two integers | integer; `div` floors; `mod` is `a - b * div(a, b)`, with the sign of `b` |
| `sin`, `cos`, `tan` | 1.0 | one angle | dimensionless |
| `atan2(y, x)` | 1.0 | two of equal dimension | angle |
| `isSet(name)` | 1.0 | an input name | boolean ([Unset](#unset)) |
| `lookup(table, keys, column, mode)` | 1.0 | a table name, a `list`, two string literals; `mode` is `exact`, `nearest` or `range` ([Tables](#tables-and-data-packages)) | the column's type |
| `concat` | 1.0 | two or more strings | string |
| `format(x, pattern)` | 1.0 | an integer or dimensionless number and a pattern literal ([rule 8](#lowering)) | string |
| field path `a.b` ([rule 5](#lowering)) | 1.1 | a context name and one of its fields ([Context](#context)); on other names a load error or pending, as rule 5 says | the field's type |
| `isBound(name)` | 1.1 | a context name | boolean |
| `switch`, `len`, `at`, `sum`, `flatten` | 1.1 | signature pending ([Annex C](#annex-c-open-items) item 6) | |
| `get(value, "field")` | 1.2 | a value that is not a name, a field name | the field's type |
| `x => body` (`lambda`) | 1.2 | one name, an expression; in the body the name shadows every other name, an enum name, an input, a repeat index and `handedness` included | a function, allowed only as a direct argument of `map`; a lambda as a lambda's body is pending ([Annex C](#annex-c-open-items) item 37) |
| `range`, `map` | 1.2 | signature pending ([Annex C](#annex-c-open-items)) | a list |
| `length`, `pointAt`, `tangentAt`, `frameAt`, `offsetPath` | 1.2 | a path; signature pending ([Annex C](#annex-c-open-items)) | |

### Numbers

An implementation MUST compute arithmetic and `sqrt` bit-exact in IEEE 754 binary64, rounding to
nearest with ties to even, with no fused multiply-add and no extended precision, evaluating
operands in AST order ([ADR 0004](adr/0004-numeric-determinism.md)). Once M0 pins a reference math
library ([Annex C](#annex-c-open-items) item 13), `sin`, `cos`, `tan` and `atan2` MUST match it
bit-exact; until then their results, and any digest that depends on them, are not conformance
values. How errors arise and propagate is in the [Error model](#error-model).

## Member kinds

Each member of a document part is an expression position, structural (a JSON literal; expression text or an AST node there, at any
depth, is a load error) or literal-only (typed literals; an AST node there is a load error, and a
string beginning with `=` is a string). A member that holds ops or representation entries holds
each as its own row says, so the expressions inside a structural `ops`, `body`, `profile` or
`cases` follow the Op row. A group (`inputs`, `derived`, `checks`, `tables`, `enums`, `context`,
`datums`, each map in `interface`, a table's `rows`) maps ids to parts, each as its row says. Map
keys (input, derived, check, port, case, row and property ids) are names, never expressions. In
canonical form an object is allowed in an expression position only where a row below gives its members (a frame, its
`rotate`, a mirror plane); any other object there is a load error. Member lists are closed
([Release](#definition-documents)). Every part a row below gives members for, other than a
`use` op's `values`, `properties` and its values, a frame and a mirror plane, may also carry `label`
and `description`, both literal-only; the rows do not repeat them. A definition's members,
`interface`'s included, are those of the layer table in [Definition documents](#definition-documents).

| Part | Release | Expressions | Structural | Literal-only |
|---|---|---|---|---|
| Input | 1.0 | `ui.enabled`, `ui.visible` | `type`, `optional`, `scope`, `schedulable`, `uri`, `portCode`, `displayUnit` | `default`, `range`, `step`, `allowed`, `steps`, other `ui` members |
| Derived value | 1.0 | `expr` | `type` | |
| Check | 1.0 | `expr` | `severity` | `message` |
| Table, package | 1.0 | | `catalog`, `package`, `digest`, `mustMatchRow`, `keys`, `columns` | row cells, in `rows`, a map of row id to cells |
| Representation entry | 1.0 | `when` | `identifier` ([Representations](#representations)), `targetView`, `ops` (a list of ops) | |
| Op ([Ops](#ops)) | 1.0 | every other member, including `when`, `at`, `material` | `id`, `op`, `of`, `ref`, `slot`, `shared`, `emit`, `index`, `keyKind`, `part`, `kind`, `class`, `style`, `closed`; op-valued `body` (one op or a list), `profile` (one op), `cases`, `ops`, each op as this row | `max` |
| `use` op `values` (an id map) | 1.0 | each value | the keys | |
| `element` op `representations` | 1.1 | a list of representation entries, each as its row | | |
| Frame (op `at`, port `frame`, datum `frame` (1.3)), or an expression | 1.0 | `origin`, `axis`, `refDirection`, each a `list`; `rotate` (1.3), an object of expressions `axis`, `angle` | | |
| `mirror` op `plane`: an object with exactly one of `x`, `y`, `z`, or an expression | 1.1 | that member | | |
| Port | 1.0 | `frame`, `size`, `nominalSize`, `code`, `connectionTypes`, `voltage`, `phases`, `crossSection`, `when` | `domain`, `flow`, `system` | |
| Envelope ([Envelopes](#envelopes)) | 1.0 | `x`, `y`, `z`, `depth`, `when`, `at` | `kind`, `op`, `id`, `profile` (one `circle` op, as the Op row) | |
| Anchor | 1.0 | `point` | | |
| `properties`, `ifc.type`, `ifc.occurrence`, `element` op `ifc` (1.1) | 1.0 | each value, or a property's `expr` | the keys, a property's `displayUnit` | |
| Document | 1.0 | | identity members other than the literal-only ones; a package's `for` | `flex`, `migrations`, `disclaimer`, `manufacturer`, `classification`, a package's `accessories` |
| Enum member | 1.0 | | | `id`, `code` |
| Flex case ([Flex cases](#flex-cases)) | 1.0 | | | `values`, `expect`, `context`, which binds `handedness`, or a declared context (1.1) |
| Context declaration ([Context](#context)) | 1.1 | | every member: `from` (`parent`), `kind` (`viewCut`; `level` (1.2), `joins` (1.2)), `class`, `required`, `provides` (the members inside it, `type`, `from`, `output` and `attribute`, have this row's release), `max` (1.2) | |
| Datum ([Datums](#datums)) | 1.1 | `at`, `by`; `frame` (1.3) | `plane`, `offset`, `midpoint`, `mirror`, `about`; `in` (1.3) | |
| Interface output | 1.1 | `expr` | `type` | |
| Void, an op in `interface.voids` | 1.1 | as its op | | |
| 2D op (`line`, `arc`, `polyline`) | 1.1 | as the Op row | as the Op row | |

## Values, types and units

| Value type | Dimension | IFCX `dataType`, `quantityKind` | Release |
|---|---|---|---|
| `length`, `angle` | `{"m": 1}`, `{"rad": 1}` | `Real`, `Length`; `Real`, `Plane angle` | 1.0 |
| `area`, `volume`, `mass` | `{"m": 2}`, `{"m": 3}`, `{"kg": 1}` | `Real` with `Area`, `Volume`, `Mass` | 1.0 |
| `power`, `temperatureDifference` | `{"kg": 1, "m": 2, "s": -3}`, `{"K": 1}` | `Real` with `Power`, `Thermodynamic temperature` | 1.0 |
| `integer`, `boolean`, `string` | none | `Integer`, `Boolean`, `String` | 1.0 |
| `{"enum": "<name>"}` | none | `String` holding the member id | 1.0 |
| `material` | none | `Object` `{ref: String}` holding a material node path ([Inputs](#inputs)) | 1.0 |
| `{"slot": {class, requires}}` | none | `Object` `{definition, digest, values?}` ([`use` and slots](#use-and-slots)) | 1.0 |
| `path`, `layerSet`, `profileSet` | none | pending ([Annex C](#annex-c-open-items)) | 1.2 |

Inputs take these types; derived values and table columns take all but `material`, slots, `path`,
`layerSet` and `profileSet`. `point`, `vector`, `frame`, `list` and `record` are types of
expressions only: no input, derived value or column declares one.

### Stored values

Every quantity literal converts to its SI double by [lowering rules 1 and 2](#lowering), wherever
it appears: in expressions, defaults, `range` bounds, steps, row cells and flex `values`. Values on
nodes are stored in SI, angles in radians. A *value key* is the attribute
`ifcxparam::value::<definitionKey>::<inputId>` that holds one input's value on a node; a slot
value sits under `ifcxparam::slot::<definitionKey>::<inputId>` ([key table](#ifcx-carrier)).
The `definitionKey` is derived from the definition id: reversed DNS labels joined by `.`, then
`::`, then the path segments joined by `.`; `example.org/sanitary/wall-basin` gives
`org.example::sanitary.wall-basin`. A stored value is a number for a quantity; an integer, boolean
or string as typed; an enum member's id; a point or vector as an Array of 3 Real; a frame as
`{origin, axis, refDirection}`; a material as `{ref: "<material node path>"}`; and a slot value as
`{definition: "<id>@<version>", digest, values?}`.

### Units

| Unit | Factor to SI | Dimension |
|---|---|---|
| `m`, `mm`, `cm`, `in`, `ft` | 1, 1/1000, 1/100, 254/10000, 3048/10000 | `{"m": 1}` |
| `m2`, `mm2`, `m3`, `l` | 1, 1/1000000, 1, 1/1000 | `{"m": 2}`, `{"m": 2}`, `{"m": 3}`, `{"m": 3}` |
| `kg`, `s`, `K` | 1 | `{"kg": 1}`, `{"s": 1}`, `{"K": 1}` |
| `Pa`, `bar` | 1, 100000 | `{"kg": 1, "m": -1, "s": -2}` |
| `W`, `kW` | 1, 1000 | `{"kg": 1, "m": 2, "s": -3}` |
| `V` | 1 | `{"kg": 1, "m": 2, "s": -3, "A": -1}` |
| `l/s` | 1/1000 | `{"m": 3, "s": -1}`; in expression text write `5 l / 1 s` for 5 l/s |
| `rad`, `deg` | 1, [lowering rule 2](#lowering) | `{"rad": 1}` |

Temperatures are differences only; there is no offset unit.

### Unset

A value is unset when its key is absent or its row cell
([Tables](#tables-and-data-packages)) is `null`. Reading an unset input yields its
declared default. Without a default the read is an evaluation error, except as the argument of
`isSet(name)`, which is false exactly when the input is unset and has no default.

### Enums

`enums` maps a name to its members, each a string id or `{id, code?, label?}`. Lowering writes every
member as an object, so `"dn15"` and `{"id": "dn15"}` give one canonical document. `code` is the
external value the member stands for, such as a catalog code (`"22"`), written where an export needs
a code. A new version may add members; removing or renaming one needs a migration and a new input
id.

## Definition members

### Inputs

An input has `type`, and optionally `default`, `range`, `step`, `allowed`, `steps`, `optional`, `scope` (`type` or
`instance`, default `type`), `schedulable`, `uri`, `portCode`, `displayUnit`, `label` (localised),
`description` and `ui`. Values are stored in SI ([Stored values](#stored-values)); `displayUnit`
only sets how an editor shows them. A
`step` is positive; zero or a negative step is a load error. A `default`, `range` bound or `step`
that is not a literal of the input's type is a load error. Only quantity and integer inputs take
`range`, a list of two bounds, and `step`; either on another input, or a `range` of another shape,
is a load error, and so is an angle input that writes some of its `range` bounds and `step` in `deg`
and others not. Range bounds are inclusive. A `range` whose first bound is greater than its second,
or a `default` outside its range or off its step (the step test below), is a load error. An input without a default that is not `"optional": true` is a load error. A
schedulable input without `uri` is a load error; its identity on schedules is `(uri, portCode?)`:
`portCode` tells apart two inputs with the same `uri`, such as the drain diameter of port 1 and
port 2. Input types are the rows of the [value-type table](#values-types-and-units); any other type
is a load error.

**Step test.** Range bounds are compared in SI. A stored SI value v is on its step when the exact
value base + k × step, rounded once to binary64, equals v. Base is the range's lower bound, or 0
without a range; k is the integer nearest to (v − base) / step, that quotient computed in binary64
from the SI doubles of v, base and step, with a half rounded towards +∞. Base and step enter the
exact sum in SI, each as its exact decimal times its unit's exact factor, so they may use
different units. In `deg`, the exact sum is taken in degrees and converted by
[lowering rule 2](#lowering). Integer inputs compare integers. [Step 4](#steps) applies this test
to stored values. With step 0.2 m and no range, 1.4 m is on its step: k is 7, and 7 × 0.2 taken
exactly is 1.4, which rounds to v, while 7 × 0.2 in binary64 is 1.4000000000000001.
[Testing a step exactly](#testing-a-step-exactly) shows how a check can compare a step in integers.

**Allowed values and segmented steps.** A `length` input may instead declare
`allowed`, a non-empty list of literals of its type, or `steps`, a non-empty list of segments
`{range, step}`, each member as for the input. An input declares at most one constraint form:
`range` and `step` (either or both), `allowed`, or `steps`. Any other combination is a load error,
and so is `allowed` or `steps` on an input of any other type, a duplicate in `allowed`, or
a segment whose lower bound is below the previous segment's upper bound. A value is allowed when
it equals a member of `allowed` in SI, or when it lies in a segment's range and is on that
segment's step by the step test, with the segment's lower bound as base. Two segments may share a
bound. With the segments below, 550 mm and 700 mm are allowed and 650 mm is not. A `default` that
is not allowed is a load error, and [step 4](#steps) tests stored values. Every range and step
test in this document also rejects a value that `allowed` or `steps` does not allow, with step 4's
codes.

```json
"steps": [ { "range": [{"q": "300", "u": "mm"}, {"q": "600", "u": "mm"}], "step": {"q": "50", "u": "mm"} },
           { "range": [{"q": "600", "u": "mm"}, {"q": "1200", "u": "mm"}], "step": {"q": "100", "u": "mm"} } ]
```

**Materials.** A material `default` is a `{uri}` literal naming the material by dictionary URI. A
writer MUST resolve it to a material node and write the value key `{ref: "<material node path>"}`
on the node that holds the input's other values: the type node for a type-scoped input, the
instance for an instance-scoped one, and a generated child for its own inputs. A material input
therefore always has a value key. A material node carries `bsi::ifc::material` `{code, uri}`, where
`uri` is the dictionary URI and `code` its last path segment (`CERAMIC`). Its path is the writer's
choice, any path unique in the file. `inputsHash` and `sourceHash` hold that path, so they compare
within a file and its layers, not across writers. No value key and no `sourceHash` value holds the
URI; the URI stays in the definition and so in its digests.

### Tables and data packages

A table has typed `columns`, `rows` keyed by a row id, and optionally `keys`, the ordered list of
lookup key column ids. A column's `role` is one of:

| Role | Meaning | Affects evaluation |
|---|---|---|
| `input` | type from the input; writing a row sets that input's value key | through the value only |
| `lookup` | with `type` (a value type); read by `lookup` | yes |
| `property` | with `type`, target `property` key, `uri` and optionally `displayUnit`; writing a row sets that property on the type node | no |
| `article` | the article number; copied to `articleNumber` in `ifcxparam::catalog` | no |
| `gtin`, `gln` | GS1 trade item and location numbers, copied to `catalog` | no |
| `status` | `active` or `discontinued`, copied to `catalog` | no |
| `successor` | the row that replaces a discontinued row: its id, or `<package id>#<row id>` in another package | no |
| `validFrom`, `validTo` | ISO 8601 dates of availability | no |
| `text` | a localised description, copied to `catalog.text` | no |

A `status` cell other than `active` or `discontinued`, a `validFrom` or `validTo` cell that is not
an ISO 8601 date, and a `successor` row id that names no row of its own table, are load errors. A
cell may be `null`. A null `input` cell writes no value key, so the input is unset
([Unset](#unset)).

`lookup(table, keys, column, mode)` takes one key value per entry of `keys`, in that order, and may
read only columns whose role is `lookup`, key columns included; reading any other column is a load
error, and so is `lookup` on a catalog table (one declared with `catalog`, below). Inputs reach
evaluation through value resolution ([step 4](#steps)), never through `lookup`. In v1.0 evaluation
reads no `property` column, so a catalog property cannot change geometry or a derived value. The result type is
known at load. Key tuples are unique within a table; a duplicate is a load error. `exact` compares
with `==`, an evaluation error if no row matches. A `nearest` or `range` lookup on a table whose `keys` is not one numeric column is a load
error. `nearest` returns the row with the least `abs(key - k)`, the smaller key on a tie; `range`
returns the row with the greatest key `<= k`, an evaluation error if none. A row whose key cell is
`null` is skipped by every mode and takes no part in the check for duplicate key tuples. What `lookup`
returns for a `null` cell in the column it reads is open ([Annex C](#annex-c-open-items) item 60).

**Data packages.** A data package is a canonical document with `form: "canonical"`,
`kind: "package"`, `id`, `version`,
`for` (the definition id), `language`, `licence`, `outputGrant`, `columns`, `rows`, for a lookup
package `keys`, and optionally `migrations`, `label`, `description` and, for a catalog package,
`accessories`. A data package in source
form, or without `for`, is a load error. A column type `{"enum": "<name>"}` in a package names an enum of the `for` definition. Who pins it depends on
what reads it:

* **Lookup package.** The definition declares `{"package": "<id>@<version>", "digest"}`. Only
  packages whose `lookup` columns evaluation reads are pinned here.
* **Catalog package.** The definition declares `{"catalog": "<package id>", "mustMatchRow"?}`. The
  type node pins the exact version in `ifcxparam::catalog` (`package`, `digest`). Evaluation
  never reads a catalog package. With `mustMatchRow`, a type node whose input values differ from the
  named row of the pinned package is a validation error. Occurrences are not compared, since they
  may override instance-scoped inputs. Without `mustMatchRow` the type node's values stand.

A change to an `input` cell under `mustMatchRow` needs new type values, and so new hashes.

**Accessories.** An optional accessory, such as a basin's waste set, carries its own article
number and GTIN. A catalog package may declare `accessories`, a map from an accessory id to
`{input, article, gtin?, text?}`: `input` names a boolean, type-scoped input of the `for`
definition that selects the accessory, `article` is its article number, `gtin` its GS1 trade item
number and `text` a localised description. An `input` that names no such input is a load error.
A writer that expands a type node whose value for that input, its default included, is true writes the accessory into
`ifcxparam::catalog` `accessories`, a map from accessory id to `{articleNumber, gtin?, text?}`.
Evaluation never reads `accessories`; the accessory's geometry, if it has any, comes from ops whose
`when` reads the same input.

**Splitting.** A catalog larger than the table limits ([Resource limits](#resource-limits)) is
published as several packages with the same `for`, split along a column the publisher chooses, such
as a product series. A type node pins the one package that holds its row. How the definition's
`catalog` member, which names one package id, names the packages of a split catalog is open
([Annex C](#annex-c-open-items) item 9).

### Derived values and checks

A derived value is `{type, expr}`; one whose expression's type does not unify with `type`
([Typing](#typing)) is a load error. A check is `{expr, severity, message}` with severity `error`
or `warning`; any other severity is a load error. A check, `when`, `ui.enabled` or `ui.visible`
expression that is not boolean is a load error.

### Frame convention

`"frameConvention": "etim-mc"` declares the ETIM MC frame: X to the right, Y away from the viewer, Z
up; a surface-mounted object has its origin at the mounting surface, and an object with several
connectors at the intersection of their centrelines. Evaluated defaults that do not match it get a
lint warning.

## Geometry

### Representations

`representations` is a list of `{identifier, targetView?, when?, ops}`; entries with the same
identifier and view merge in list order. An `identifier` is one of these; any other is in no
release:

| Identifier | Release |
|---|---|
| `Body`, `Clearance` | 1.0 |
| `FootPrint`, `Annotation` | 1.1 |
| `Axis` | 1.2 |

A profile lies in the local xy plane of the `at` of the `extrude` or `revolve` that holds it,
lower-left corner (rectangles) or centre (circles) at the profile `origin`, default 0. In an op's
`at`, local x is `refDirection`, local z is `axis`, local y is `axis × refDirection`. An `at` with
only `origin` keeps the axes of its parent frame: the frame of the enclosing `group`, or else the
object frame. An op in a `group` is placed in the group's frame. Other compositions of frames are open
([Annex C](#annex-c-open-items) item 54). A frame's
`origin` is a `list` of three lengths (two in the `at` of a 2D op or of a group of them,
[View cut and authored 2D](#view-cut-and-authored-2d)), its `axis` and `refDirection` each a
`list` of three dimensionless numbers (integers or dimensionless quantities), and a profile
`origin` a `list` of two lengths; any other dimension is a load error. A frame's `axis` and
`refDirection` are normalised to unit length before use. The geometry errors are listed after the
[Ops](#ops) table.

### Ops

Every op takes `id` (required on `element` (1.1) and `use`; unique in the definition), `when` (false gives
an empty result and its arguments are not evaluated), `emit` (default `true`), `at` (a rigid
frame, [Representations](#representations)), `label` and `description`. Solids (`block`, `extrude`,
`revolve`, `difference`, `union`, `sweep`, `sweepLayers`) also take the op member `material`
([ADR 0015](adr/0015-materials-and-layer-sets.md)), `part` ([Baked children](#ifcx-carrier)) and
`clips` (1.2); `mesh` takes `material` and `part` but not `clips`. A length interval is a `list` of two lengths; sizes are lengths. The rows for 1.1
and 1.2 name their members only; what they mean is pending ([Annex C](#annex-c-open-items) items 4,
37 and 39).

| Op | Release | Members |
|---|---|---|
| `rectangle`, `rectangleHollow` | 1.0 | `x`, `y` (sizes), `wall` (hollow only), `origin`? |
| `circle`, `circleHollow` | 1.0 | `radius`, `wall` (hollow only), `origin`? |
| `polygon` | 1.0 | `points`, a `list` of 2D points |
| `block` | 1.0 | `x`, `y`, `z`, each an interval |
| `extrude` | 1.0 | `profile` (one profile op), `depth` along local z |
| `revolve` | 1.0 | `profile`, `angle`, about local y; a positive `angle` follows the right-hand rule about local y; the profile lies at x ≥ 0 and may touch the axis, 360 deg closes the solid, and profile winding is ignored |
| `difference`, `union` | 1.0 | `of`, op ids; `difference` subtracts the rest from the first |
| `mesh` | 1.0 | `digest`, a string ([Supplied meshes](#supplied-meshes)) |
| `group` | 1.0 | `ops` |
| `switch` | 1.0 | `on`, `cases` (a member id to one op or a list) |
| `repeat` | 1.0 | `count`, `max` (literal), `index` (an integer name, 0 to `count` − 1, bound in `key` and `body` only, [rule 5](#lowering)), `key`, `keyKind`, `body`; a shared `use` in `body`, at any depth, is 1.1, and an `element` there, at any depth, 1.3 |
| `use` | 1.0 | `ref` or `slot`, `values`, `shared` ([`use` and slots](#use-and-slots)), `context` (1.1) |
| `place`, `mirror` | 1.1 | `of`, a list of op ids; `mirror` also `plane` |
| `element` | 1.1 | `class`, `material`, `ifc`, `representations`, `properties` |
| `line` | 1.1 | `from`, `to`, `class`, `style` |
| `arc` | 1.1 | `center`, `radius`, `start`, `end`, `class`, `style` |
| `polyline` | 1.1 | `points`, `closed`, `class`, `style` |
| `sweep` | 1.2 | `profile`, `path` |
| `sweepLayers` | 1.2 | `layers`, `path`, `height`, `offset` |
| `polyline3` | 1.2 | `path`, `style` |

A canonical document keeps the `block` op; evaluation turns it into an `extrude` procedural record.

Each of these is an evaluation error: an interval whose first bound is not below its second; a
size, `radius` or `depth` that is not positive; a hollow profile's `wall` that is not below its
`radius` or half its smaller side; an `axis` or `refDirection` of zero length, or the two not
orthogonal (dot product not 0); a revolve `angle` outside (0, 360 deg]; and a revolve profile
reaching x < 0. `emit: false` ops are drawn only where a `place` or `mirror` (1.1) names them. A
`switch` op's case key that is not a member of the enum its `on` reads is a load error; a member
with no case yields nothing. A `switch` case and `body` hold one op or a list of ops.

### Supplied meshes

A `mesh` op places a supplied mesh: triangles the publisher supplies, such as a moulded basin
that no op could generate. Its `digest` is an expression of type string whose value is the mesh
digest, `sha256-` and 64 lowercase hex digits; any other value is an evaluation error. A literal
names one mesh for the definition; an expression that reads a string input lets a catalog row
choose the mesh through an `input` column.

* **Not deformed.** No input reshapes a supplied mesh. The op has no size member and its `at` is
  rigid, so inputs can only choose the mesh, place it and switch it with `when`.
* **Union only.** A `difference` operand, in any position of `of`, that is a `mesh` op or contains
  one is a load error ([step 3](#steps)). Containment looks at the ops an operand holds or names in
  `of`, at any depth, in every representation of the definition being loaded, and counts every
  `switch` case, every `repeat` body and every op regardless of `when`; it does not follow a `use`.
  A supplied mesh that still reaches a `difference` operand through a `use` step 6 expands is an
  evaluation error of the instance ([step 7](#steps)). Whether some of those cases should be load
  errors, and a v1.1 host cut of a body that holds a supplied mesh, are open
  ([Annex C](#annex-c-open-items) item 51). In a `union` a supplied mesh skips the kernel's
  boolean: its triangles are appended to the result of the other operands.
* **Bytes.** A supplied mesh is the object `{"points": [[x, y, z], …], "faceVertexIndices": […]}`,
  points in metres in the op's local frame and three indices per triangle. Its mesh digest is
  SHA-256 over its RFC 8785 bytes. It travels in the file bundle as an embedded mesh node
  ([Embedded documents](#ifcx-carrier)) or in the content-addressed cache, and is resolved by digest
  as [step 2](#steps) resolves documents. Bytes that are not canonical, do not match the digest,
  or hold a point that is not finite or an index that is not an integer within the points count as
  unresolved. An instance that places an unresolved mesh is [not evaluable](#instance-status), and
  its stored body stays shown.
* **Stamp.** The digest string reaches `sourceHash` like any other value: through the evaluation
  digest when it is a literal, through `values` when an input carries it, and through `packages`
  when a lookup reads it. The record's `dependencies` lists it under `meshes` ([Hashes](#hashes)).
* **Bake.** Each point is transformed by the op's frame and rounded as [Meshes](#meshes) says;
  triangles keep their order and their index order. The intake limits for a baked mesh apply to an
  embedded mesh node, and the bake limits to the placed mesh ([Resource limits](#resource-limits)).

### `repeat`

A repeat whose body contains `use` or `element` and has no `key` is a load error; a
keyless repeat is for plain geometry only. A `count` outside `0..max` is an evaluation error. Two equal `repeat` keys within one repeat are an evaluation error,
so every expanded use site and generated child has its own address. A validator MUST identify
generated children from the definition's `use` and `element` op ids, not from the form of the name.
A key built from the index alone gets a lint warning unless the repeat says `"keyKind": "ordinal"`.
When an evaluation no longer produces a key, the writer MUST delete that child in its own layer and
report the deletion as a diagnostic. The types of `count`, `max` and `key` are open
([Annex C](#annex-c-open-items) item 58).

### `use` and slots

`use` inserts another definition. It has a required `id` and exactly one of `ref`
(`{definition: "<id>@<version>", digest}`) and `slot` (the name of a slot input); both or neither is a
load error. `values` binds the
nested inputs with expressions in the parent scope; the op's `at` places it. `shared: true` makes the result
a child element with its own class, pin, values and baked `Body`; otherwise its geometry merges into
the parent's representations. A slot input's `type` is
`{"slot": {"class": "<IFC class>", "requires": {"inputs"?: {<input id>: <value type>}, "ports"?: [<port id>, …]}}}`:
the class and the inputs and ports a candidate must have. A slot value whose definition has another
class, or lacks one of those inputs with that type or one of those ports, is a validation error of
the node that holds it. Its
value is `{definition, digest, values?}`. A slot input is type-scoped unless it says
`"scope": "instance"`.

**Nested value precedence**, highest first: the `use` op's `values`; the slot value's `values`; the
nested definition's defaults. A slot value that sets an input the `use` binds is a validation error
of the node that holds it.

**Generated children carry output, not overrides.** A shared child has no type node. The writer MUST
store the resolved value of every input of its definition on the child, so a reader sees them
without evaluating. A writer MUST NOT edit them directly; it edits the parent or its slot value.

**Mirroring** a `use` with a `mirror` op (1.1) passes `handedness: mirrored`; the child is placed at the reflected frame with
local x negated, so its placement stays rigid, and its mesh is baked mirrored with each triangle's
winding reversed ([Meshes](#meshes),
[ADR 0010](adr/0010-composition-iteration-and-generated-identity.md)). `handedness` is a reserved
context, a string `normal` or `mirrored`, in the [shared namespace](#definition-documents); any
other name `handedness` there is a load error. It reads as a bare name in any definition and is
`normal` unless a mirroring `use` produced the element.

## Interface and output

`interface.anchors` maps an id to `{point}`. Anchors are not stored; they name points for
authoring tools.

### Ports

`interface.ports` maps a port id to
`{frame, domain, flow, system?, code?, connectionTypes?, nominalSize?, size?, voltage?, phases?, crossSection?, when?}`. A port whose
`when` is false is absent. By convention the frame's `axis` points out of the object. `domain` maps
to `IfcDistributionPort.PredefinedType` (`PIPE`, `DUCT`, `CABLE`, ...), `flow` to `FlowDirection`,
`system` to `SystemType`. `code` is the manufacturer's port code (ETIM PortCode). `connectionTypes`
lists connection type URIs (ETIM CT classes in bSDD). `nominalSize` is the trade size as a string
(`"1 1/4 inch"`, `"DN 50"`, or the elbow's `"= sizeLabel"`); `size` is the evaluated diameter. The
derived record repeats the evaluated ports in the object frame (SI values), so a reader can connect
objects without an evaluator.

**Optionality.** A port without `frame`, `domain` or `flow`, or without `size` when `domain` is not
`CABLE`, is a load error. The other fields are optional; an optional field the definition omits is
absent from the evaluated port.

**Cable fields.** A port whose `domain` is `CABLE` may carry `voltage`, the nominal voltage, a
quantity in `V`; `phases`, the number of phases, an integer; and `crossSection`, the conductor
cross-section, an area usually written in `mm2`. Each is optional. On a port of another domain
each is a load error, and so is a `voltage` or `crossSection` of another dimension or a `phases`
that is not an integer. A `phases` below 1 is an evaluation error. The derived record stores them
in SI (V, m²). These fields are meant to line up with ETIM's voltage, phase and cross-section
features; that alignment has not been checked ([Annex C](#annex-c-open-items) item 70).

### Envelopes

An envelope is a box of space an object needs. `interface.envelopes` maps an id to one solid op
with a structural `kind`: `installation`, `operation`, `maintenance`, `functional` or `cutOut`.
An envelope of the first four kinds is a `block`. A `cutOut` is the round opening a recessed
product needs in the surface it is mounted in, such as a downlight in a ceiling: an `extrude`
whose `profile` is a `circle`, extruded along local z. Any other op, profile or kind is a load
error. Besides `kind` and the op's own members (a block's `x`, `y` and `z`; an extrude's `profile`
and `depth`), an envelope takes the common op members `id`, `when`, `at`, `label` and
`description`, and no other. Each is baked as `Clearance.<id>` ([Bake profile](#ifcx-carrier)).
v1.0 cuts no host: a `cutOut` is stored and exported like the other envelopes, and the host is
unchanged. From v1.1 a void cuts the host ([Hosts and cutting](#hosts-and-cutting)). Proposed
mapping to the ISO 16757-2 space types: `installation` to installation, `functional` to minimum
operation, `operation` and `maintenance` to access; placement and transportation has no kind;
overall is the union of the others; `cutOut` is not mapped.

### Properties and IFC attributes

`properties` maps a property key to an expression, or to `{expr, displayUnit}`, where `displayUnit`
is metadata like an input's ([Hashes](#hashes)). A writer MUST put the property value on the type
node when every input it reads, directly or through derived values, is type-scoped and it reads no
context, `handedness` included; otherwise on each instance. `TypeName` is set as
[Expanding a type node](#expanding-a-type-node) says.

`ifc.type` sets attributes of the exported IFC type entity and `ifc.occurrence` those of the
occurrence, each value an expression. Only attributes on a closed per-class allowlist ([Annex
C](#annex-c-open-items) item 7) are settable: identity, placement, representation and relationship
attributes never are. Any other attribute is a load error. Until M0 publishes the allowlist this
rule is not testable. An enumeration value that is not a member
of the schema enumeration is a load error when it is a literal and an evaluation error when it is
computed. An exporter skips an allowlisted attribute the target schema lacks, with a diagnostic.

A writer MUST store the evaluated attributes in `ifcxparam::ifc` with the value `{"type":
{<attribute>: <value>}}` on a type node (`ifc.type`, evaluated with the type node's values) and
`{"occurrence": {<attribute>: <value>}}` on an instance (`ifc.occurrence`, or for a child an
`element` op (1.1) produces, that op's `ifc`), leaving out `label` and `description`. The key is present
exactly when the definition declares that member ([Layering](#ifcx-carrier)); a missing, extra or different key is a validation error; on any
other node the key is a validation error. An `ifc.type` expression that reads an instance-scoped
input or a context, directly or through derived values, is a load error. An exporter MUST read IFC
attributes only from this key.

## Generated identity

Every `element` (1.1) and `use` op has a required `id`. A generated child's path is UUIDv5(identity
namespace, `<parent path>` then, for each enclosing non-shared `use` and the op itself,
`"/" <op id>` plus `"/" <key>` for each enclosing `repeat`, outermost first), over UTF-8, so a
shared `use` nested in two non-shared uses gets two GlobalIds. The identity namespace is
`6694cf7f-4e93-5e1a-b699-8a6a365d411b`, which is UUIDv5(URL namespace, `urn:ifcx-param:identity:1`).
A use site is `<op id>` plus `:<key>` per enclosing repeat; nested use sites join with `/`. The
child's name in its parent's `children` is its use site with `/` replaced by `~`, since a child name
never contains `/`. A key outside `[A-Za-z0-9_.-]{1,64}` is an evaluation error. `group`, `place`
(1.1), `mirror` (1.1) and `switch` ops add nothing to identity; placing one `use` twice (1.1) is an
evaluation error (a duplicate key). The IFC GlobalId is the path's 128 bits in IFC base-64: `handle:sash1` in
[casement-in-wall.ifcx](examples/casement-in-wall.ifcx) has path
`c79d1f0d-8531-5a03-ac5b-b70f4e291478` and GlobalId `37dHyDXJ5Q0wnRjmzEAHHu`.

## IFCX carrier

Files use the header of the TypeSpec model (`ifcxVersion`, `dataVersion`) and UUID paths.

Keys use the neutral prefix `ifcxparam::`; who controls its namespace is to be decided with
buildingSMART ([ADR 0001](adr/0001-ifcx-extension-namespace.md)). Value keys, the `definitionKey` and the forms of stored values are defined
in [Stored values](#stored-values).

| Key | Schema | Release | Meaning |
|---|---|---|---|
| `ifcxparam::value::<definitionKey>::<inputId>` | generated | 1.0 | one input value |
| `ifcxparam::slot::<definitionKey>::<inputId>` | generated | 1.0 | one slot value |
| `ifcxparam::bind::<definitionKey>::<contextName>` | generated | 1.1 | a non-parent context binding `{node: {ref: "<path>"}, anchor?}` ([Context](#context)) |
| `ifcxparam::ref` | core | 1.0 | the pin: `{definition: "<id>@<version>", digest}` |
| `ifcxparam::row` | core | 1.0 | the row a writer expanded |
| `ifcxparam::catalog` | core | 1.0 | on a type node: `{manufacturer, uri, disclaimer?, articleNumber?, gtin?, gln?, status?, successor?, validFrom?, validTo?, text?, accessories?, package?, digest?}` |
| `ifcxparam::classification` | core | 1.0 | on a type node: the definition's `classification` list |
| `ifcxparam::ifc` | core | 1.0 | evaluated IFC attributes: `{type}` on a type node, `{occurrence}` on an instance ([IFC attributes](#properties-and-ifc-attributes)) |
| `ifcxparam::derived` | core | 1.0 | the derived record |
| `ifcxparam::baked` | core | 1.0 | marks a baked node: `{outputDigest}` |
| `ifcxparam::bakeProfile` | core | 1.0 | on the project node: `{representations, cutHeight? (1.1)}` |
| `ifcxparam::definition` | core | 1.0 | an embedded canonical document as one string |
| `ifcxparam::mesh` | core | 1.0 | an embedded supplied mesh as one string ([Supplied meshes](#supplied-meshes)) |
| `ifcxparam::stale` | core | 1.0 | `{status: stale \| failed, reason}`, the marker ([Instance status](#instance-status)) |

**Types and occurrences.** An occurrence inherits its type
through the edge named after its class: drop `Ifc`, lower-case the first letter, append `Type`
(`IfcSanitaryTerminal` gives `sanitaryTerminalType`). Baked part nodes, not occurrences, inherit
their material node ([Baked children](#ifcx-carrier)). The derived record and the baked children sit on each occurrence; equal bakes share one baked node
by content path. A type node is a node an occurrence inherits through a `*Type` edge, or a node with
no `*Type` edge of its own that has a `*Type` class, `ifcxparam::row` or
`ifcxparam::catalog`. A type node that carries a derived record or baked children is a
validation error. The composed node
reads the type node's attributes first and the occurrence's over them. How a writer fills a type
node is in [Expanding a type node](#expanding-a-type-node).

**Catalog fields.** A writer MUST write `ifcxparam::catalog` with `manufacturer` and `uri` from
the definition on every type node written from a definition. `disclaimer`,
`ifcxparam::classification` and each role field are present exactly when the definition or the
row supplies a value, and a `null` cell supplies none; `accessories` is present exactly when the
type node selects at least one ([Accessories](#tables-and-data-packages)). A missing, extra or
different field is a validation error. `property` cells are written to their target property on the type node. An
exporter MUST keep every field through the [export mapping](export-ifc4.md#catalog-fields).

**Ports in export.** An exporter MUST write ports on the IFC type only when every occurrence of that
type has the same evaluated ports; the [export mapping](export-ifc4.md#ports) states what each
occurrence carries.

**Layering.** A writer MUST state the layer order explicitly. Every rule on whether a key is present
on a node reads the node's own attributes, before composition. A later opinion replaces an attribute
value whole, never merging its members. A child name containing `/`, which addresses a path, is a
validation error. A writer MUST NOT let two `inherits` edges of one node supply the same attribute.
An opinion addressed through a child path (`<occurrence>/Body`) changes that use of a baked node
only, so `outputDigest` is checked on the composed node at each use. An ifcx-param reader MUST NOT
show the children of a removed node. A writer MUST NOT write `null` into a typed attribute.

**Core schema.** Published once by ifcx-param, version 1. Its exact descriptor JSON is not yet
published ([Annex C](#annex-c-open-items) item 36); the descriptors in
[catalog-products.ifcx](examples/catalog-products.ifcx) are illustrative. Two files that carry a
descriptor for the same key carry the same one, so files federate in either order. `derived` is one Object
schema that requires only `sourceHash`, `outputDigest` (child name to digest) and `evaluator`. A
record that lacks a member its role requires, or holds one its role does not list, is a validation
error:

| Role | Release | Required | Optional |
|---|---|---|---|
| Occurrence, generated child | 1.0 | `inputsHash`, `sourceHash`, `dependencies`, `outputDigest`, `evaluator`, `language`, `tolerance`; `ports` exactly when the definition declares `interface.ports` | `context` (1.0), `outputs` (1.1) |
| Cut host ([Hosts and cutting](#hosts-and-cutting)) | 1.1 | as an occurrence, plus `cuts`, `baseKnown` | as an occurrence |
| Plain host | 1.1 | `sourceHash`, `outputDigest`, `cuts`, `baseKnown`, `evaluator` | none |

The record's `language` is the pinned definition's; [Release](#definition-documents) gives the rule
for later members and keys. The record's `context` is the `sourceHash` `context` object
([Hashes](#hashes)); it is present exactly when that object is not empty. An `ifcxparam::` key the key table above does not
list is a validation error.

**Generated schema.** Produced from the pinned definition: one entry per input, typed after the
[value-type table](#values-types-and-units); a material Object `{ref: String}`; a slot Object
`{definition: String, digest: String, values?: Object}`. ifcx-param validation checks enum
membership against the pinned definition, so a key's generated schema stays the same when members
are appended. Changing an input's type needs a new id and a `rename` migration.

**Schemas in files.** A file inlines every schema it uses, the stock `bsi::` and `usd::` entries
included, and its `imports` is empty; a non-empty `imports` is a validation error. When two layers
inline different schemas for one key, the last layer wins. This rule and the publisher-key rule
below are the author's position as an IFCX contributor, not a decision of the IFCX group, and the
group has published no statement of either. ifcx-param's own schemas are the same in every file, so only
stock or publisher keys can differ. A loader that works offline or on pinned content MUST NOT
follow an import URL. A writer MUST put a property the stock schemas lack under a publisher key,
never under `bsi::`: the elbow's nominal diameter is `org.example::prop::NominalDiameter`. An inline
core or generated schema that differs from the one regenerated from the pinned definitions is a
validation error. With an unresolved definition, a reader MUST treat the object as baked only and
MUST NOT trust its inline generated schema.

**Baked children.** Names are `<identifier>`, plus `@<targetView>` when the entry has one, plus
`.<part>` when the representation is split. Solids split by part: an op whose `material` is a bare
reference to a material input belongs to the part named after that input; any other `material`
expression needs an explicit `part` on the op; the consequence of a missing one is open
([Annex C](#annex-c-open-items) item 47). A representation whose solids resolve to one part is
stored unsplit. Each part's node inherits its material node through an `inherits` edge named
`material`. Names that collide, such as a `Clearance` entry beside envelopes or a part named like an
envelope, are open ([Annex C](#annex-c-open-items) item 56).

**What is stored.** `Body` is stored when the definition's `Body` representation yields geometry. A
definition whose output is only child elements stores no `Body`. A pinned node other than a type
node that has baked children and no derived record is a validation error; a pinned node without one
has no baked children: its first evaluation failed or has not happened.

**Embedded documents.** A canonical definition or data package travels in a file as a node carrying
`ifcxparam::definition`, a string holding the canonical JSON. The node is a child of the
project named `definition:<hex digest>`, the hex digits without the `sha256-` prefix; its path is
UUIDv5(identity namespace, `"definition/" + document digest`), the digest with its prefix. The
digest is over the UTF-8 bytes of that string. Any other path or name is a validation error. An
embedded supplied mesh follows the same rule with `ifcxparam::mesh`, the name `mesh:<hex digest>`
and the path UUIDv5(identity namespace, `"mesh/" + mesh digest`).

**Bake profile.** `{"representations": [<identifier>, …]}` on the project node, for example
`{"representations": ["Body", "Clearance"]}`. Each listed identifier is a row of the identifier
table in [Representations](#representations); any other is a validation error. In v1.0 a bake
profile lists only `Body` and `Clearance`. A file without a bake profile is open
([Annex C](#annex-c-open-items) item 49). The effective profile of a definition has the same
shape, the object `{"representations": [...]}`: `Body` plus the listed identifiers it declares,
sorted. A definition with at least one envelope declares `Clearance`. When the effective profile
includes `Clearance`, each envelope is stored as `Clearance.<envelope id>`, a closed mesh whose
`usd::usdgeom::visibility` attribute is the object `{"visibility": "invisible"}` (a `Clearance`
mesh that is not closed is a validation error), and is exported as a `Clearance` representation where
the target schema has that identifier; a project profile of `["Body"]` bakes none. The basin's is
`["Body", "Clearance"]`, the elbow's `["Body"]`.

### Expanding a type node

A writer expands a definition, and optionally a row, into a type node in these steps. The
[example build](examples/tools/README.md) follows them; the type nodes in both example files show
the result.

1. **Class and pin.** `bsi::ifc::class` is the definition's `class` (`IfcSanitaryTerminal`, not a
   `*Type` class); `ifcxparam::ref` pins the definition.
2. **Row.** A type written from a row has `ifcxparam::row` set to the bare row id (`"B600"`)
   and `bsi::ifc::prop::TypeName` set to the same id; a different value is a validation error. A type written without a row has no `row`
   key, and its `TypeName` is the writer's choice (the elbow's is `DN25-90`).
3. **Value keys.** Each `input` cell that is not `null` gives its input's value key, in SI, an enum
   as its member id; a `null` cell gives none. The writer adds the keys of the other type-scoped
   inputs it sets, the key of every material input ([Materials](#inputs)) and the value of each
   slot input it resolves (the window writes its slot default). Inputs without a key read their
   defaults.
4. **Catalog fields** as [Catalog fields](#ifcx-carrier) says, with `package` and `digest` when the
   row comes from a catalog package.
5. **Property cells.** Each `property` cell that is not `null` is written in SI to its target
   property key.
6. **Evaluation.** The properties that belong on the type node
   ([Properties](#properties-and-ifc-attributes)) and `ifc.type` are evaluated with the type node's
   values: its value keys, the defaults of the other inputs, `handedness` `normal` and no other
   context. Their results are written as the property keys and as `ifcxparam::ifc` `{type}`.
   Checks are not evaluated on a type node; they run on each instance.
7. **Errors.** A type node is not an instance. A value outside its range or off its step, or an
   evaluation error in step 6, is a validation error of the type node ([Error kinds](#error-kinds)),
   and a writer MUST NOT write that type node.

## Hashes

All hashes are SHA-256 over RFC 8785 bytes of the stated preimage, written `sha256-<lowercase hex>`.
Numbers in preimages are binary64 serialised as RFC 8785 does (`1.0` is `1`).

| Hash | Preimage | Used for |
|---|---|---|
| document digest | the canonical document, all bytes | pins (`ref`, slot `digest`, package `digest`) |
| mesh digest | the supplied mesh, all bytes ([Supplied meshes](#supplied-meshes)) | `mesh` op `digest`, embedded mesh node path |
| evaluation digest | the canonical definition minus metadata (below) | `sourceHash` |
| package evaluation digest | the canonical package minus `version`, `licence`, `outputGrant`, `migrations`, `label`, `description`, `accessories`, and every column whose role is not `input` or `lookup`, with its cells; each row keeps its id even when no cell remains | `sourceHash` of definitions that look it up |
| `inputsHash` | `{"v": "ifcx-param-inputs/1", "attributes": A}` | recheck trigger without an evaluator |
| `sourceHash` | `{"v": "ifcx-param-source/1", "language", "definition", "uses", "packages", "bakeProfile", "values", "context", "cuts"}` | stale check by an evaluator |
| `outputDigest` | `{"attributes", "inherits"}` of one baked node (below) | byte consistency of stored geometry; baked node path |
| body key | as `sourceHash`, restricted to what reaches one representation, plus `representation` | local result caches only; never stored |

**Evaluation digest.** Metadata is removed only at these locations: top-level `version`, `licence`,
`outputGrant`, `disclaimer`, `migrations`, `flex`, `label`, `description`, `manufacturer`, `uri`,
`classification` and `frameConvention`; `label` and `code` of each enum member; `label`,
`description`, `ui` and `displayUnit` of each input; `displayUnit` of each property in the top-level
`properties` and in an op's `properties`, a property written `{expr, displayUnit}` becoming its bare
expression; `message` of each check; columns whose role is not `input` or `lookup`, with their cells
(a property column's `displayUnit` with them), in inline tables. Pins reduce to ids: a `use` op's
`ref` becomes `{definition: "<id>"}`, a slot default keeps `definition` as the id and drops
`digest`, a lookup package keeps `package` as the id and drops `digest`. The resolved evaluation
digests enter `sourceHash` through `uses` and `packages`, so a metadata-only repin of a nested
definition leaves `sourceHash` unchanged. `label` and `description` anywhere else stay in the
evaluation digest ([Annex C](#annex-c-open-items) item 45).

**`inputsHash`.** `A` holds, from the composed node, `ifcxparam::ref`, `ifcxparam::row`, and the
value and slot keys of the pinned definition's `definitionKey` that name a declared input; any other
key with those prefixes is a validation error. Absent keys are omitted. A mismatch is a recheck
trigger, not an error: an evaluating writer MUST recompute `sourceHash`; if it is unchanged, the
writer refreshes `inputsHash` without re-meshing; otherwise the object is stale. `A` does not cover
the project's bake profile, and `sourceHash` does, so a writer that changes the composed bake
profile MUST rebake, or mark stale, every object in a layer it has write authority over whose
effective profile changes. How the other objects are flagged, and how a reader without an evaluator
detects a profile change that arrives in another layer, is open ([Annex C](#annex-c-open-items) item
71).

**`dependencies`.** The record lists the document digests evaluation read: `definition`, `uses` (use
site to digest) and `packages` (table name, prefixed by the use site when nested, to digest; the
form of that prefix is open, [Annex C](#annex-c-open-items) item 48). It adds `meshes`, the sorted
list of distinct mesh digests evaluation placed, only when it placed a supplied mesh.

**`sourceHash`** fields:

| Field | Content |
|---|---|
| `language` | the root definition's `language` value, such as `ifcx-param/1.0` |
| `definition` | the root definition's evaluation digest |
| `uses` | each expanded `use` site to the evaluation digest resolved there, not deduplicated |
| `packages` | each lookup table evaluation reads (prefixed by the use site when nested) to its package evaluation digest |
| `bakeProfile` | the effective profile, an object, not a list |
| `values` | every declared input of the root after defaults: quantities as SI doubles, enums as member ids, unset inputs without a default as `null`, materials as bare node path strings (never a URI), slots as `{definition: "<id>", values}` with the slot value's own `values` as stored (`{}` when it has none); the `use` op's bindings and the child's defaults enter the child's own `values` |
| `context` | `handedness`, a string, `normal` by default, present when an expression names it and always for an element produced by a `use`; and the [declared contexts](#context) evaluation reads (whether that means the reads evaluation makes or every name an expression holds is open, [Annex C](#annex-c-open-items) item 61) |
| `cuts` | `[]` except on a [cut host](#hosts-and-cutting) |

**`outputDigest` and baked node paths.** The preimage is the baked node's own attributes in
layer-composed form, without its `ifcxparam::baked` marker, and its own `inherits`, `{}` when
it has none. Writers and validators use this one rule. The derived record's `outputDigest` maps each
stored child name to its digest; there is no aggregate. The baked node's path is UUIDv5(identity
namespace, `"baked/" + outputDigest`), the digest with its `sha256-` prefix, so equal content gives
one node. A geometry, visibility or transform attribute on a node a baked node inherits is a
validation error, since it would change the baked result outside its digest. A baked mesh whose
points are not finite, or whose triangle indices are not integers within its points, is a validation
error. A reader that uses baked geometry for analysis or export MUST recompute each digest and check
the mesh; on a failure it MUST withhold that geometry from analysis and export and show it with a
diagnostic.

## Trust and strings

v1.0 is unsigned: a publisher name in a document is a claim, anyone can publish a definition under
any name, and only locally provisioned digest pins authorise evaluation
([ADR 0011](adr/0011-versioning-distribution-and-resolution.md)).

**Strings are data.** A reader, exporter or viewer MUST NOT interpret a string from a definition,
package or layer as markup, a path, a formula or STEP syntax unless this document or the IFCX
carrier gives that member the meaning, such as an expression or the node path in a `ref`, and MUST encode every string
for its target. A URI member that is not an absolute `https` URI without user information is a load error. A
loader MUST take fetch locations only from local policy, never from model data. A duplicate member
name in a definition or a package is a load error, and in an extension attribute a validation
error.

## Evaluation and errors

### Error model

This section lists the [evaluation errors](#error-kinds). An error propagates strictly. `if`, the
`switch` builtin (1.1), `&&` and `||` evaluate lazily left to right.

| Error | Step | Defined at |
|---|---|---|
| A non-finite result, division or `mod` by zero, `sqrt` of a negative, integer overflow past ±(2^53 − 1) | any | here |
| `roundTo` with a `step` that is not positive | any | [Builtins](#builtins) |
| Reading an unset input that has no default, outside `isSet` | any | [Unset](#unset) |
| An exact `lookup` miss; a `range` lookup with no key at or below the value | any | [Tables](#tables-and-data-packages) |
| A missing context field or a read of an unbound optional context (1.1) | any | [Context](#context) |
| A computed `ifc` enumeration value that is not a member | any | [Properties and IFC attributes](#properties-and-ifc-attributes) |
| A string or list over its cap, and the other deterministic evaluation limits | any | [Resource limits](#resource-limits) |
| A value outside its range, off its step or not in `allowed` | 4; 6 for a nested definition's resolved value | [step 4](#steps) |
| A `mesh` op `digest` that is not a mesh digest; a `phases` below 1 | any | [Supplied meshes](#supplied-meshes), [Ports](#ports) |
| A slot candidate over a limit that sums over the expanded tree; a cycle that closes through a slot value | 4 | [step 4](#steps) |
| A failed `error` check | 5; 6 for a nested definition's check | [steps](#steps) 5 and 6 |
| A [`repeat`](#repeat) `count` outside `0..max`, a duplicate `repeat` key, a malformed key, placing one `use` twice (1.1) | 6 | [`repeat`](#repeat), [Generated identity](#generated-identity) |
| The geometry errors | 6 | after the [Ops](#ops) table |
| A boolean the kernel rejects; a supplied mesh in a `difference` operand of a procedural record from step 6 | 7 | [step 7](#steps), [Supplied meshes](#supplied-meshes) |

Derived values are evaluated on demand: an error stops evaluation only when it reaches a geometry
argument, a port, or an `ifc` or property value; one that reaches a check fails that check (step 5
below). An error in a derived value nothing reads has no effect. Which operands are geometry
arguments, and an error that reaches only an envelope the effective profile leaves out, are open
([Annex C](#annex-c-open-items) item 53).

### Steps

1. **Intake.** The intake limits apply before parsing materialises anything; an over-limit payload
   is a validation error of the file and is not rendered ([Resource limits](#resource-limits)).
2. **Resolve** each pinned definition and package from the file bundle, then the content-addressed
   cache; a network fetch only as an explicit policy-gated step. A reader MUST NOT evaluate a digest
   that is not on its locally provisioned pin list, or whose document's id and version differ from
   the reference (whether an embedded document counts as provisioned is open,
   [Annex C](#annex-c-open-items) item 23); the instance is [not evaluable](#instance-status).
3. **Load.** Check the digest on the raw bytes, parse with the document depth cap, reject bytes that
   are not in canonical form, typecheck ([Lowering](#lowering) rule 10), reject cycles in `derived`, op references and `use` value
   bindings within the document (a load error; what a binding cycle is, given that `values` binds in
   the parent scope, is open, [Annex C](#annex-c-open-items) item 59; a cycle through `bind::` keys
   across nodes is a validation error, [Context](#context)), and compute the
   [static cost bound](#resource-limits), charging every expanded `use` and each slot `use` at zero.
   Then apply the [union-only](#supplied-meshes) containment check.
4. **Resolve values and context.** Composed value and slot keys, defaults for missing keys, then the
   reserved `handedness` context. Then:
   * **Values.** A value the instance holds outside its inclusive range, or off its step by the
     [step test](#inputs), is an evaluation error (codes `range`, `step`). With `steps`, a value in
     no segment gives `range` and one in a segment but off its step gives `step`; a value not in
     `allowed` gives `allowed`. Every resolved value of a
     nested definition, whether a `use` binds it or a slot value's `values` carries it, is tested
     against the nested input's range and step when step 6 expands the `use`; a failure is an
     evaluation error of the top-level instance, with the same codes.
   * **Type-node values** are tested once, on the type node, and the nested `values` of a slot
     value are not tested here but under Values; the occurrences of an invalid type node
     ([Expanding a type node](#expanding-a-type-node) step 7) are not evaluable. An instance override of a type-scoped input is only a validation error of
     the instance's node; the instance is not evaluable.
   * **Slot candidates.** A candidate is a document: it loads or fails by itself, never depending
     on a node's values. An instance whose slot value resolves to a candidate that fails to load,
     is unresolved or is not pinned is not evaluable, whether or not step 6 expands a `use` of that
     slot.
   * **Per-instance charges.** The limits that sum over the expanded tree (the
     [Resource limits](#resource-limits) rows that point here) are charged with the candidates the
     instance's slot values select; exceeding one is an evaluation error of the instance. A cycle
     between definitions through `ref` is a load error; one that closes through a slot value is
     found here and is an evaluation error of the instance.
5. **Checks** of the root definition, reading derived values. A failed `error` check is an
   evaluation error, so step 9 applies; a failed `warning` check is a lint warning. An error in a
   check's expression fails that check with severity `error`; the other checks are still evaluated.
6. **Geometry** per representation in the effective profile. Expanding a `use` tests the nested
   definition's resolved values as step 4 says and evaluates its checks as step 5 says. Only
   expanded uses are checked: those inside the effective profile and in taken `when` and `switch`
   branches.
7. **Mesh** in a cancellable worker, under the [segment-count rule](#tessellation) and the
   [mesh rules](#meshes). Before kernel work on any representation, a supplied mesh in a
   `difference` operand of a procedural record from step 6 is an evaluation error
   ([union only](#supplied-meshes)). A boolean the kernel rejects is an evaluation error; with no
   boolean mesh rule yet, two kernels can disagree on it ([Annex C](#annex-c-open-items) item 57).
8. **Cut** hosts (1.1; [Hosts and cutting](#hosts-and-cutting)).
9. **Emit** atomically: baked nodes, derived record, properties, `ifcxparam::ifc` and
   generated children, for the top-level instance and all its generated children or for none.
   After an evaluation error a writer MUST write none of these outputs; it reports the error as a
   diagnostic, and a stored body stays and is shown. The `failed` marker follows the
   [marker rule](#instance-status).

### Instance status

| Status | Stored marker | Meaning |
|---|---|---|
| stale | `stale` | An instance whose stamps no longer match its inputs; its stored geometry stays until it is rebaked. |
| failed | `failed`, or none | An instance whose evaluation ended in an evaluation error; it stores no new result. |
| pending | none | An instance that a watchdog or a per-file limit stopped ([Resource limits](#resource-limits)), or that waits for evaluation; not an error. |
| not evaluable | none | Never evaluated: its definition or a slot candidate fails to load, is unresolved or is not pinned, its type node is invalid ([Expanding a type node](#expanding-a-type-node) step 7), its node overrides a type-scoped input, or its file exceeds an intake limit ([steps](#steps) 1 to 4); or a supplied mesh it places is unresolved ([Supplied meshes](#supplied-meshes)). Its stored body is shown with a diagnostic unless the file is over an intake limit. |
| current, unverified | none | `current` only after the reader evaluated the instance locally; `unverified` when it checked only stamps and digests, or skipped the digest check. |

A reader computes every status; a marker is the value of `ifcxparam::stale`. Any party may set
it in its own layer, such as a merge that changes the node's inputs
([Federation and merge](#federation-and-merge)). After a failed first evaluation (no derived record)
a writer that saves the file MUST set it to `failed`, so a reader can tell the instance from one
that waits; after a later failure it may. A reader takes the topmost opinion.

### Flex cases

Flex cases are
`{values, context?, expect: {derived?, checks?, ports?, properties?, error?, geometry?: "none"}}`.
`values` maps input ids to typed literals and sits over the definition's defaults; a key that names
no input fails the case. Each value is
tested against its input's range and step as if the instance held it, whatever the input's scope,
since a case has no type node ([step 4](#steps)); a rejected one gives the code `range`, `step` or
`allowed`.
A case's `context` binds a context its [Member kinds](#member-kinds) row allows; any other name is
a load error. `expect.derived` maps a derived value id to a typed literal of its type;
`expect.checks` maps a check id to `"pass"` or `"fail"`; `expect.geometry` is `"none"` or absent.
Cases compare bit-exact: an expected quantity is a decimal that converts to exactly the evaluated
double, and `ports` are compared as the derived record stores them. `"none"` holds exactly when
evaluation ends in an evaluation error, a failed `error` check included; an absent `geometry`
expects that evaluation does not end in an evaluation error. `error` names the code the case must
raise: `range`, `step` or `allowed` for a rejected value, or an error code ([Annex C](#annex-c-open-items)
item 8); an absent `error` expects that no value is rejected and no error code is raised. A failed
`error` check, or an evaluation error that reaches a check and so fails it, raises no code, so a
case that expects one writes `checks: {<id>: "fail"}` and `geometry: "none"` without `error`.
`expect.checks` names the root definition's checks only; a failed check of a nested definition is
expected with `geometry: "none"` alone. `derived`, `checks`, `ports` and `properties` are compared only
when present, and a check or derived value not listed is not compared. After a value rejected in
[step 4](#steps) no derived value or check is computed, so a non-empty `derived` or `checks`
expectation fails the case; after a nested value rejected in step 6 the root's derived values and
checks were computed and are compared. The form of `expect.properties`,
which no example uses, and the bake profile a case evaluates under are open
([Annex C](#annex-c-open-items) item 55). When a definition document is checked on its own, the
runner reports the failing case and the document still loads. In a file, a
failing case is a validation error of the node that embeds the definition
([Embedded documents](#ifcx-carrier)); who runs flex cases, and when, is open
([Annex C](#annex-c-open-items) item 50).

### Tessellation

A kernel meshes each curved op, circles and arcs included, with a fixed number of segments. The
segment counts are normative because they determine the meshes and so the output digests. The rule
itself is pending ([M0 deliverable 8](implementation.md#m0-specification-deliverables)). Until M0
fixes it, a `Body` `outputDigest` verifies the stored mesh and is not a cross-implementation
conformance value.

### Meshes

This section is a placeholder until M0 ([Annex C](#annex-c-open-items) item 30). It states what the
[example tools](examples/tools/README.md) do, so another implementation can reproduce the example
bytes; it covers only the ops the examples bake.

A baked mesh is `usd::usdgeom::mesh` with `points`, a list of `[x, y, z]` in metres in the object
frame, and `faceVertexIndices`, three point indices per triangle. Each coordinate is computed in
binary64, transformed to object coordinates, and rounded once, after that transform, as
`round(v × 10^6) / 10^6`, each operation in binary64, with `round` taking
halves towards +∞ and `-0` written as `0`. The examples bake only frames whose axes are object
axes, possibly negated: each object coordinate is the matching local coordinate, its sign applied,
plus the origin's coordinate, in one binary64 addition. Record values are not rounded: the basin's waste port
sits at z `-0.45999999999999996`, its tail mesh ends at `-0.46`. A ring angle is `(2 × π × k) / n`
and a sweep angle `(a × j) / 8`, left to right, with π the binary64 nearest it; `sin` and `cos` are
the host's until M0 pins a library ([Annex C](#annex-c-open-items) item 13).

* **`block`** (the basin bowl, the envelopes, none with an `at`): eight points, with x0 < x1,
  y0 < y1 and z0 < z1 the interval bounds in the object frame: the corners at z0 in the order
  (x0, y0), (x1, y0), (x1, y1), (x0, y1), then the same four at z1. Twelve triangles,
  counter-clockwise seen from outside: `0 2 1`, `0 3 2`, `4 5 6`, `4 6 7`, `0 1 5`, `0 5 4`,
  `1 2 6`, `1 6 5`, `2 3 7`, `2 7 6`, `3 0 4`, `3 4 7`.
* **`extrude` of a `circle`** (the basin tail, n = 16, extruded along object −z): "lower", "upper"
  and the ring direction are read in the object frame, whatever the op's `at`. A ring of n points
  at the end of the extrusion with the lower object z, starting on object +x from the centre and
  running towards object +y, then the same ring at the upper end, then the centre of the lower cap
  (c0) and of the upper cap (c1). For each k, with k1 = (k + 1) mod n, the triangles `k k1 n+k1`,
  `k n+k1 n+k`, `c0 k1 k` and `c1 n+k n+k1`.
* **`revolve` of a `circleHollow`** (the elbow, 16 segments round the tube and 8 along its sweep of
  angle a): an outer surface, tube radius r = `radius`, then an inner one, r = `radius − wall`. Each
  has 9 rings, j = 0 to 8 at sweep angle t = (a × j) / 8, of 16 points, k = 0 to 15 at tube angle
  p = (2 × π × k) / 16. With R the profile origin's x and ρ = R + r cos p, a point in the op's local
  frame is (ρ cos t, r sin p, −ρ sin t): the profile point (ρ, r sin p) turned by t about local y
  by the right-hand rule; the op's `at` then takes it to object coordinates. With X(j, k) the
  point 16 j + (k mod 16) of a surface, the triangles interleave per sweep cell: for j = 0 to 7
  and, within it, k = 0 to 15, come four triangles, the outer `O(j,k) O(j+1,k) O(j+1,k+1)` and
  `O(j,k) O(j+1,k+1) O(j,k+1)`, then the inner `I(j,k) I(j+1,k+1) I(j+1,k)` and
  `I(j,k) I(j,k+1) I(j+1,k+1)`. After all cells come the caps, interleaved by k: for k = 0 to 15,
  the start cap triangles `O(0,k) O(0,k+1) I(0,k+1)` and `O(0,k) I(0,k+1) I(0,k)`, then the end
  cap triangles `O(8,k) I(8,k+1) O(8,k+1)` and `O(8,k) I(8,k) I(8,k+1)`, before the next k.

A supplied mesh is baked as [Supplied meshes](#supplied-meshes) says. The solids of one
representation, or of one part, are concatenated in op order: each op's points
are appended and its indices offset by the points before them, with no union and no shared points.
The basin `Body` is the block's 8 points then the tail's 34, 42 points and 76 triangles. No example
has a mirrored bake ([`use` and slots](#use-and-slots)). The handle mesh follows these rules; the
window and wall meshes in [casement-in-wall.ifcx](examples/casement-in-wall.ifcx) are assembled
from boxes, a hollow rectangle as four, and do not.

## Resource limits

The On exceed column gives each limit's consequence. A limit of N allows N and is exceeded at N + 1.
Watchdogs are implementation limits and are not conformance-tested
([ADR 0017](adr/0017-resource-limits.md)). When a per-file limit or the per-file wall time is
exceeded the evaluator stops and reports a diagnostic: instances already evaluated keep their
results; the instance being evaluated loses its partial results and, like the remaining ones, keeps
its stored geometry and is [pending](#instance-status). Which instances remain depends
on evaluation order, which is not fixed ([Annex C](#annex-c-open-items) item 64). When one charge
exceeds both an instance limit and a per-file limit, the per-file limit applies.

| Phase | Limit | Placeholder | On exceed |
|---|---|---|---|
| Intake | File bytes, before parsing materialises anything | 512 MiB | validation error of the file |
| Intake | Embedded definition string, decoded, before allocation | 4 MiB each, 64 MiB in one file | validation error of the file |
| Intake | Baked mesh or curve read from a file / all in one file | 1,000,000 vertices per node / 50,000,000 elements | validation error of the file |
| Intake | Nodes, attributes and nesting depth of the IFCX structure | 1,000,000 / 10,000,000 / 64 | validation error of the file |
| Resolution | `use` nesting depth across documents; cycles rejected | 8 | load error; through a slot value, [step 4](#steps) |
| Resolution | Expanded `use` occurrences, each charged, repeated ones included | 4,096 | load error; through a slot value, [step 4](#steps) |
| Load | JSON nesting depth of a document, enforced while parsing | 600 | load error |
| Load | AST depth / nodes per definition | 256 / 100,000 | load error |
| Load | `pow` exponent | 16 | load error |
| Load | Weighted cost (the static cost bound): per-op weights × enclosing iteration bounds × `use` expansion | 10,000,000 units | load error; through a slot value, [step 4](#steps) |
| Load | Table size / points in one literal | 10,000 rows, 1,000,000 cells / 100,000 | load error |
| Evaluation | List length (declared `max`) | 10,000 | evaluation error |
| Evaluation | `lookup` key cells checked and string comparison work, metered before the scan | 10,000,000 units per instance | evaluation error |
| Evaluation | String length; `format` metered before allocation | 4,096 code points | evaluation error |
| Evaluation | Aggregate list bytes, metered before allocation | 16 MiB per instance | evaluation error |
| Bake | Emitted records / baked output per instance | 100,000 / 1,000,000 vertices, 64 MiB | evaluation error |
| Watchdog | Peak memory of the geometry job, cancellable | 1 GiB | the instance is pending |
| Watchdog | Kernel steps, cancellable | 10,000,000 steps per instance | the instance is pending |
| Watchdog | Wall time per file | 120 s | evaluation stops (above) |
| Per file | Instances evaluated, vertices baked | 100,000 / 50,000,000 | evaluation stops (above) |
| Per file | Weighted cost and `lookup` units over all instances and flex cases | 1,000,000,000 units each | evaluation stops (above) |

AST depth counts the nodes on the longest root-to-leaf path, a `lit`'s arguments adding none, and
lowering enforces the same cap.

## Federation and merge

A party MUST write derived records and baked nodes only in its own layers
([ADR 0006](adr/0006-always-baked-geometry.md)), composed by the [layering](#ifcx-carrier) rules.
Instances that another party's type edit makes stale stay stale in storage; evaluating readers
re-evaluate them in memory under budget and show current, pending, failed or not evaluable, other readers show them
unverified; the party that wrote the record rebakes at its next save.

Derived records never conflict in a merge. A merge that changes a node's inputs MUST keep that
node's derived record and set `ifcxparam::stale`. Any layer may write a baked node, since equal
content means an equal path and equal bytes. Re-evaluation that changes an occurrence's output
points that occurrence at a new baked node, masking its reference to the old one in the writer's
layer; it MUST NOT remove the old node, which other occurrences may share. A per-layer operation
MUST NOT remove a baked node: zero references in one layer do not show that no other layer uses it.
Removal is a compaction over the composed stack, which sees every reference. Before compaction a
file may hold baked nodes that no record lists; ifcx-param readers MUST ignore them.

# Part 2. v1.1 hosted openings (design direction)

Part 2 is not normative. Each item names the Part 1 section it extends.

## Context

`context` maps a context name to a declaration: exactly one of `from` (`"parent"`) and `kind`
(`viewCut`, `level`, `joins`), optionally `class` (the IFC classes a parent may have), `required`,
`provides` and, for a context whose binding is a list (`joins`), `max`. `provides` maps each field the definition reads to
`{type, from?}`, where `from` is `{output?, attribute?}`: the host's interface output of that name,
else the host attribute, which is how a plain host supplies a field.

Additions to Part 1: context names join the shared namespace. In step 4
of [Evaluation](#evaluation-and-errors), after `handedness`, come the parent host, `bind` keys and
the view cut (`kind: "viewCut"`). A context bound to `null` is unbound, a bare name reads the whole
binding, and a missing field is an evaluation error; reading an unbound optional context is an
evaluation error. In `sourceHash` a bare name reads every field, and a context read only by
`isBound` is `{}` when bound ([Hashes](#hashes)). The record's `context` and `sourceHash`'s
`context` also map each bound context the definition reads to an object of the fields it reads, in
SI, omitting unbound contexts and absent fields. A field path reads a context field (rule 5). A
non-parent context binding is stored under its `bind::` key ([IFCX carrier](#ifcx-carrier)); bind
keys of a declared context enter `inputsHash` like value keys. A cycle through `bind::` keys across
nodes is a validation error.

## Datums

A datum is a plane normal to x, y or z, or an axis where two such planes meet, in a named frame:
the object frame by default, or a frame datum given by `in`. Planes are defined by `plane` +
`at`, `offset` + `by`, `midpoint` of two parallel planes, or `mirror` + `about` (the plane `mirror`
reflected about the plane `about`). An `offset` whose `by` is a single input reference is a
labelled dimension the viewer draws with a grip. In an expression a datum is its signed offset, a
length ([ADR 0002](adr/0002-declarative-core-and-datums.md)). From the window:

```json
"left": { "plane": "x", "at": {"q": "0", "u": "m"} },  "right": { "offset": "left", "by": "= width" },
"mid": { "midpoint": ["inL", "inR"] }
```

Additions to Part 1: datum names join the shared namespace and lower to `ref` (rule 5); load
rejects cycles in `datums` (step 3); checks read datums (step 5); a `block` may span between
datums.

## Hosts and cutting

Three stages, in this order, so no cycle arises:

1. **Host evaluation** produces the uncut body, stored as `BodyBase`, and the host's
   `interface.outputs` (a wall's `thickness`), recorded in its derived record's optional `outputs`,
   which maps each output id to its evaluated value in SI.
2. **Opening evaluation** reads the host's outputs through context and produces each
   opening's `Void`, whatever the bake profile; `Void` is stored as a child but is not part of
   the hashed effective profile.
3. **Cutting** produces `Body` = `BodyBase` minus every hosted `Void` at its
   occurrence-to-host transform (for an opening that is a child of the host, its own
   `usd::xformop`), in sorted child-path order.

A cut host's `sourceHash` adds `base` (the `BodyBase` digest) and lists `cuts`, sorted by
`child` then `void`: `{child, void, digest, transform}`. A plain (non-parametric) host's
`sourceHash` is over `{"v": "ifcx-param-source/1", "base", "cuts"}`; its record has the
plain-host members of the [role table](#ifcx-carrier).

**Who writes.** A writer with write authority over the host's layer cuts and writes the
host's `Body` and record in the same write as the opening change. A writer without that
authority writes only the opening. The host is then *cut pending*: its `cuts` stamp differs from
the child paths, `Void`s, digests and transforms of its composed opening children (an opening added, changed or
removed), which any reader can check without evaluating. Readers keep showing the stored `Body` until the party that
wrote the host recuts.

**Uses.** `Body` is authoritative for display, clash and net quantities. `BodyBase` serves
re-cutting, gross quantities and export; it and `Void` are invisible and not clash inputs.

**Known base.** `BodyBase` is written only by an evaluator, or by a writer that knows the
geometry is uncut. Otherwise the host's record carries `baseKnown: false`: removing or moving
an opening is refused with a diagnostic, and export uses the baked-only route
([ADR 0012](adr/0012-ifc4-export.md)).

**Overshoot.** Whether a void must overshoot its host, and by how much, is open
([Annex C](#annex-c-open-items) item 62).

**Placement.** Hosted placements are restricted to upright hosts and openings (rotation
about Z only). IFC export writes the uncut `BodyBase` with `IfcOpeningElement`,
`IfcRelVoidsElement` and `IfcRelFillsElement`, except for a host exported baked-only
([export mapping](export-ifc4.md#hosted-openings-v11-direction)) and a cut pending host, which is
refused ([ADR 0012](adr/0012-ifc4-export.md)).

Additions to Part 1: cutting is step 8 of [Evaluation](#evaluation-and-errors).

## View cut and authored 2D

The bake profile's `cutHeight` is measured from the occurrence's storey. A `viewCut`
context's `height` is `cutHeight` minus the elevation of the occurrence origin above that
storey, so it is a local plane in the object frame. Authored 2D ops (`line`, `arc`,
`polyline`) carry `class: cut | projection` and a `style` role
([ADR 0016](adr/0016-2d-symbols-and-representations.md)); `fill` and `textAnchor` are named but
pending ([Annex C](#annex-c-open-items)).

Additions to Part 1: the effective profile adds the bake profile's `cutHeight`, when it has one, if
the definition declares a view cut. The `at` of a 2D op, or of a group of them, has an `origin` of two lengths.

## Other additions to Part 1

- [Derived values and checks](#derived-values-and-checks): a derived value and an interface
  output are each `{type, expr}`; interface outputs take the [value types](#values-types-and-units).
- [Representations](#representations): `interface.voids` is an id map; each value is one op or
  a list of ops.
- [Ops](#ops) and [Builtins](#builtins): the ops `place`, `mirror` and `element` and the builtins
  `switch`, `len`, `at`, `sum` and `flatten`. Their rows are in the Part 1 tables; their rules are
  open ([Annex C](#annex-c-open-items) items 4 and 6).

# Part 3. v1.2 and v1.3 (design direction)

These sections record direction only. Findings against their draft examples are open points in
[examples/README.md](examples/README.md).

A path input is a start point and line or arc segments. A join record is
`{end, plane: {point, normal}, mode: butt | miter}`, applied as `clips` on solids
([ADR 0015](adr/0015-materials-and-layer-sets.md)). A frame datum can be derived from expressions,
such as a stair's pitch frame. Drafts: [wall.json](examples/wall.json),
[railing.json](examples/railing.json), [stair.json](examples/stair.json). Properties they use that
the stock schemas lack (`Elevation`, `NumberOfRiser`, `NumberOfTreads`, `RiserHeight`,
`TreadLength`) take publisher keys, as [Schemas in files](#ifcx-carrier) requires.

`get` has args `[value, "<field>"]`; a field after any expression that is not a name, a
parenthesised name included, is `get`. `lambda` is `[variable, body]` and right-associative
(`x => y => x` is `x => (y => x)`); its left side is one name, not a parenthesised one.
`range` and `map` count against the
list length limit. A frame with `rotate` is `{origin, rotate: {axis, angle}}`.

# Annex A. Worked examples (informative)

## Worked example: a wall-hung basin

The object frame is `etim-mc` ([Frame convention](#frame-convention)): origin on the wall
face at the rim, centred on the basin.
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
`B500`, `B600` and `B700` ([Tables and data packages](#tables-and-data-packages)); `B500`
has no tap hole.

The
basin has three flex cases. Width 500 mm and depth 400 mm expect `wasteY`
`-0.2 m` and `tailBottom` `-0.45999999999999996 m`, the double that `-(0.16 + 0.3)` gives.
Depth 300 mm with a 90 mm waste expects `wasteFits` to fail and no geometry. Depth 400 mm
with `tapHoleOffset` 420 mm expects `tapHoleOnRim` to fail.

**By hand, row `B600`.** The bowl is a 0.6 × 0.45 × 0.16 m block, y −0.45 to 0, z −0.16 to 0. The
tail is a 32 mm cylinder at y −0.225 from z −0.16 down to −0.46. The waste port sits at (0, −0.225,
−0.46) pointing down. Volume 0.0432 + 0.000241 = 0.043441 m³. `wasteFits`: 0.032 ≤ 0.1125, pass.
`tapHoleOnRim`: 0.09 < 0.45, pass. The baked mesh in
[catalog-products.ifcx](examples/catalog-products.ifcx) has these extents and a volume of 0.043435
m³, since the tail is a 16-gon ([examples/README.md](examples/README.md#what-was-run)).

## A canonical expression

`"= wasteDiameter <= depth / 4"` is stored as:

```json
{"op": "<=", "args": [
  {"op": "ref", "args": ["wasteDiameter"]},
  {"op": "/", "args": [{"op": "ref", "args": ["depth"]}, {"op": "lit", "args": [4]}]}]}
```

## Carrier nodes

Abbreviated from [catalog-products.ifcx](examples/catalog-products.ifcx).

```jsonc
{ "path": "f0a59a2d-77de-54d5-8145-ee357aaf21d8",               // type node, row B600
  "attributes": {
    "bsi::ifc::class": { "code": "IfcSanitaryTerminal", "uri": "…" },
    "bsi::ifc::prop::TypeName": "B600",
    "ifcxparam::ref": { "definition": "example.org/sanitary/wall-basin@1.0.0", "digest": "sha256-6693…" },
    "ifcxparam::row": "B600",
    "ifcxparam::catalog": { "manufacturer": "Example Sanitary Ltd", "articleNumber": "WB-600-450",
      "gtin": "9520000006006", "status": "active", …, "digest": "sha256-f34c…" },
    "ifcxparam::classification": [ { "system": "ETIM MC", "code": "MC000287", "version": "3", "uri": "…" } ],
    "ifcxparam::value::org.example::sanitary.wall-basin::width": 0.6,
    "ifcxparam::value::org.example::sanitary.wall-basin::tapHoleOffset": 0.09,
    …, "bsi::ifc::prop::Width": 0.6, "bsi::ifc::prop::Depth": 0.45 } },

{ "path": "039e09fd-5c07-5fb4-887b-a3f57836d52d",               // occurrence
  "inherits": { "sanitaryTerminalType": "f0a59a2d-77de-54d5-8145-ee357aaf21d8" },
  "children": { "Body": "734254ad-…", "Clearance.installation": "c171ed23-…", "Clearance.functional": "a0b824ec-…" },
  "attributes": { "bsi::ifc::class": { "code": "IfcSanitaryTerminal", "uri": "…" },
    "usd::xformop": { "transform": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[1,0,0.85,1]] },
    "ifcxparam::derived": { "inputsHash": "sha256-32a3…", "sourceHash": "sha256-09f5…",
      "dependencies": { "definition": "sha256-6693…", "uses": {}, "packages": {} },
      "outputDigest": { "Body": "sha256-b4af…", "Clearance.installation": "sha256-7849…", "Clearance.functional": "sha256-f2d9…" },
      "ports": { "waste": { "frame": { "origin": [0, -0.225, -0.45999999999999996], "axis": [0,0,-1], "refDirection": [1,0,0] },
                            "domain": "PIPE", "flow": "SOURCE", "system": "DRAINAGE", "code": "1",
                            "connectionTypes": ["…/CT000001"], "nominalSize": "1 1/4 inch", "size": 0.032 }, … },
      "evaluator": "ifcx-param-example-build/1", "language": "ifcx-param/1.0", "tolerance": 1e-06 } } }
```

The baked `Body` node `734254ad-…`, shared by both `B600` occurrences, holds
`usd::usdgeom::mesh`, inherits `material`, and carries `ifcxparam::baked` with
`outputDigest` `sha256-b4af…`.

## Worked example: a casement window

[examples/casement-window.json](examples/casement-window.json) is the v1.1 worked example, declaring
`ifcx-param/1.1`, and [examples/casement-in-wall.ifcx](examples/casement-in-wall.ifcx) its carrier.
Object frame: right-handed, Z up, X along the width, Y from the host's exterior face towards the
interior, origin at the bottom-left of the opening on the exterior face. `opening: left` puts the
hinges on the left seen from the exterior.

The plan's cut classes follow the cut's actual height:

```json
"isCut": { "type": "boolean", "expr": "= isBound(cut) && cut.height > 0 m && cut.height < height" }
```

In the carrier, the type node comes from row `W15H12` of the inline table and carries `Height`,
which reads only the type-scoped `height`. The occurrence
is a child of a plain IFCX wall and has `Body.frameMaterial`, `Body.glazingMaterial`, `Void`
and two generated handles that share one baked `Body`. The window and handle definitions
are embedded, so the file evaluates offline. The bake profile there is `["Body"]`.

## Testing a step exactly

A check can test a step exactly by comparing integers: `mod(round(length / 1 mm), 200) == 0`
holds at 1400 mm, while `round(length / 200 mm) * 200 mm == length` does not, for the binary64
product shown under the step test in [Inputs](#inputs).

# Annex B. Observations about other implementations (informative)

**IFCX alpha reference code.** At commit 1a63082 of the IFCX
development repository: the loader accepts the TypeSpec header and UUID paths, although the
generated OpenAPI file still requires `version` and a path pattern that rejects UUIDs. The
order of `imports` does not give the layer order. Several `inherits` edges apply in member
order, later edges winning. The composer turns the children of a removed node into roots,
rejects `null` in a typed attribute, and carries an old derived record and old geometry over
a changed input unchanged. The validator checks only that a number is a number and an
array's items. The viewer fetches every import URL without an integrity check, and shows
baked nodes that no record lists. The rules in Part 1 do not depend on any of this.

**Example tool.** The examples were produced by a non-conforming [example tool](examples/README.md).
It accepts a small illustrative `ifc` attribute allowlist
([Properties and IFC attributes](#properties-and-ifc-attributes)).

**Window handing.** The casement window's hinge convention is its own, to be checked against
IFC handing and EN 12519 ([Annex C](#annex-c-open-items) item 40).

# Annex C. Open items

Each item names the section it belongs to.

1. Status: the normative text grammar, op catalogue with every field, hash byte vectors, record schemas and conformance vectors are M0 deliverables, not yet dated ([front matter](#ifcx-param-spec-sketch), [milestones](implementation.md#milestones)).
2. The canonical record schema (M0) ([Glossary](#glossary)).
3. Frame convention lint (M1b) is not written ([Frame convention](#frame-convention)).
4. Remaining op member defaults and the remaining v1.0 signatures beyond the closed lists (M0); what `place`, `mirror` and `element` produce (the frame `place` composes, the plane through which origin `mirror` reflects, and an `element` child's record, values and identity) (M2); whether an op named in a `difference`, `union`, `place` or `mirror` `of` is also drawn on its own, and whether an `emit: false` operand takes part ([Ops](#ops), [Member kinds](#member-kinds)).
5. Full unit table, other catalog units, remaining base units and the compound-unit grammar (`kg/m3`, `W/(m2.K)`), an M0 deliverable ([Units](#units)).
6. Signatures of `switch`, `len`, `at`, `sum`, `flatten`, and the result of an empty `sum` (M2) ([Builtins](#builtins)).
7. The closed per-class `ifc` attribute allowlist (M0) ([Properties and IFC attributes](#properties-and-ifc-attributes)).
8. Error codes (M0), for flex `error`, limits and the error model ([Flex cases](#flex-cases), [Resource limits](#resource-limits)).
9. How a definition names the packages of a split catalog: its `catalog` member names one package id, while a type node pins the package that holds its row ([Tables and data packages](#tables-and-data-packages)).
10. A validation contract for ports on objects read as baked only, an M1b item ([Ports](#ports)).
11. Schema authority, version collisions, and who controls the namespace and its migrations, for the key prefix ([IFCX carrier](#ifcx-carrier), [ADR 0001](adr/0001-ifcx-extension-namespace.md)).
12. The carrier targets the IFCX alpha encoding and will be redone for the post-alpha encoding ([IFCX carrier](#ifcx-carrier)).
13. The pinned reference math library for `sin`, `cos`, `tan` and `atan2`, chosen in M0 ([Numbers](#numbers)).
14. The segment-count rule ([Tessellation](#tessellation)).
15. A conformance case for each metered limit ([Resource limits](#resource-limits), [ADR 0013](adr/0013-conformance-and-second-implementation.md)).
16. Every limit value is a placeholder: intake to evaluation frozen in M0, kernel weights and watchdog values in M1a ([Resource limits](#resource-limits)).
17. Example digests are illustrative: the example tool does not conform ([Annex B](#annex-b-observations-about-other-implementations-informative)).
18. Migration format: `migrations`, `rename`, and package migrations `renameRow` and `removeRow → mapTo` ([Enums](#enums), [Tables and data packages](#tables-and-data-packages)).
19. `language` values after `ifcx-param/1.3` ([Definition documents](#definition-documents)).
20. Record `tolerance`: meaning, unit and who sets it; how geometry is compared within a tolerance ([IFCX carrier](#ifcx-carrier), [Error model](#error-model)).
21. Record `evaluator` string format ([IFCX carrier](#ifcx-carrier)).
22. Per-op cost weights for the static cost bound ([Resource limits](#resource-limits)).
23. Format and location of the locally provisioned pin list, whether a definition embedded in the file counts as provisioned, and the index that will carry yanks ([Evaluation and errors](#evaluation-and-errors), [ADR 0011](adr/0011-versioning-distribution-and-resolution.md)).
24. `ui` members beyond `enabled` and `visible` ([Inputs](#inputs)).
25. What merging two representation entries with one identifier and view means ([Representations](#representations)).
26. When a `repeat` key counts as built from the index alone ([`repeat`](#repeat)).
27. `licence` and `outputGrant` values, defined only in [ADR 0018](adr/0018-licence-and-output-grant.md) ([Definition documents](#definition-documents)).
28. The 2D carrier for several styled curves per child ([View cut and authored 2D](#view-cut-and-authored-2d)).
29. Enumeration membership tables for `ifc` values per target schema ([Properties and IFC attributes](#properties-and-ifc-attributes)).
30. The mesh rules are placeholders taken from the example tools: point rounding, point and triangle order per op, concatenation without union, the revolve direction and mirrored winding, pending M0. Cases the text does not cover: a circle in a plane that does not contain object +x (a tilted extrusion), the seam of a full-turn revolve, the order of arithmetic in a transform whose axes are not object axes, and which two indices a mirrored triangle swaps ([Meshes](#meshes)).
31. The join seam, the material partition of a layered body and branch-to-interior joins ([Part 3](#part-3-v12-and-v13-design-direction)).
32. The rows marked draft in the [export mapping](export-ifc4.md), including GlobalIds for entities with no IFCX node and the model view a file with openings declares ([Generated identity](#generated-identity)).
33. Where a shared `use` child, which has no type node, stores its definition's `ifc.type` ([Properties and IFC attributes](#properties-and-ifc-attributes)).
34. The choices in steps 2, 6 and 7 of [Expanding a type node](#expanding-a-type-node) are provisional.
35. Whether frame normalisation and the orthogonality test are exact or within a tolerance ([Representations](#representations)).
36. The exact JSON of every core schema descriptor, `ifcxparam::stale`'s included, and one
    published file holding them; the exact JSON of a generated schema descriptor, and whether an
    inline schema "differs" from the regenerated one byte for byte or structurally; the example
    files carry illustrative copies ([IFCX carrier](#ifcx-carrier)).
37. Named, not yet specified. These constructs of releases after 1.0 are named in this sketch or the ADRs but have no row, so no release allows them, or a row whose members are only named, so a document using them loads but their meaning is not fixed: `fill` and `textAnchor` and their members; an optional derived `section` and whether it is an op; what the members of `sweep`, `sweepLayers` and `polyline3` mean, and the members of path, layer set, profile set and join records; the member kind of a `use` op's `context`; the signatures of `range`, `map` and the path functions; a lambda as a lambda's body; field paths on names other than contexts (a `layerSet` input, a lambda variable, a list element, all read by the wall draft); `layerSet` and `profileSet` as types of derived values and columns; `point`, `vector`, `frame`, `list` and `record` as declared types; what the representation identifiers `FootPrint`, `Annotation` and `Axis` hold; the release that lifts the upright-only hosted placement ([Hosts and cutting](#hosts-and-cutting)); and how the carrier's release rule applies where no record gives a `language`: a plain host, and a project node's `bakeProfile.cutHeight` in a file that mixes releases ([Release](#definition-documents), [IFCX carrier](#ifcx-carrier)).
38. Whether the [step test](#inputs) keeps its tie rule, taken from the example tools, for (v − base) / step exactly midway between two integers ([Inputs](#inputs), [Evaluation and errors](#evaluation-and-errors) step 4).
39. What the members of the 1.1 2D ops mean: `from`, `to`, `center`, `radius`, `start`, `end`, `points`, `closed` ([Ops](#ops), [View cut and authored 2D](#view-cut-and-authored-2d)).
40. The window's hinge convention against IFC handing and EN 12519 ([Annex B](#annex-b-observations-about-other-implementations-informative)).
41. When a writer clears `ifcxparam::stale` after a successful rebake, and the format of its `reason` ([IFCX carrier](#ifcx-carrier)).
42. Closed value sets for port `domain`, `flow` and `system` and for `keyKind`, and the consequence of another value ([Ports](#ports), [`repeat`](#repeat)).
43. The shape of a table's `columns` and how an `input` column names its input ([Tables and data packages](#tables-and-data-packages)).
44. Values of `frameConvention` other than `etim-mc`, and their consequence ([Frame convention](#frame-convention)).
45. Whether `label` and `description` outside the locations [Hashes](#hashes) lists (on ops, representation entries, envelopes, anchors, ports, derived values, checks, datums, context declarations, tables, `interface`, interface outputs, `ifc`, and an enum member's `description`) are metadata; today they enter the evaluation digest ([Member kinds](#member-kinds), [Hashes](#hashes)).
46. Id patterns for derived values, tables, enums, checks, ports, envelopes, anchors, datums, contexts and table rows, which must keep the elbow's `DN` enum and the basin's `B600` row valid, and whether a `repeat` index may equal an enclosing repeat's ([Definition documents](#definition-documents), [Lowering](#lowering)).
47. A solid whose `material` is not a bare input reference and whose op has no `part`, a solid without `material`, and a representation that mixes split and unsplit solids ([IFCX carrier](#ifcx-carrier)).
48. The key of a nested lookup package in `dependencies.packages` and in `sourceHash` `packages`: how the use site prefixes the table name ([Hashes](#hashes)).
49. What a file without `ifcxparam::bakeProfile` means; the example verifier rejects it ([IFCX carrier](#ifcx-carrier)).
50. Who runs flex cases and when, including those of definitions a file pins but does not embed ([Flex cases](#flex-cases)).
51. Supplied meshes: whether a mesh digest must be on the locally provisioned pin list; whether a data package can carry mesh bytes; the status of an instance whose mesh digest is computed in step 6 and found unresolved, since `not evaluable` means never evaluated; whether a supplied mesh must be closed, and whether it carries normals or more than one material; what `mirror` (1.1) does to one; how the export mapping writes one; the exact schema of the mesh object; which cases of a supplied mesh reaching a `difference` operand through a `use` (with `ref` or `slot`, shared or not, in a branch taken or not, inside the effective profile or not, which today decides whether step 7 sees it) should be load errors rather than the step 7 evaluation error, and for those, which representations count and what an unresolved or unloadable child means; whether a host cut (1.1) may subtract from a body that holds a supplied mesh; and what a shared `use` means as a `difference` operand at all ([Supplied meshes](#supplied-meshes)).
52. What failing a node means to a reader or evaluator (the node skipped, shown baked only, or the file rejected), and what an evaluator does with an instance whose node breaks a carrier rule found during evaluation: a slot value of another class or lacking a required input or port, a slot value that sets an input the `use` binds ([Error kinds](#error-kinds), [Steps](#steps), [`use` and slots](#use-and-slots)).
53. Which operands are geometry arguments, so that an error reaching them stops evaluation (`when`, the op member `material`, an op's `at`, `part`), whether an error that reaches only `ui.enabled` or `ui.visible` fails the instance, and whether an error that reaches only an envelope fails the instance when the effective profile leaves out `Clearance` ([Error model](#error-model)).
54. How frames compose beyond the window's case: a `group` whose `at` has axes, a profile op's own `at` inside an `extrude` or `revolve`, a `use` op's `at` over the ops of a child that is not shared, and a `repeat` body ([Representations](#representations)).
55. Flex cases: the form of `expect.properties`, and which bake profile a case evaluates under ([Flex cases](#flex-cases); see item 53).
56. Baked child names that collide: a `Clearance` representation entry beside envelopes, and a part named like an envelope (`Clearance.material` against an envelope `material`) ([IFCX carrier](#ifcx-carrier)).
57. With no boolean mesh rule, two kernels can disagree on whether a boolean fails, and so on whether an instance fails and on a flex `geometry: "none"` ([Steps](#steps), item 30).
58. The types of a `repeat`'s `count` (an integer), `max` (an integer literal) and `key` (a string), and whether a value of another type is a load or an evaluation error ([`repeat`](#repeat)).
59. What a cycle in `use` value bindings is, given that `values` binds in the parent scope ([Steps](#steps), [`use` and slots](#use-and-slots)).
60. What `lookup` returns for a `null` cell in the column it reads ([Tables and data packages](#tables-and-data-packages)).
61. Whether `sourceHash` `context` holds the contexts and fields evaluation reads, or every one an expression names, untaken branches included ([Hashes](#hashes)).
62. Void overshoot: [ADR 0004](adr/0004-numeric-determinism.md) and [ADR 0013](adr/0013-conformance-and-second-implementation.md) propose that from v1.1 a void overshoots its host by at least 1 mm per face that would otherwise be coplanar with a host face; the rule and its consequence are not in this sketch ([Hosts and cutting](#hosts-and-cutting)).
63. Whether `ifc.type` may read an instance-scoped input through a datum; the rule names only direct reads and reads through derived values ([Properties and IFC attributes](#properties-and-ifc-attributes), [Datums](#datums)).
64. Instance evaluation order is not fixed, so which instances are pending after a per-file limit is not fixed either; whether generated children count towards the per-file instance limit; and what a flex case interrupted by a per-file limit reports ([Resource limits](#resource-limits), [Flex cases](#flex-cases)).
65. Value types for a dimensionless number and for the dimensions the unit table offers beyond the declarable types (`Pa`, `bar`, `s`, `l/s`), and a typed literal for a dimensionless value; today none can be declared or written in `expect.derived` ([Values, types and units](#values-types-and-units), [Units](#units)).
66. The `<parent path>` text form and the order of op ids and keys in the identity preimage when repeats and non-shared uses nest more than one level; the example tools handle one level only ([Generated identity](#generated-identity)).
67. Whether a hollow profile's `wall` of zero or below is an evaluation error; only its upper bound is stated ([Ops](#ops)).
68. Whether a v1.1 definition declares a void beside a `cutOut` envelope or instead of it ([Envelopes](#envelopes)).
69. Accessories: an accessory selected by an instance-scoped input or an enum member, an article number or GTIN that differs per row, and how the [export mapping](export-ifc4.md#catalog-fields) writes `accessories` ([Tables and data packages](#tables-and-data-packages)).
70. Cable port fields: the alignment of `voltage`, `phases` and `crossSection` with ETIM features (unverified), whether `voltage` means AC RMS or allows DC, an upper bound for `phases`, the export of each field, and a declarable `voltage` value type, so that an input can carry a voltage ([Ports](#ports), item 65).
71. How a reader without an evaluator detects a bake profile change that arrives in another layer, and how a writer flags objects in layers it has no write authority over after changing the profile, since `inputsHash` does not cover the profile ([Hashes](#hashes)).
