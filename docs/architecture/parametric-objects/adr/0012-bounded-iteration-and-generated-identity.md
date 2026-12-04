---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Bounded iteration and key-derived identity for generated children

**Release:** v1.0. Keyed `repeat` that produces children from v1.1; nested generative
`repeat` from v1.3.

Decided in review rounds 1 to 3; awaiting owner review. The original decision was accepted
on 2026-12-04; amendments are listed at the end.

## Context and Problem Statement

Curtain walls, stairs and stud frames generate many children. Downstream data (panel
numbers, rebar marks, issues) attaches to them and must survive regeneration. CATIA
knowledge patterns and PythonParts lose data when counts change because identity is a
list position ([02](../research/02-gdl-pythonparts.md), [04](../research/04-catia-mcad-codecad.md)).

## Decision Outcome

`repeat` takes a `count` expression, a literal `max`, an `index` binding and a `key`
expression (grid coordinates, a stable label). `key` is required when the repeat's body
produces child elements (an `element` or a shared `use`) and optional otherwise. `count`
outside `0..max` or not an integer is an evaluation error; two iterations with the same key
are an evaluation error. Its cost counts against the resource profile
([0026](0026-resource-limits.md)). `range(n, max)` and `map(list, x => expr, max)` are the
expression-level counterparts.

**Identity** ([spec sketch](../spec-sketch.md#generated-identity)). Every `element` and
`use` op has a required `id`. A generated child's path is UUIDv5(identity namespace,
`<parent path>/<op id>` plus `/<key>` per enclosing `repeat`), over UTF-8. The identity
namespace is `6694cf7f-4e93-5e1a-b699-8a6a365d411b` = UUIDv5(URL namespace,
`urn:ifcx-param:identity:1`). The child name is `<op id>[:<key>...]`; keys match
`[A-Za-z0-9_.-]{1,64}`. The IFC GlobalId is the path compressed to IFC base-64. Elements
may nest. A count change keeps existing keys; a key no longer produced is deleted by the
writer in its own layer.

### Consequences

* Good, because data attached by other layers to a generated child survives regeneration.
* Good, because IFC GlobalIds of generated children are stable across exports.
* Bad, because authors must pick meaningful keys; a key computed from the index alone gets
  a lint warning unless the repeat says `keyKind: ordinal` (stair steps, railing posts).

## Amendments

Round 1 (findings L8, L9, G4, S1, T5): `index` separate from `key`; `count` bounds; cost
bound; identity promise for `repeat` over `element`; UUIDv5 paths; `range` and `map`.

Round 2 (R2-8): required op ids on `element` and `use`; fixed identity namespace; path
seed and child name defined; GlobalId is the compressed path; nesting; `keyKind: ordinal`.

Round 3 (R3-1, R3-6): `key` optional on repeats that produce no children; release marked.
