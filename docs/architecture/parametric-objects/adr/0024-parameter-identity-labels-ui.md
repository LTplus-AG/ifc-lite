---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Parameter identity, labels and UI hints

**Release:** v1.0.

Decided in review rounds 1 to 3; awaiting owner review.

## Context and Problem Statement

In the draft the parameter name was the storage key. That gives no localisation and no
cross-definition identity: `Width` from two manufacturers schedules as two columns or
merges wrongly, Revit's shared-parameter problem moved rather than solved. Parameter UI
(groups, order, tooltips, hidden, read-only, conditional enable) was listed as kept from
GDL but never specified.

## Considered Options

* Stable input id, localised labels, dictionary URI for schedulable inputs, a `ui` block
  outside the evaluation digest
* Name as key, labels in a separate translation file
* GUID per parameter, Revit style

## Decision Outcome

Chosen option: "stable id, labels, URI, `ui` block".

* Each input has a stable `id` (its key in `inputs`, `[a-z][A-Za-z0-9]*`). The id is part
  of the IFCX value key and changes only through a `rename` migration. Its type, enum
  options included, is fixed for that id.
* `label` is a map from language tag to text. Labels never affect evaluation.
* An input marked `schedulable: true` must carry a `uri`. Schedules group columns by URI,
  not by id or label. A bSDD URI is preferred; when bSDD has no matching property, a
  publisher may mint its own URI with dimension and unit per ISO 23386. Distinct concepts
  get distinct URIs (a window's width is not a wall's thickness).
* `ui` holds literal-only `group`, `order`, `tooltip`, `hidden` and `readOnly`, and
  `enabled` and `visible`, which take expressions.
* Two digests per definition ([spec sketch](../spec-sketch.md#hashes)). The **document
  digest** covers every canonical byte and is what pins verify. The **evaluation digest**
  removes metadata only at locations the schema defines, never by key name elsewhere:
  top-level `version`, `licence`, `outputGrant`, `migrations`, `flex`, `label`,
  `description`, `manufacturer` and `uri`; `label`, `description` and `ui` of each input;
  `message` of each check; `property` and `article` table columns. Nested pins reduce to
  ids. `sourceHash` uses the evaluation digest, so a metadata-only release does not make
  instances stale.

### Consequences

* Good, because two manufacturers' widths schedule together when they cite the same URI.
* Good, because the flex panel and the viewer read one declared UI.
* Bad, because publishers must pick URIs; a validator flags schedulable inputs without
  one.

## Amendments

Round 2 (R2-3, R2-8): document and evaluation digests named, with the full list of dropped
members; publisher-minted URIs allowed under ISO 23386; distinct URIs for distinct
concepts.

Round 3 (R3-2, R3-6): metadata stripped only at schema-defined locations; `ui` fields
split into literal and expression sets.
