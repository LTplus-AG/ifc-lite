# Example tools

Scripts that generate and check the [examples](../README.md). They implement the
[spec sketch](../../spec-sketch.md) only as far as the examples need: a provisional lowering,
a small scalar evaluator using JavaScript's `Math`, and an illustrative mesh bake. They are not
the reference evaluator. Licence: MPL-2.0, as the rest of the repository.

They live under `docs/` so the examples folder can be copied and run on its own. For that
reason they sit outside the repository's module-size and test-wiring gates, and CI does not run
them.

| File | Purpose |
|---|---|
| `lib.mjs` | RFC 8785 canonical JSON, SHA-256, UUIDv5, lowering by position with the load rules below, evaluation projections, hashes, the scalar evaluator (with context, datums and the v1.0 builtins), flex cases, ports, mesh helpers. |
| `build.mjs` | Lowers every source definition with the [lowering rules](../../spec-sketch.md#lowering), writes the canonical packages and handle, bakes meshes, writes both IFCX files. |
| `verify.mjs` | Recomputes every digest, path and hash in one IFCX file from that file alone. Exits 1 on any failure. |
| `selftest.mjs` | Applies 44 mutations to `catalog-products.ifcx` and 5 to `casement-in-wall.ifcx` and runs 59 direct lowering, evaluator and verifier cases; each must be caught or correctly ignored. Exits 1 on any disagreement. |
| `check-bsi.mts` | Reference validator, single-file load with schema validation on (`LoadIfcxFile(file, true, true)`), nothing fetched. Exits 1 on any validator error. |
| `check-bsi-federate.mts` | Reference `Federate` of two files in both orders, each loaded with schema validation on. Exits 1 if either order fails. |
| `check-ifclite.mjs` | ifc-lite `parseIfcx`: entities, `DefinesByType` links, meshes. |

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

### Load rules in `lib.mjs`

Lowering rejects, besides the expression rules: an id outside the id grammar, a `version`
that is not Semantic Versioning 2.0.0, a URI member that is not an absolute `https` URI, an
unknown member of an input, port, envelope, check, derived value, enum member, flex case or
classification entry, an unknown input type, a schedulable input without `uri`, an enum
member id outside the id grammar, a port without `size` outside `CABLE`, an envelope other
than a `block`, a field read from an input, derived value, table or enum, a `lookup` on a
catalog or undeclared table, a `pow` exponent above 16, a document nested deeper than 600, and
an `ifc` attribute outside a small per-class allowlist or a literal enumeration value that is
not an enumeration name. The allowlist covers the example classes only. A flex case's
`error` takes `range`, `step` or `evaluation` (an error reaching a port or property), stand-ins
for the M0 error codes.

### What `verify.mjs` checks

It first rejects a file with a duplicate member name anywhere. It then recomputes, with the
preimages in the [sketch](../../spec-sketch.md#hashes): embedded document paths and project
child names, canonical form and identity fields, and that each embedded document passes the
load rules above unchanged (lowering is a fixed point on it); lookup packages
resolved and their digests in `dependencies.packages` and `sourceHash`; flex cases of every
embedded definition, with the context each case states; every baked node's `outputDigest`,
content path and non-empty mesh; baked child edges against each record's `outputDigest` map,
in both directions; a derived record on every pinned node except type nodes (a `*Type` edge
target, or marked by a `*Type` class, a row or catalog fields) and failed first evaluations (no
record, no baked children); a baked node no record lists is reported as a note, not a
failure, since it may await compaction;
`inputsHash` and `sourceHash`; derived record members by role (occurrence or generated child,
plain host); the plain wall's `cuts`, `baseKnown` and `BodyBase`; pinned `id@version`;
properties, the whole port map and, under `Clearance`, envelope meshes, evaluated with the
record's `context`; classification and catalog fields present exactly when the source
supplies them, and no other catalog field; `TypeName` equal to the row id; no
`ifclite::param::` key outside the core keys and the value, slot and bind prefixes; value,
slot and bind keys naming declared inputs of the pinned definition; `property` targets; row
input values only under `mustMatchRow`; baked meshes with finite 3D points and triangle
indices within the points; no `usd::` attribute on a node a baked node inherits; generated
children: exactly the names the definition's `use` and `element` ops produce (a repeat's keys
evaluated), keys in the key grammar, each pinning its `use`'s `ref` or slot value, and their
paths. A malformed file gives failed checks and exit 1, not a crash.

### What `verify.mjs` does not check

- That classification, catalog fields or port codes are true of the product. It checks only
  that they match the definition and the pinned package row.
- Layer composition. It reads one layer and composes over one `*Type` edge; it does not apply
  attribute layers, masks or deletions, so it cannot show that an inherited change leaves a
  baked digest fixed.
- Body meshes against the definition. It checks their digests, paths and that they are not
  empty; only `Clearance` boxes are re-evaluated.
- That a record's `context` matches its host. Re-evaluation uses the context the record states.
- Flex cases of the v1.2 and v1.3 drafts, which are not embedded in either file and use
  functions the small evaluator lacks (`sum`, `map`, `length`).
- That inline generated schemas match the definitions.
- Typing: dimensions, enum types and boolean conditions. The evaluator carries no
  dimensions, so `length < angle`, `A.x == B.x` and `if(1, …)` pass. An integer result is
  range-checked only where literals and declared input and derived types show it is one.
- Load rules beyond those listed above: the input and op id grammar (including NFC and
  `true`/`false`), the shared namespace and its duplicates, op-id uniqueness, cycles,
  duplicate lookup key tuples, the AST depth cap, the arity of builtins whose signature is
  pending, closed member lists of ops, and expression text left in an unevaluated member of a
  canonical document.
- Enumeration membership of `ifc` values against the IFC schema, and values computed by an
  expression there.
- The document's literal-only `flex` and `migrations` and its structural identity members:
  lowering keeps an AST node or expression text there.
- Value rules on stored values: ranges, steps, enum membership of value keys, that only
  optional inputs lack a default, and instance overrides of type-scoped inputs (composition
  lets the occurrence win). Flex cases check ranges and length steps; angle steps are not
  checked.
- Strings: encoding for export or display, lone surrogates outside embedded documents, bidi
  controls. Two project nodes, two documents with one `id@version`, and the content of
  `ifclite::param::stale` and of slot `values`.
- Nested use sites (child names with `~`): no example has one.
- The values of record stamp fields `evaluator`, `language` and `tolerance`, and that the
  `*Type` edge name matches the class.
- `Clearance` visibility, part material edges, and that generated children carry every
  resolved input.
- Catalog field rules: `manufacturer` and `uri` absent on both sides pass; `status` values and
  `successor` rows are not checked.

### What `selftest.mjs` mutates

Mutations of `catalog-products.ifcx`: edited cells, repins, a stale copied field, removed
digests and documents, invented or removed classification, `mustMatchRow` on and off, a bake
profile without `Clearance`, removed derived records, a baked node no record lists (a note,
not a failure), a failed
first evaluation (ignored), a type row with no occurrences (still checked as a type),
malformed files (no bake profile, no project node, an embedded document that is not JSON, no
`data`), a `TypeName` other than the row, an extra catalog field, an unknown
`ifclite::param::` key, an extra record member, an unpinned node posing as a plain host, a
non-`https` `uri`, a version outside Semantic Versioning, `GlobalId` in `ifc.occurrence`, STEP
syntax in an enumeration value, usd attributes on an inherited material node, invalid mesh
indices and points (rebaked), and value keys for undeclared inputs and foreign definitions
(restamped). Mutations of `casement-in-wall.ifcx`, restamped: a key with `/`, a third handle,
a handle pinned to the window, a plain host without `cuts`, and the unchanged file. Direct
cases: the builtins `mod`, `div`, `roundTo`, `approx`, `sqrt`, `pow`, `atan2`, `concat` and
`format`, an exact step test, `nearest` and `range` lookups, the load rules above, the
document depth cap, the units `kW`, `K`, `bar` and `l/s`, port `when`, `code` and cable
`size`, bare `handedness`, a property's `displayUnit`, flex `error`, `ports` and
`properties`, duplicate member names, and unset reads, `isSet`, defaults, an optional port field, the handle's
references, lowering by position rather than member name, literal-only fields (AST nodes
rejected, strings kept), text fields kept as written, structural members of a nested op and a
port, expression text in a structural member at any depth and in input and table members
(rejected), op members outside the structural list lowered as expressions, objects in an
expression position (rejected except frames, `rotate` and a mirror plane), cases and voids as
op lists and an envelope and a profile as one op, identifiers for names, fields and lambda
variables, right-associative `=>`, a JSON array and `[a, b]` as one `list` node, unknown function names
(rejected), the numeral grammar and minus folding, unit and builtin names as names, arity and
literal-only arguments at load, unordered enums, integer overflow, an erroring check, NFC
strings and `get` after parentheses, derived values evaluated on demand, variadic `max` and `min`, null and scalar context,
a generated child edge that is not a path, importing `verify.mjs` from stdin, the quantity
literal grammar and unit names, JSON numbers, context field paths, `geometry: none` in both
directions, `Object.prototype` member names as names, inputs, tables, context and rows, only
evaluation errors failing a check (tool limits propagate, an error fails a flex case),
integer results of `min`, `max`, `abs`, `if`, `floor`, `ceil` and `round`, NFC in
literal-only, structural and canonical strings, context declarations as structural,
canonical `lit` shapes, calls limited to builtins, the whitespace set, and the window and
door flex cases.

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
