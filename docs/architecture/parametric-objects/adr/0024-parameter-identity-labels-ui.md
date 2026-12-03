---
status: proposed
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Parameter identity, labels and UI hints

Decided in hillclimb round 1; awaiting owner review.

## Context and Problem Statement

In the draft the parameter name was the storage key. That gives no localisation and no
cross-definition identity: `Width` from two manufacturers schedules as two columns or
merges wrongly, Revit's shared-parameter problem moved rather than solved. Parameter UI
(groups, order, tooltips, hidden, read-only, conditional enable) was listed as kept from
GDL but never specified (findings P8, P9).

## Considered Options

* Stable input id, localised labels, bSDD URI for schedulable inputs, a `ui` block
  outside the hashes
* Name as key, labels in a separate translation file
* GUID per parameter, Revit style

## Decision Outcome

Chosen option: "stable id, labels, URI, `ui` block".

* Each input has a stable `id` (its key in `inputs`, `[a-z][A-Za-z0-9]*`). The id is part
  of the IFCX value key and changes only through a `rename` migration.
* `label` is a map from language tag to text. Labels never affect evaluation.
* An input marked `schedulable: true` must carry a `uri` (bSDD or another dictionary).
  Schedules group columns by URI, not by id or label.
* `ui` holds `group`, `order`, `tooltip`, `hidden`, `readOnly`, and `enabled` / `visible`
  as expressions.
* `ui`, `label`, `tooltip` and check `message` fields are left out of the **evaluation
  digest**: the RFC 8785 hash of the definition with those fields removed. `sourceHash`
  uses the evaluation digest, so a translation fix does not make instances stale. The
  file digest that pins and verifies the download still covers every byte.

### Consequences

* Good, because two manufacturers' widths schedule together when they cite the same URI.
* Good, because the flex panel and the viewer read one declared UI.
* Bad, because publishers must pick URIs; a validator flags schedulable inputs without
  one.
