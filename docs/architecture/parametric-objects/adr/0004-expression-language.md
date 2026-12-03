---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Typed, total expression language with a JSON AST

Decided in hillclimb round 1; awaiting owner review. The original decision was accepted
on 2026-12-04; round 1 amendments are listed at the end.

## Context and Problem Statement

Formulas drive derived values, checks, geometry arguments and visibility. Revit's
formula language lacks strings, lists, `<=` and safe units
([01](../research/01-revit-families.md)). JSONLogic and JSONata are defined by their JS
reference implementations and drift between ports
([07](../research/07-ecosystem-runtime.md)).

## Decision Drivers

* Specifiable precisely, implementable twice.
* Always terminates with a cost known at load time.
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
user-defined functions, no recursion, no unbounded loops; list operations take a declared
maximum length. The stored form is a JSON AST; the text syntax
(`if(Width > 1200 mm, 2, 1)`) is a lossless view of it. `derived` expressions form a DAG;
cycles are a load error.

### Consequences

* Good, because termination and cost are checked before evaluation.
* Good, because the AST is what diffs, hashes and conformance cases use.
* Bad, because it is a new language: we own its spec, parser and suite. CEL's spec is the
  starting text to keep that work bounded.

## Amendments

Round 1 (findings L1-L3, L7-L9, L13, P6, S1):

* **Typed storage.** Definition documents store typed literals (`{"q":"900","u":"mm"}`,
  `true`, `{"enum":"Opening","member":"left"}`) and AST nodes (`{"ref"}`, `{"call"}`,
  `{"lit"}`). No field holds a bare string that could be either. Text is a view.
* **Error model.** An `error` value propagates strictly. `if` evaluates the condition, then
  only the chosen branch; `&&`/`||` short-circuit left to right. Any non-finite result is an
  error, as are division or `mod` by zero, `sqrt` of a negative, `count` outside `0..max`,
  a duplicate key and a string over the cap. An error in a geometry argument or a failed
  `error`-severity check stops geometry; the stale baked body is kept.
* **Integers.** 53-bit; overflow past ±(2^53 − 1) is an error. Integer `+ - *` stay
  integer; `/` promotes to a dimensionless quantity. `div` floors, `mod(a, b) = a - b *
  div(a, b)`. Quantity to integer only through `floor`, `ceil`, `round`.
* **Strings.** Unicode code points, NFC on input; length and indexing in code points.
  Enums compare only with their own type.
* **Equality.** `==` is exact. `approx(a, b, tol)` is the tolerant form.
* **Functions added:** `concat`, `format(quantity, rule)` (pattern plus optional unit,
  ties to even), `lookup(table, keys, column, mode)` with modes `exact`, `nearest`,
  `range`, `roundTo(x, module)`, `range(n, max)`, `map(list, x => expr, max)`, `sum`.
* **`repeat`** separates the `index` binding from the `key` expression.
* **Resource profile.** The cost bound is a weighted sum over AST nodes and ops times
  enclosing `max` bounds, with caps on AST depth and size, string length, table size,
  literal geometry, baked output and import depth. Parsers are iterative or depth-checked.
  Numbers are in [0026](0026-resource-limits.md).
