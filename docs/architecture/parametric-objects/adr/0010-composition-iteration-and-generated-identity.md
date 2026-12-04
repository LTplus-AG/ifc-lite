---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Composition: nested definitions, child elements, bounded iteration and generated identity

**Release:** v1.0 for `use`, slots, and `repeat` that produces no child elements. `element`
outside a repeat, `mirror` and keyed `repeat` producing shared-use children are v1.1; `repeat`
over `element` is v1.3 ([Release](../spec-sketch.md#definition-documents)).


## Context and Problem Statement

A door is a leaf, a handle and a closer; content teams swap the handle per door type and
schedule handles separately. Revit does this with nested shared families and Family Type
parameters ([01](../research/01-revit-families.md)). Curtain walls and stairs generate
many children (`IfcPlate`, `IfcMember`, flights) with their own class and schedules, and
data attached to them must survive regeneration. CATIA knowledge patterns and PythonParts
lose that data when counts change, because identity is a list position
([02](../research/02-gdl-pythonparts.md), [04](../research/04-catia-mcad-codecad.md)).

## Considered Options

* `use` with pinned references and typed slots, an `element` op, keyed bounded `repeat`
* Copy-in of nested definitions at authoring time; children by list position
* Mapped geometry only, no nested parameters or child elements

## Decision Outcome

Chosen option: "`use`, `element` and keyed `repeat`". Detail is in the spec sketch under
[`use` and slots](../spec-sketch.md#use-and-slots) and
[generated identity](../spec-sketch.md#generated-identity).

* **`use`** has a required `id` and either `ref` (`{definition: "<id>@<version>", digest}`)
  or `slot` (a slot input's name). It binds nested inputs with expressions in the parent's
  scope (`values`), places the result with `at`, and passes context only when listed.
* A **slot input** declares an IFC class and the inputs and ports a candidate must have. Its value
  is `{definition, digest, values?}`, stored as `ifclite::param::slot::<definitionKey>::<inputId>`. A
  slot value whose definition has another class, or lacks one of those inputs with that type or
  one of those ports, is a validation error of the node that holds it. Precedence, highest first: the `use` op's `values`, the slot value's `values`, the nested
  defaults; a slot value setting an input the `use` binds is a validation error.
* `shared: true` makes the result a child element carrying class, pin, resolved values and
  baked `Body`. Without it the geometry merges into the parent's representations. A shared
  `use` outside any repeat (v1.0) is one child named by its op id; inside a keyed repeat
  (v1.1) it is one child per key.
  Mirroring a `use` passes `handedness: mirrored`.
* **`element`** has a required `id` and declares a child with `class`, an `ifc` block,
  `properties`, `material` and its own `representations`.
  Elements may nest.
* **`repeat`** takes a `count` expression, a literal `max`, an `index` binding and a `key`
  expression. `key` is required when the body contains a `use` or an `element`, shared or not, so
  every expansion has its own use-site address; a keyless repeat holds plain geometry only. Whether a
  `count` of another type than integer is a load or an evaluation error is open
  ([Annex C](../spec-sketch.md#annex-c-open-items) item 58); `count` outside `0..max`, and two
  iterations with the same key, are evaluation errors. `range` and `map` (v1.2; signatures pending,
  [Annex C](../spec-sketch.md#annex-c-open-items) item 37) are the expression-level counterparts. Every expansion counts against
  the [resource limits](0017-resource-limits.md).
* **Identity.** A generated child's path is UUIDv5(identity namespace, `<parent path>` then,
  for each enclosing non-shared `use` and the op itself, `/<op id>` plus `/<key>` per
  enclosing `repeat`, outermost first; the `<parent path>` text form and this order when repeats
  and non-shared uses nest more than one level are open,
  [Annex C](../spec-sketch.md#annex-c-open-items) item 66). Its child name is its use site (`<op id>` plus
  `:<key>` per enclosing repeat, nested use sites joined by `/`) with `/` replaced by `~`,
  so it never contains `/`. The preimage uses the full use-site path, so
  shared `use` children nested under different use sites get distinct GlobalIds
  ([generated identity](../spec-sketch.md#generated-identity)). The IFC GlobalId is the path
  compressed to IFC base-64. The same
  address, repeat keys included, names the use site in `sourceHash` and in the stamp's
  `dependencies`.
* Nested **evaluation digests** enter the parent's `sourceHash` by use site, not
  deduplicated. A repin that changes only metadata the evaluation digest leaves out (licence
  fields, flex cases, top-level and input labels; [Hashes](../spec-sketch.md#hashes)) leaves the
  evaluation digest and so `sourceHash` unchanged. A cycle between definitions through `ref`
  is a load error. A slot candidate loads or fails as a document by itself; the limits that sum
  over the expanded tree, and a cycle that closes through a slot value, are charged per
  instance ([step 4](../spec-sketch.md#steps)). A trust policy pins slot candidates and their
  dependencies by digest ([0011](0011-versioning-distribution-and-resolution.md)).
* **Errors in children.** A generated child is evaluated with the top-level instance that
  generates it. An error while evaluating the child is an evaluation error of that top-level
  instance, and the outputs of the whole tree are written or none are
  ([steps](../spec-sketch.md#steps)).
* A count change keeps existing keys. A key no longer produced is deleted by the writer in
  its own layer, which reports the removed keys. A key computed from the index alone gets a
  lint warning unless the repeat says `keyKind: ordinal` (stair steps, railing posts).

### Consequences

* Manufacturers publish hardware once and many doors and windows use it;
  swapping a slot is one value key.
* A generated child that keeps its parent path, op id and repeat keys keeps
  its computed id. Export and edit behaviour remain to be implemented.
* Evaluation now depends on other definitions, so resolution must work without
  network access and check digests.
* Deleted keys drop attached data; the writer must report it, not hide it.
