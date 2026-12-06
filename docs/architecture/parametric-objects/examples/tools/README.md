# Example tools

Scripts that generate and check the [examples](../README.md). They implement the
[spec sketch](../../spec-sketch.md) only as far as the examples need: a provisional lowering,
the example evaluator (a small scalar one using JavaScript's `Math`), and an illustrative mesh
bake. They are not a conforming evaluator, and none exists yet. Licence: MPL-2.0, as the rest of the repository.

They live under `docs/` so the examples folder can be copied and run on its own. For that
reason they sit outside the repository's module-size and test-wiring gates, and CI does not run
them.

| File | Purpose |
|---|---|
| `canon.mjs` | RFC 8785 canonical JSON, SHA-256, UUIDv5, `definitionKey`, IFC GlobalId. |
| `units.mjs` | Unit table, value-type table (dimension, IFCX dataType and quantity kind), exact decimal and quantity conversion. |
| `lower.mjs` | Tokenizer and parser, lowering by position, the load rules below. |
| `records.mjs` | Evaluation projections, hash preimages, baked nodes, the ifcx-param key table. |
| `evaluate.mjs` | The example evaluator: scalars, context, datums and the v1.0 builtins, flex cases, ports. It does not expand a `use`, so it runs the root definition's checks only and does not test the values a `use` binds against the nested input's range and step. It evaluates derived values by recursion, so a chain of several thousand derived values loads but overflows the stack when evaluated. |
| `mesh.mjs` | Illustrative mesh helpers and envelope boxes, as the sketch's [Meshes](../../spec-sketch.md#meshes) section describes them. |
| `lib.mjs` | Re-exports the six files above; the scripts import from it. |
| `build.mjs` | Lowers every source definition with the [lowering rules](../../spec-sketch.md#lowering), writes the canonical packages and handle, bakes meshes, writes both IFCX files. |
| `verify.mjs` | Recomputes every digest, path and hash in one IFCX file from that file alone. Exits 1 on any failure. |
| `selftest.mjs` | Mutation cases on both IFCX files and direct lowering, example evaluator and verifier cases, each named in the file; each must be caught or correctly ignored. Exits 1 on any disagreement. |
| `check-bsi.mts` | Reference validator, single-file load with schema validation on (`LoadIfcxFile(file, true, true)`), nothing fetched. Exits 1 on any validator error. |
| `check-bsi-federate.mts` | Reference `Federate` of two files in both orders, each loaded with schema validation on. Exits 1 if either order fails. |
| `check-ifclite.mjs` | `parseIfcx` of ifc-lite (an open-source IFC toolkit): entities, `DefinesByType` links, meshes. |

## Usage

Node 22 or later. The scripts work in a standalone copy of `examples/`. Run every command
from `examples/`. External inputs (stock schemas, the build log, the reference validator
checkout) go in a directory outside the repository, here `$EXT`.

```sh
EXT=${EXT:-$HOME/.cache/ifcx-param}
# Stock schemas, fetched once. Expected SHA-256:
#   ifc@v5a.ifcx  7ada4aea92eefd97e1bc0e4f18bc280ec869cfe7a443250da8f0e4b429cf047a
#   prop@v5a.ifcx 5bd444faf1b515b20f441b4293bdcc9874a888618017d3822d94b15a794d96c2
#   usd@v1.ifcx   ec9d50cd00e20c8b7fefd0eca1ca0246d2153c93739f6b4e62721f775e58b3cc
mkdir -p "$EXT/schemas"
curl -fsSL -o "$EXT/schemas/ifc@v5a.ifcx" https://ifcx.dev/@standards.buildingsmart.org/ifc/core/ifc@v5a.ifcx
curl -fsSL -o "$EXT/schemas/prop@v5a.ifcx" https://ifcx.dev/@standards.buildingsmart.org/ifc/core/prop@v5a.ifcx
curl -fsSL -o "$EXT/schemas/usd@v1.ifcx" https://ifcx.dev/@openusd.org/usd@v1.ifcx
shasum -a 256 "$EXT"/schemas/*.ifcx

# Generation: rewrites the canonical documents, the patched pins and both IFCX files in place.
# The stock schemas are copied inline; the files carry no imports.
node tools/build.mjs . "$EXT/schemas" "$EXT/build.log"

# Offline recomputation and mutation tests.
node tools/verify.mjs catalog-products.ifcx
node tools/verify.mjs casement-in-wall.ifcx
node tools/selftest.mjs .
```

### Load rules in `lower.mjs`

Lowering rejects, besides the expression rules: an id outside the id grammar, a `version` that is
not Semantic Versioning 2.0.0, a URI member that is not an absolute `https` URI, an unknown member
of an input, port, envelope, check, derived value, anchor, interface output, enum member, inline
table, flex case or classification entry (`label` and `description` are allowed on each but a
classification entry), in a document that declares a `language` a `language` this loader does
not implement, reported first, then an unknown document member, reported by name before any other
error, an AST node in `flex`, `migrations`, package `rows` and
inline table row cells, an enum member, a table's `label` or `description` or a free-text document
member (`label`, `description`, `disclaimer`, `manufacturer`, `classification`), an AST node or
expression text in `form`, `kind`, `id`, `version`, `language`, `class`, `uri`,
`frameConvention`, `licence`, `outputGrant`, `context` (but for a declaration's `label` and
`description`) or a package's `for`, `columns` and `keys`, expression text or an AST node in a
structural member of any part and an AST node in a literal-only one, after the sketch's
[Member kinds](../../spec-sketch.md#member-kinds) table, a `classification` that is not a list of
objects, a `flex` that is not a list, a flex case that is not an object, lacks `values` or `expect`,
or has a `context` that is not an object, a `context`, `inputs` or `tables` that is not a map, an
input or an input's `ui` that is not an object, a `use` op's `values` or a `properties` that is not
a map (keys `q` and `u`, or `enum` and `member`, are ids there), a table that is not an object, a
context declaration that is not an object with exactly one of `from` and `kind`, a declared
context named `handedness`, an unknown input type, a derived value, interface output, or `lookup` or `property` column whose
`type` is not a value type, a `step` of zero or below, a `default`, `range` bound or `step` that is
not a literal of the input's type, a `range` that is not two bounds or whose first bound is greater
than its second, a `default` outside its range or off its step, a `range` or `step` on an input
that is neither a quantity nor an integer, an angle whose `range` and `step` mix `deg` with another
unit, a schedulable input without `uri`, an enum member id outside the id grammar, a port without
`size` outside `CABLE`, an envelope other than a `block`, a field read from a datum, a table, an
enum, a derived value, `handedness`, a `repeat` index in its repeat's `key` and `body`, or an input
of any type but `layerSet` and `profileSet` (pending; a lambda variable is pending and shadows these
names), a `lookup` on a catalog or undeclared table, a `pow` exponent above 16, a
document nested deeper than 600, and an `ifc` attribute outside a small per-class allowlist or a
literal enumeration value that is not an enumeration name. The allowlist covers the example classes
only. It also rejects an input or op id outside the id grammar, a duplicate op id, a name declared
twice in the shared namespace or one named `handedness`, `true` or `false`, a `repeat` index equal
to a shared name or `handedness`, an input without a default that is not optional, a `use` or
`element` without `id`, a `use` without exactly one of `ref` and `slot`, a keyless `repeat` whose
body holds a `use` or `element`, a cycle among derived values and datums or among op `of` references, an
`ifc.type` that reads an instance-scoped input or a context, directly or through derived values and datums, a
lambda anywhere but as a direct argument of `map` or as a lambda's body (pending), a parenthesised lambda
variable (which shadows an enum name in its body), an object key that is not NFC, an expression deeper than 256 nodes, expression text or a
literal in an expression position of a document whose `form` is `canonical`, and, on an inline
table or a package, two rows with one key tuple (rows with a `null` key cell take no part), a
`lookup` of a column that is not a `lookup` column, a key list whose length differs from `keys`,
and `nearest` or `range` without one numeric key column, or a key column that is not a `lookup`
column. It also rejects a `form` other than `source` and `canonical`, a `kind` other than
`definition` and `package`, a package in source form or without `for`, a `null` `licence` or
`outputGrant`, a `repeat` index that is not a name (`true` and `false` included), a `lit` holding
`null` or a dimension with a zero exponent, and a `lit` holding `{q, u}` in a canonical document. Lowering writes every enum member as an object and rejects one without an `id`. It rejects a
frame with a member other than `origin`, `axis`, `refDirection` and `rotate`, a `rotate` with a
member other than `axis` and `angle`, and a mirror plane that is not exactly one of `x`, `y`, `z`.

**Release check.** One table in `lower.mjs`, `SINCE`, holds the Release columns of the sketch's
tables ([Release](../../spec-sketch.md#definition-documents)): for each construct, the release that
first allows it. Its kinds are document and package members, `interface` and representation entry
members, representation identifiers, input types, ops and their members, builtins, frame, datum and context declaration
members, context sources, and the names a flex case's `context` binds, plus
three forms: a field path, a shared `use` in a repeat body and an `element` in a repeat body at any
depth, whose releases are in the field-path row of [Builtins](../../spec-sketch.md#builtins) and
the `repeat` row of [Ops](../../spec-sketch.md#ops). In a document that declares a `language`, a `language` other than
`ifcx-param/1.0` to `ifcx-param/1.3` is a load error, and so is a construct with no row or one of a
later release than the declared one, so every member list is closed in every release. A document
that declares a later release than its constructs need gets a lint warning, which `lower()`
returns beside the document. A document with no `language` gets no release check. `verify.mjs`
keeps the releases of derived record members in its own short table, `RECORD_SINCE`, and applies
the same comparison.

The tools do not implement the `mesh` op, `cutOut` envelopes, `allowed` and `steps`, catalog
`accessories` or the cable port fields; lowering rejects each of them.

Lowering does not check: a missing `form`, `kind`, `id` or `version`, since the self-test lowers
document fragments; a package without `columns` or `rows`; the shape of a non-null `default` of a
material, slot or later-release input; the member list and `role` of a table or package column, or that
`rows` and `columns` are maps; that a
derived value, check or interface output has `expr`, an anchor `point`, or a datum one of its
defining pairs; a missing `language`; that a document declares no later release than the loader
implements (the tools implement 1.3); undeclared names, a `repeat` index read outside its `key`
and `body` included; typing: dimensions, operand and argument types, unified `if` branches,
boolean checks, `when`, `ui.enabled` and `ui.visible`, and the dimensions and lengths of frame and
profile lists, in untaken branches too; cycles through `use` value bindings or
across documents; a `switch` case key that is not a member of the enum it switches on; `status`,
`validFrom`, `validTo` and `successor` cells; that a data package has `licence` and
`outputGrant`; the cap of 100,000 AST nodes per definition; the lookup rules on a table held in a package the definition
pins; byte rules, which belong to intake before `lower()` sees a parsed value: duplicate member
names (see `verify.mjs`), canonical bytes and the document digest; that a `use` op's `values` or
a `properties` keyed exactly
`op` and `args` is an id map, which it reads as an AST node and rejects. A flex case's `error`
takes `range`, `step` or `evaluation` (an error reaching a port or property), stand-ins for the M0
error codes. Its `geometry: "none"` holds after any of them and after a failed `error` check;
any other `geometry` value fails the case. After a rejected value no derived value or check is
computed, so a case that expects a non-empty `derived` or `checks` map then fails.
After any such error no port or property is written, so a case that expects anything but an
absent or empty map for `ports` or `properties` then fails, and none is compared. An expected
`derived`, `checks` or `properties` that is not a map fails the case once, and its keys are not
read. Anything else
thrown while running a case (a builtin the example evaluator lacks, a malformed expected value or
document) is a tool error: the case then reports only its tool errors, each with the check, port,
property or derived value where it happened, or `case` when it is none of these, and compares
nothing else.

### What `verify.mjs` checks

It first rejects a file that is not JSON, then one with a duplicate member name anywhere. It then
recomputes, with the preimages in the [sketch](../../spec-sketch.md#hashes): embedded document
paths and project child names, canonical form and identity fields, and that each embedded document
passes the load rules above unchanged (lowering is a fixed point on it); lookup packages resolved
and their digests in `dependencies.packages` and `sourceHash`; flex cases of every embedded
definition, with the context each case states; every baked node's `outputDigest`, content path and
non-empty mesh; baked child edges against each record's `outputDigest` map, in both directions;
baked child names within the effective bake profile (`Void` allowed); a
derived record on every pinned node except type nodes (a `*Type` edge target, or marked by a
`*Type` class, a row or catalog fields) and failed first evaluations (no record, no baked
children); a baked node no record lists is reported as a note, not a failure, since it may await
compaction; `inputsHash` and `sourceHash`; derived record members by role (occurrence or generated
child, parametric host with both `cuts` and `baseKnown`, plain host), with `outputs`, `cuts`
and `baseKnown` only in records of a definition after v1.0; a record `language` equal to its definition's and `ports`
present exactly when the definition declares ports; ranges and steps of the values an instance is
evaluated with; the plain wall's `cuts`, `baseKnown` and `BodyBase`; pinned `id@version`;
properties, the whole port map and, under `Clearance`, envelope meshes, evaluated with the record's
`context`; classification and catalog fields present exactly when the source supplies them, and no
other catalog field; `TypeName` equal to the row id; `ifcxparam::ifc` equal to the evaluated
`ifc.type` on type nodes and `ifc.occurrence` on instances, and absent where the definition
declares none; no `ifcxparam::` key outside the core keys and the value, slot and bind
prefixes; value and slot keys naming declared inputs, and bind keys naming declared contexts, of the
pinned definition, and no bind key on a type node; `property`
targets; row input values only under `mustMatchRow`; baked meshes with finite 3D points and
triangle indices within the points; no `usd::` attribute on a node a baked node inherits; generated
children: exactly the names the definition's `use` and `element` ops produce (a repeat's keys
evaluated), keys in the key grammar, each pinning its `use`'s `ref` or slot value, their paths, and
each generated child path used once.
A malformed file gives failed checks and exit 1, not a crash.

### What `verify.mjs` does not check

- That classification, catalog fields or port codes are true of the product. It checks only
  that they match the definition and the pinned package row.
- On a type node: the range and step of its values, and that a property sits on the type node
  or the occurrence as its scope requires.
- Layer composition. It reads one layer and composes over one `*Type` edge; it does not apply
  attribute layers, masks or deletions, so it cannot show that an inherited change leaves a
  baked digest fixed.
- Body meshes against the definition. It checks their digests, paths and that they are not
  empty; only `Clearance` boxes are re-evaluated.
- That a record's `context` matches its host. Re-evaluation uses the context the record states.
- The values in a record's `outputs` against the definition's `interface.outputs`.
- The identifiers a project's bake profile lists.
- Flex cases of the v1.2 and v1.3 drafts, which are not embedded in either file and use
  functions the example evaluator lacks (`sum`, `map`, `length`).
- That inline generated schemas match the definitions.
- Typing: dimensions, enum types and boolean conditions. The example evaluator carries no
  dimensions, so `length < angle`, `A.x == B.x` and `if(1, …)` pass. An integer result is
  range-checked only where literals and declared input and derived types show it is one.
- Load rules beyond those listed above: the arity of builtins whose signature is pending,
  undeclared names, typing, and the geometry validity rules listed after the sketch's
  [Ops](../../spec-sketch.md#ops) table.
- Enumeration membership of `ifc` values against the IFC schema.
- Value rules on stored values: enum membership of value keys and instance overrides of type-scoped inputs (composition lets the occurrence
  win). Ranges and steps are checked on instances and in flex cases; a value an occurrence inherits
  is reported on the occurrence, not on its type node.
- That an instance whose first evaluation failed carries the `failed` marker.
- Strings: encoding for export or display, lone surrogates outside embedded documents, bidi
  controls. Two project nodes, two documents with one `id@version`, and the content of
  `ifcxparam::stale` and of slot `values`.
- Nested use sites: it does not expand a non-shared `use`. A child named through one (`~` in
  the name) fails with "cannot resolve nested child name", and a non-shared `use` whose
  definition is not embedded or generates children fails with "cannot check generated
  children". No example has one.
- Generated children under a second `repeat`, or under an ancestor op with its own `when` or
  `cases`: such a shared `use` or `element` fails with "cannot check generated children of ...
  under a nested repeat or a conditional ancestor". No carrier has one.
- The values of record stamp fields `evaluator` and `tolerance`, and that the `*Type` edge name
  matches the class.
- `Clearance` visibility, part material edges, and that generated children carry every
  resolved input.
- Catalog field rules: a type node from a definition that lacks `manufacturer` or `uri` fails,
  as the spec sketch requires, and both must equal the definition's; `status` values and
  `successor` rows are not checked.

### Reference validator

Needs a checkout of buildingSMART/IFC5-development. The recorded run used commit 1a63082.
Nothing is fetched: the files have no imports.

```sh
git clone https://github.com/buildingSMART/IFC5-development "$EXT/IFC5-development"
git -C "$EXT/IFC5-development" checkout 1a63082
IFC5_DEV="$EXT/IFC5-development" npx --yes tsx tools/check-bsi.mts catalog-products.ifcx
IFC5_DEV="$EXT/IFC5-development" npx --yes tsx tools/check-bsi-federate.mts catalog-products.ifcx casement-in-wall.ifcx
```

To report more than the first error, `check-bsi.mts` drops the offending attribute and loads
again, at most 500 times. An error it cannot attribute, or whose attribute is already gone,
stops the loop, so no error is listed twice.

### ifc-lite parser

Needs a built `packages/ifcx` from an ifc-lite checkout (`pnpm install` and
`pnpm --filter @ifc-lite/ifcx build` at the repository root).

```sh
IFCX_DIST=<repo>/packages/ifcx/dist node tools/check-ifclite.mjs catalog-products.ifcx
```
