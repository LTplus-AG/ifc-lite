---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Typed expression language with units, load-time cost checks and geometric types

**Release:** v1.0. The release of each type and builtin is in the Release columns of the spec
sketch's [value-type](../spec-sketch.md#values-types-and-units) and
[Builtins](../spec-sketch.md#builtins) tables; `path` and the path functions are v1.2.


## Context and Problem Statement

Formulas drive derived values, checks, geometry arguments and visibility. Revit's formula
language lacks strings, lists, `<=` and safe units, and authors write "multiply by 1 mm" to
coerce units ([01](../research/01-revit-families.md)). JSONLogic and JSONata are defined by
their JS reference implementations and drift between ports
([07](../research/07-ecosystem-runtime.md)). IFCX has no units yet
([05](../research/05-ifcx-ifc-parametrics.md)). Hinge sides, handing, pipe elbows and
railing posts need rotation, frames and mirroring as well as translation.

## Decision Drivers

* Specifiable precisely, implementable twice.
* Load-time checks reject cycles and evaluation beyond the cost model.
* Familiar to people who write Revit or Excel formulas.
* Unit errors fail at load, not on site.

## Considered Options

* New language with CEL-like semantics, a canonical JSON AST, formula-style text, dimensioned
  quantities and geometric value types
* CEL as-is
* JSONLogic or JSONata
* Revit formula grammar with lengths stored in metres and units as display metadata

## Decision Outcome

Chosen option: "CEL-like semantics, canonical JSON AST, units and geometric types in the type
system". Types: boolean, integer, quantity, string, enum, list, record, `point`, `vector`, `frame`
and `path`; a quantity input or value is typed by its kind (`length`, `angle`, `area`, `power` and
the others in the [value-type table](../spec-sketch.md#values-types-and-units)). `point`, `vector`,
`frame`, `list` and `record` are types of expressions only: no input, derived value or column
declares one, and whether a later release allows that is
[pending](../spec-sketch.md#annex-c-open-items). No user-defined functions (lambdas, v1.2, appear
only as [`map` arguments](../spec-sketch.md#builtins); `=>` is the one right-associative operator),
no recursion, no unbounded loops; list operations take a declared maximum
length. `derived` expressions form a DAG; cycles are a load error.

* **Two forms** ([spec sketch](../spec-sketch.md#expression-forms)). In `form: "source"`
  a string beginning with `=` in an expression position is text in the normative grammar.
  In `form: "canonical"`, used for publishing, pins and every digest, an expression position
  holds an AST node (`{op, args}`) or an object of a shape the sketch's
  [member kinds](../spec-sketch.md#member-kinds) allow there (a frame, a mirror plane), never
  text or a typed literal; typed literals appear only in literal-only members. Tools lower source to canonical by fixed rules
  ([lowering](../spec-sketch.md#lowering)): a literal becomes `lit` with its SI double and
  dimension, unary minus on a literal folds into it, enum members (`DN.dn25`) become typed `lit`,
  input, derived and table names, a `repeat` index and `handedness` become `ref` (context and
  datum names too from v1.1), a field path is allowed only on a context name, a JSON
  array or `[a, b]` becomes one `list` node, and unit
  names follow [lowering rule 6](../spec-sketch.md#lowering).
* **Units** ([unit table](../spec-sketch.md#units)). A quantity has integer exponents over
  the SI base units plus a separate angle base, the radian. `sqrt` needs even exponents.
  Affine units are banned; temperature differences only. A literal's value is the binary64
  nearest the exact `decimal × factor` for rational factors (`mm`, `in`, `ft`); a `deg`
  literal is `double(decimal) × 0.017453292519943295`, one multiplication. IFCX stores SI
  numbers, angles in radians.
* **Errors.** An error propagates strictly; `if`, `switch` (1.1), `&&` and `||` evaluate lazily,
  left to right. When an error in a derived value takes effect is in the
  [error model](../spec-sketch.md#error-model).
* **Numbers.** Integers are 53-bit; overflow is an error. `/` subtracts dimension
  exponents: a quantity divided by a dimensionless value keeps its dimension (`depth / 4` is
  a length, `angle / 2` an angle), and a quotient whose exponents cancel is dimensionless.
  `div` floors. Every result normalises `-0` to `+0`. `==` is exact;
  `approx(a, b, tol)` is the tolerant form. Enum members are unordered
  ([typing](../spec-sketch.md#typing)).
* **Functions.** A fixed builtin set, listed with arity and types in the
  [spec sketch](../spec-sketch.md#builtins), each with its release; a call to any other name is
  a load error.
  `pow` takes an integer literal exponent within a load limit, with a fixed multiplication order;
  `format` has a pinned pattern grammar and rounds half to even.
* **Frames** (v1.0 for `at`; `mirror` v1.1). `at` is a rigid frame: `origin` (three lengths; two for a 2D op, v1.1), `axis`
  (local z) and `refDirection` (local x), each three dimensionless numbers, or (v1.3, the stair
  draft's pitch frame) `origin` plus `rotate`. A zero-length `axis` or `refDirection`, or the two
  not orthogonal, is an evaluation error ([ops](../spec-sketch.md#ops)).
  `mirror` is an op; its output keeps outward normals and placements keep determinant +1. Mirroring
  a `use` passes the reserved context `handedness: mirrored`.
* **Cost.** The static cost bound and runtime counters are in
  [0017](0017-resource-limits.md).

The v1.0 builtin signatures, golden vectors, the text grammar and the full unit table are M0
deliverables; the signatures of the five 1.1 builtins (`switch`, `len`, `at`, `sum`, `flatten`)
are M2.

### Consequences

* Cycles and cost-model violations are rejected before evaluation.
* Diffs, hashes and conformance cases use the AST while people write text.
* ETIM MC values in mm and inch map without conversion code in definitions.
* It is a new language: we own its spec, parser and suite. CEL's spec is the
  starting text.
* `sin(180 deg)` is about 1.2e-16, not 0; exact quarter turns are not promised.
* Mirrored components cannot share a mapped representation with unmirrored
  ones; they bake their own body.
