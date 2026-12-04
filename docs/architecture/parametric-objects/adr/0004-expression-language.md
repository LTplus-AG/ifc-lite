---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Typed, total expression language with a JSON AST

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review. The original decision was accepted
on 2026-12-04; amendments are listed at the end.

## Context and Problem Statement

Formulas drive derived values, checks, geometry arguments and visibility. Revit's
formula language lacks strings, lists, `<=` and safe units
([01](../research/01-revit-families.md)). JSONLogic and JSONata are defined by their JS
reference implementations and drift between ports
([07](../research/07-ecosystem-runtime.md)).

## Decision Drivers

* Specifiable precisely, implementable twice.
* Always terminates, with a cost bound known at load time.
* Familiar to people who write Revit or Excel formulas; readable by LLMs.

## Considered Options

* New language with CEL-like semantics, JSON AST canonical, formula-style text syntax
* CEL as-is
* JSONLogic or JSONata
* Revit formula grammar

## Decision Outcome

Chosen option: "CEL-like semantics, JSON AST canonical". Types: boolean, integer,
quantity (dimensioned, [0005](0005-units-in-type-system.md)), string, enum, list,
record, and the geometric types of [0025](0025-geometric-types-and-transforms.md). No
user-defined functions, no recursion, no unbounded loops, no general fold; list operations
take a declared maximum length. `derived` expressions form a DAG; cycles are a load error.

**Two forms** ([spec sketch](../spec-sketch.md#expression-forms)). Every document declares
`form: "source"` or `form: "canonical"`. In source form, a string beginning with `=` in an
expression-capable field is expression text in the normative text grammar; anything else is
a typed literal. In canonical form, used for publishing, pins and every digest, an
expression position holds an AST node (an object whose only members are `op` and `args`) or
a typed literal, never text. Literal-only fields are listed in the sketch; in `ui`, only
`enabled` and `visible` take expressions. Tools lower source to canonical. The text grammar
is an M0 deliverable.

**Error model.** An error value propagates strictly. `if`, `switch`, `&&` and `||`
evaluate lazily, left to right. The errors are listed in the
[spec sketch](../spec-sketch.md#evaluation-and-errors). An error reaching a geometry
argument, an output value or an `error` check stops geometry; the stored body is kept.

**Numbers.** Integers are 53-bit; overflow past ±(2^53 − 1) is an error. Integer `+ - *`
stay integer; `/` gives a dimensionless quantity. `div` floors, `mod(a, b) = a - b *
div(a, b)`. An integer mixed with a quantity promotes to a dimensionless quantity.
Quantity to integer only through `floor`, `ceil`, `round` of a dimensionless value. Every
result normalises `-0` to `+0`. `==` is exact; `approx(a, b, tol)` is the tolerant form.

**Strings and enums.** Unicode code points, NFC on input. Enums compare only with their own
type.

**Functions.** `if`, `switch(x, case, value, ...)`, `min`, `max`, `abs`, `floor`, `ceil`,
`round`, `roundTo(x, module)`, `sqrt`, `pow` (integer literal exponent), `sin`, `cos`,
`tan`, `atan2`, `concat`, `format(integer | quantity, pattern)`, `len`, `at(list, i)`,
`range(n, max)`, `map(list, x => expr, max)`, `sum`, `flatten`, `isBound(context)`,
`approx`, `lookup(table, keys, column, mode)` with modes `exact`, `nearest`, `range`, and
the path functions of [0025](0025-geometric-types-and-transforms.md) (v1.2). `lookup` keys
follow the table's ordered `keys` list. Signatures, overloads and golden vectors are M0
deliverables.

**Cost.** The static cost bound and the runtime counters are in
[0026](0026-resource-limits.md).

### Consequences

* Good, because termination and a cost bound are checked before evaluation.
* Good, because diffs, hashes and conformance cases use the AST while people write text.
* Bad, because it is a new language: we own its spec, parser and suite. CEL's spec is the
  starting text to keep that work bounded.

## Amendments

Round 1 (R1-4, R1-14, R1-22): typed storage; strict errors; 53-bit integers; NFC; `approx`.

Round 2 (R2-2, R2-5, R2-8): text and AST forms, one node shape; `-0` normalised; metering
moved to 0026.

Round 3 (R3-6): documents declare `form`; canonical positions never hold text; `ui` fields
split into expression and literal sets; `lookup` key order from `keys`.
