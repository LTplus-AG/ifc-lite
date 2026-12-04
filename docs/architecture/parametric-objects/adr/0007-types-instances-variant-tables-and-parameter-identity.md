---
status: draft
date: 2026-12-04
decision-makers: Louis Trümpler
---

# Types and instances via `inherits`, one attribute per parameter, tables and parameter identity

**Release:** v1.0.


## Context and Problem Statement

Revit's type/instance split and type catalogs are central to how families are used
([01](../research/01-revit-families.md)); ETIM MC pairs one class drawing with per-product
values ([05](../research/05-ifcx-ifc-parametrics.md)). IFCX
composition replaces attribute values whole, so one "all parameters" object would block
single-value overrides. A parameter name used as storage key gives no localisation and no
cross-definition identity: `Width` from two manufacturers schedules as two columns.

## Considered Options

* `inherits` for type to instance, one key per stable input id, tables in the definition or in data
  packages, labels and dictionary URIs as metadata
* One object-valued parameters attribute per node
* One IFCX node per table row
* GUID per parameter, Revit style

## Decision Outcome

Chosen option: "`inherits`, one key per stable input id". A type node carries its class,
`ifcxparam::ref`, `catalog`, `classification`, `ifc` and `row`, the
`ifcxparam::value::<definitionKey>::<inputId>` keys a writer set, and the type-scoped
`properties` ([0001](0001-ifcx-extension-namespace.md)). Occurrences inherit it through the edge
named after their class (`windowType`, `sanitaryTerminalType`) and override single keys. Inputs
declare `scope: type | instance` (default `type`). Detail is in the [spec
sketch](../spec-sketch.md#tables-and-data-packages).

* **Identity.** Each input has a stable id (`[a-z][A-Za-z0-9]*`), part of the value key.
  Its type, enum included, is fixed for that id; a change needs a `rename` migration. An
  enum may grow by appending members; a member is an id or `{id, code?, label?}`, and
  lowering writes every member as an object. In IFCX an
  enum value is its member id, typed `String`; validation checks membership against the
  pinned definition.
* **Unset inputs.** A missing value key or a `null` cell leaves an input unset. Reading an
  unset input gives its declared default; without a default, reading it is an error except
  inside `isSet(name)` ([Unset](../spec-sketch.md#unset)).
* **Allowed values.** A quantity or integer input may take `range` and `step`, either or both. A `length` input may
  instead take an `allowed` list or segmented `steps`, such as 300 to 600 mm in steps of 50 mm, then 600 to 1200 mm in steps of
  100 mm ([Inputs](../spec-sketch.md#inputs)).
* **Scope.** Values a type node supplies are tested once, on the type node: a value outside
  its range or off its step, or an evaluation error in the type node's own evaluation, is a
  validation error of the type node, and its occurrences are not evaluable. An instance that
  overrides a type-scoped input is a validation error of the instance's node only, and that
  instance is not evaluable ([step 4](../spec-sketch.md#steps)).
* **Labels and UI.** `label` maps BCP 47 language tags to text, for inputs, enum members
  and catalog text. `displayUnit`, on inputs, property columns and properties, keeps a
  curated presentation unit over SI storage. `ui` holds expression-valued `enabled` and
  `visible`; literal `group`, `order`, `tooltip`, `hidden` and `readOnly` are proposed and
  open ([Annex C](../spec-sketch.md#annex-c-open-items)). None of these affect evaluation
  results; whether an error that reaches only `ui.enabled` or `ui.visible` fails the instance
  is open ([Annex C](../spec-sketch.md#annex-c-open-items) item 53).
* **Schedule identity.** An input marked `schedulable: true` requires a `uri`; schedules
  group by `(uri, portCode?)`, where `portCode` names the port a per-connection feature
  belongs to. A bSDD URI is preferred; otherwise any https URL with dimension and unit per
  ISO 23386.
* **Classification.** `classification: [{system, code, version?, uri?}]` on a definition is
  copied to each of its type nodes; a type node carries it exactly when the definition does.
  It is exported with `IfcRelAssociatesClassification`. A definition may declare
  `frameConvention: "etim-mc"`; a lint then checks origin and axes against that convention.
* **Tables** have typed columns with a role, rows keyed by row id, and, for lookups, an
  ordered `keys` list ([Tables and data packages](../spec-sketch.md#tables-and-data-packages)).
  `lookup` reads only columns with role `lookup`. `input` columns reach evaluation
  through value resolution. `property`, `article`, `gtin`, `gln`, `status` (`active`,
  `discontinued`), `successor`, `validFrom`, `validTo` and `text` columns never affect
  evaluation; v1.0 evaluation reads no `property` column. Packages carry no prices. An optional
  accessory carries its own article number and GTIN: a catalog package's `accessories` names, for
  each, the boolean type-scoped input that selects it, and a writer copies the selected ones into
  `ifcxparam::catalog` ([Accessories](../spec-sketch.md#tables-and-data-packages)). Input, column and property types come from one
  value-type table (length to enum) that gives each a dimension and IFCX quantity kind, with
  units from the [unit table](../spec-sketch.md#units). A `successor` in another package is
  written `<package id>#<row id>`.
* **Data packages** have `kind: "package"`, `id`, `version` and `for`. A catalog table is
  `{catalog: "<package id>", mustMatchRow?}`; the type node pins the exact version in
  `ifcxparam::catalog`. A change to commercial cells only (article, GTIN, GLN, status,
  successor, dates, text) in that package leaves the definition pin, `inputsHash` and
  `sourceHash` unchanged; the package gets a new document digest. With `mustMatchRow`, a
  validator checks the type node's input values against the named row; without it, the
  type node's values stand. A package-splitting rule bounds package size; its limits are
  placeholders until M0.
* **Rows are authoring sugar.** Writing a row expands `input` columns to value keys and the
  commercial roles to fields of `ifcxparam::catalog`, and records
  `ifcxparam::row`.
* **Catalog fields.** Every type node carries `manufacturer` and `uri` from the definition.
  `disclaimer` and each role field are present exactly when the definition or the row
  supplies a value. Conformant exporters keep every field through the mapping in
  [0012](0012-ifc4-export.md). Nothing prevents a third party from stripping them.
* **Two digests** ([hashes](../spec-sketch.md#hashes)). The document digest covers every
  canonical byte and is what pins verify. The evaluation digest removes metadata at
  schema-defined locations only; `sourceHash` uses it, so a metadata-only release does not
  make instances stale.

### Consequences

* No new composition machinery is needed, and edits to commercial catalog
  columns do not touch geometry hashes.
* Two manufacturers' widths schedule together when they cite the same URI.
* Publishers must pick URIs; a schedulable input without one is a load error.
* Readers must keep `inherits` edges rather than flatten them, which ifc-lite does not do today
  ([implementation plan](../implementation.md#type-nodes-and-properties-in-ifc-lite)).
