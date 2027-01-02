# IDS Validation

IFClite supports **IDS (Information Delivery Specification)**, the buildingSMART standard for defining and validating information requirements in BIM models. The `@ifc-lite/ids` package implements IDS 1.0 with full facet and constraint support.

### Which check tool to use

| What you want to check | CLI command | Other surfaces |
|---|---|---|
| Check file structure (add `--express` for EXPRESS checks) | `ifc-lite validate model.ifc` ([CLI](cli.md#validate-structural-express-schema-validation)) | — |
| Check IDS XML (for an `.idsz` archive, open it in IDS Studio and export `.ids` first) | `ifc-lite ids model.ifc rules.ids` ([CLI](cli.md#ids-ids-validation)) | Viewer **Data validation** & **IDS Studio** (this page) · `@ifc-lite/ids` TS API (below) · MCP `ids_validate` ([MCP](mcp.md)) · SDK `bim.ids.validateModel` / sandbox `bim.ids.validate` ([Scripting SDK](scripting-sdk.md)) |
| Check your own JSON rule set (`.rules.json`) | `ifc-lite check model.ifc --rules file.rules.json` ([CLI](cli.md#check-rule-set-validation)) | Viewer **Data validation** · MCP `check_rules` |
| Lint or audit an IDS document while authoring | Lint with `ifc-lite ids lint rules.ids` ([IDS Lint Rules](ids-lint/index.md)). Audit with `ifc-lite ids audit rules.ids`. | Viewer **IDS Studio** · `@ifc-lite/ids-authoring` · MCP `ids_lint` / `ids_audit` / `ids_apply_ops` · [Viewer Assistant](viewer-assistant.md#reviewed-ids-rule-and-report-drafts) |


## IDS Studio drafts

IDS Studio autosaves the working document after a short pause. The draft includes
the rules, stable node IDs and Studio metadata. Undo history and uncommitted field
text belong to the current editor session. Each draft can hold up to 4 MiB of
document data. If saving fails, Studio displays a message and you can export the
open document to keep a separate copy.

When you reopen the viewer and enter IDS Studio, it loads the most recent readable
draft if you have not opened another IDS. Use **IDS drafts** to switch
documents or to **Discard draft** after closing it. Closing a document or
exporting it as `.ids` or `.idsz` keeps its saved draft.

Drafts live in this browser's user-content library and are included when you export
a library backup. Import that backup to recover drafts in another browser or
profile. Clearing site data can remove local drafts.

## Opening IDS-Light and requirement sheets

IDS Studio also opens two formats that are not IDS:

- **IDS-Light** (`.yaml`, `.yml`, `.json`): one `rule` per specification. The
  rule's `entity`, `partOf`, `classifications` and `materials` are the
  applicability; `attributes`, `properties`, `quantities` and the
  `required*` lists are the requirements. Properties are written
  `PropertySet.Name`.
- **Requirement sheets** (`.xlsx` first worksheet, `.csv`): one row per
  requirement, columns recognised by header (`Entity`, `PropertySet`,
  `Property`, `DataType`, `Value`, `Cardinality`, and optionally
  `Specification`, `Facet`, `System`, `URI`, `Instructions`, `IFC Version`).
  Rows group into specifications by the specification column, or by entity;
  a name shared by several entities or predefined types gives one
  specification each. A
  specification takes the first IFC version its rows give, IFC4 when none.
  With no `PropertySet` cell, a `Property` cell may hold `Set.Name`. It is
  split on a `property` row, or on a row with no `Facet` cell; there, beside a
  system, only when both parts start with a letter, so a code like `C02.01`
  stays whole. With no `Facet` cell, or a word it does not know (which splits
  nothing), a row with a property set is a property, else one with a system a
  classification, else an attribute. A placeholder (`-`, `?`, `n/a`,
  `TBD`) counts as blank, except that in the `Property`, `Specification`,
  description and instructions cells only a no-value mark (`-`, `.`, `n/a`,
  `TBD`, ...) or bare punctuation does, so a name like `NA` is kept; a
  `Value` cell reads each value's no-value marks, keeping `?` or `NA`, except
  on a row that names only its entity, where bare punctuation is no value too. Cardinality
  reads words, check marks and multiplicities (`0..1`, `1..*`). A `DataType` must name an IFC type
  the schema knows (`Label`, `Length`, `IfcPositiveLengthMeasure`); any other
  is noted and ignored. A `URI` must be an `http`, `https`, `ftp` or `urn`
  URI that `xs:anyURI` accepts (no space, stray `%`, second `#` or bracket
  outside an IPv6 host).
  Rows that name the same requirement merge (prohibited rows apart from the
  others, required and optional ones as required, keeping the required rows'
  data type, URI and instructions; a blank cardinality never reads as
  prohibited), and their values decide its constraint (one value, a range, a list
  or a pattern), read under the data type. Numbers listed several to a
  cell are taken as that list, never a range; prohibited values, or values
  where no row gives a single example, are that list, never a range or
  pattern. List several values in one cell
  with `;` or a line break; a comma stays part of the value, since numbers
  may use a decimal comma. A title or legend above the header row is skipped.
  Only the first worksheet listed is read (a chart sheet before it is
  passed over, one stored under an unusual name such as `sheet1.xml.bak`
  refused); the others are not opened. An `.xlsx` that unpacks to more
  than 32 MB, holds more than 1,000 parts, 250,000 cells, 200,000 merged
  cells, 2,000 merged ranges or 8,000,000 characters of cell text, is
  refused, as is a part whose local header and directory give different
  names, a part name with a `.`, `..` or empty segment, any entry
  with a Unicode path field or a name that is not UTF-8, a file entry
  marked as a Unix directory, a row or cell past `XFD1048576`, more than 65,490
  number formats or 65,490 cell formats, 1,000 relationships, an element with more
  than 100 attributes, or more than 400,000 elements read (rows, cells,
  values, strings, formats) and merged cells together. A filled cell costs
  at least two of those (the cell and its value, more for strings and rich
  text), so a filled sheet stops well before 250,000 cells. Only cell
  values, merges and number formats are read.

It opens as a new document, like an `.ids` file, and one undo empties it.
Anything the import changed, left out or flagged is listed as notes: what
IDS 1.0 holds only on requirements (instructions, URIs) is dropped from the
applicability, and a requirement the IDS audit refuses (an optional
property without a `datatype`) is left out. Files over 1 MB, 2,000 facets or 20,000 values
are refused.

`allowed_values` are read under their rule's `datatype`: `True` is a boolean
for a boolean or missing datatype and the text "True" for any other. YAML
anchors and aliases inside `allowed_values` are refused, since they would
share one field's reading with another.

```ts
import { createGateContext, importIdsLight } from '@ifc-lite/ids-authoring';

const outcome = importIdsLight(
  'ids:\n  ifcVersion: IFC4\n  rules:\n    - entity: IfcDoor\n      properties:\n        - name: Pset_DoorCommon.FireRating\n',
  { gate: await createGateContext() },
);
if (outcome.ok) console.log(outcome.state.doc.ids.specifications.length, outcome.notes);
```

## What is IDS?

IDS allows you to define **specifications** that describe what information an IFC model should contain. Each specification has:

- **Applicability** - Which entities the rule applies to (e.g., all walls)
- **Requirements** - What information those entities must have (e.g., fire rating property)

Validation checks every applicable entity against the requirements and produces a pass/fail report.

## Quick Start

### Parsing IDS Files

```typescript
import { parseIDS } from '@ifc-lite/ids';

// Parse an IDS XML file
const idsDocument = parseIDS(idsXmlString);

console.log(`${idsDocument.info.title}`);
console.log(`${idsDocument.specifications.length} specifications`);

for (const spec of idsDocument.specifications) {
  console.log(`  ${spec.name}`);
}
```

### Running Validation

The easiest way to validate a parsed model is the bridge, which builds the data accessor the validator needs directly from an `IfcDataStore` (the output of `@ifc-lite/parser`):

```typescript
import { parseIDS, validateIDS } from '@ifc-lite/ids';
import { createDataAccessor } from '@ifc-lite/ids/bridge';
import type { ValidationModelInfo } from '@ifc-lite/ids';

const idsDocument = parseIDS(idsXml);

// Bridge the parsed IFC data store to the validator
const accessor = createDataAccessor(dataStore);

// Model info for the validation report
const modelInfo: ValidationModelInfo = {
  modelId: 'model.ifc',
  schemaVersion: dataStore.schemaVersion,
  entityCount: dataStore.entityCount,
};

// Validate (requires: document, accessor, modelInfo, options?)
const report = await validateIDS(idsDocument, accessor, modelInfo, {
  onProgress: (progress) => console.log(`${progress.phase}: ${progress.percentage}%`),
});

for (const result of report.specificationResults) {
  const checked = result.passedCount + result.failedCount;
  console.log(result.specification.name, result.status,
    `${checked} checked of ${result.applicableCount} applicable`);
  if (result.error) console.error(result.error);
  for (const gap of result.notEvaluated ?? []) {
    console.warn(gap.expressId ?? 'file', gap.reason);
  }
  if (result.cardinalityResult?.passed === false) {
    console.warn(result.cardinalityResult.message);
  }
}
```

### Read the verdict before counting failures

A specification can fail with **zero failing entities**. Check `error` and
`notEvaluated` for an evaluation problem, and `cardinalityResult` for a
missing or excessive number of matches. For example, a rule requiring at
least one door fails when the model has no applicable doors. Look for
`Expected at least 1, found 0`. Check the model and applicability filters
before editing door properties.

When a specification cannot be evaluated — because of a dangling STEP
reference, unresolved `UnitsInContext`, unverifiable restriction bound, or
refused search pattern — the engine still reports `status: 'fail'` so
existing callers fail closed, lists the affected elements (or `expressId: null`
for file- or rule-wide gaps) in `result.notEvaluated`, sets `result.error`,
and counts the specification in `report.summary.notEvaluatedSpecifications`
(a subset of `failedSpecifications`). When the same specification also has a
proven violation, the definite failure takes precedence (`error` is left
unset and the specification is not counted in `notEvaluatedSpecifications`),
while unreadable inputs remain listed in `result.notEvaluated`. In the CLI,
`ifc-lite ids` exits `1` on any definite failure and `2` when only
not-evaluated specifications remain (whereas `ifc-lite check` exits `2`
whenever any rule errors).

A positive `maxEntities` checks only the first matches **per specification**.
With 80 matches and a limit of 10, `applicableCount` is 80 while
`passedCount + failedCount` is 10. Cardinality still uses all 80 matches.
The summary’s `totalEntitiesChecked` adds up the full applicable counts,
so use the per-specification counts above to spot partial runs. Omit
`maxEntities` for a complete run. To keep only failure details while checking
all matches, use `includePassingEntities: false`.

The bridge follows IfcOpenShell `ifctester` semantics for classification
references, length conversion, predefined property sets and attribute types.
The report uses the parsed schema name. For schema table lookups the bridge
also exports `narrowSchemaVersion`, which maps `IFC4X3_ADD2` and `IFC5` to
`IFC4X3` and defaults unknown names to `IFC4`. Other options include
`translator`, `yieldEveryMs` (default 40) and `preview` for the
[IDS 1.1 preview](#ids-11-preview-unstable).

### Reusing viewer checks

The Data Validation panel keeps Information rule sets and IDS documents in separate check libraries. Import another file, then use **Select rule set** or **Select IDS document** to switch between checks. Checks with the same title remain separate entries.

In **Information validation → Edit rules**, use each rule’s **Move up** and **Move down** buttons to change its position without recreating it. Save the edited rule set to keep the new order.

For Information validation, **New rule set** starts an editable check and **New from this check** copies the selected rule set. Edits apply to the copy. For IDS, **New from this check** creates an independent library entry containing the original XML; **Download IDS** exports those XML bytes. Use **Delete check** to remove the selected entry. If another check of the same kind remains, the panel selects it.

The libraries survive model replacement and browser reloads on the same origin. Import or storage errors appear in the panel. An invalid replacement keeps the previously accepted check available. The newest picked file owns import completion, including when another mounted panel started the import.

Selecting a different check cancels the current validation and clears its current report. Reports already saved with **Save report** remain in saved history. Run the selected check again against the currently loaded models to produce a new report.

### Understanding the viewer summary

The viewer shows two different units:

- **Requirement checks** count each applicable entity's individual requirements, matching IFC Tester's checks summary. A requirement passes overall when none of its applicable entities fails it; a required specification with no matching entities fails its requirements.
- **Entity–specification results** count each entity once per applicable specification. An entity passes that specification only when all its requirements pass. The same entity can be counted again under another specification. These are the counts in `report.summary.totalEntitiesChecked`, `totalEntitiesPassed`, and `totalEntitiesFailed`.

For example, if two walls each have two requirements and one wall fails one requirement, three of four requirement checks pass (75%), but only one of two entity–specification results passes (50%). Specification cardinality failures still fail the delivery even when individual requirement checks pass. An empty check population displays no evaluated checks.

Both percentages use IFC Lite's shared rounding policy: partial results stay between 1% and 99%, so 0% means nothing passed and 100% means everything passed. IFC Tester floors percentages and can therefore show 0% for a small nonzero passing count. Capped or unevaluable reports do not show an aggregate requirement-check summary.

### Custom Data Sources

If your IFC data does not come from `@ifc-lite/parser`, implement the `IFCDataAccessor` interface yourself. It requires `getAllEntityIds`, `getEntitiesByType`, `getEntityType`, `getEntityName`, `getGlobalId`, `getDescription`, `getObjectType`, `getPropertyValue`, `getPropertySets`, `getClassifications`, `getMaterials`, `getParent`, and `getAttribute`, plus optional methods (`getAncestors`, `getAttributeNames`, `getAttributeXsdTypes`, `getPredefinedTypeRaw`, `getSchemaVersion`, `getTypeEntityType`, `getEntitiesWithProperties`, `getEntitiesWithClassifications`, `getEntitiesWithMaterials`, `getEntitiesWithPartOf`) that improve spec fidelity and applicability narrowing when provided.

## Facet Types

IDS supports six facet types for defining applicability and requirements:

| Facet | Description | Example |
|-------|-------------|---------|
| **Entity** | Match by IFC type | `IFCWALL`, `IFCDOOR` |
| **Attribute** | Match by IFC attribute | `Name = "W-042"` |
| **Property** | Match by property set/property | `Pset_WallCommon.FireRating` |
| **Classification** | Match by classification system | `Uniclass 2015: Ss_25_10` |
| **Material** | Match by material name | `Concrete C30/37` |
| **PartOf** | Match by spatial containment | `IfcBuildingStorey "Level 1"` |

An attribute facet can check whether an entity reference such as
`ObjectPlacement` is present. A value restriction on that reference fails.
The accessors supplied by IFC Lite distinguish entity references using the
attribute's declared IFC type.

Material lists whose `IfcMaterial.Name` is explicitly unset (`$` in STEP) retain the known material as `Material #<expressId>`. This is distinct from an unreadable or invalid referenced material: IDS keeps those results uncertain instead of treating them as a definite name mismatch.

## Constraint Types

Each facet can use different constraint types to match values:

| Constraint | Description | Example |
|------------|-------------|---------|
| **Simple** | Exact value match | `"REI 120"` |
| **Pattern** | Regex pattern match | `"REI \\d+"` |
| **Enumeration** | One of several values | `["REI 60", "REI 90", "REI 120"]` |
| **Bounds** | Numeric range | `>= 0.2 AND <= 0.5` |

## Multi-Language Support

Validation reports can be generated in multiple languages:

```typescript
import { createTranslationService } from '@ifc-lite/ids';

const t = createTranslationService('de'); // German
// Or: 'en' (English, default), 'fr' (French), 'it' (Italian), 'ru' (Russian)

// Pass it to validateIDS to translate the report:
const report = await validateIDS(idsDocument, accessor, modelInfo, { translator: t });
```

## Auditing IDS Documents

Beyond validating models, the package can audit the IDS document itself for structural and semantic problems:

```typescript
import { auditIDSDocument, createTranslationService } from '@ifc-lite/ids';

// Takes the raw IDS XML (string or ArrayBuffer); parse errors become structured issues
const auditReport = await auditIDSDocument(idsXml);

// Localise audit messages via a locale code or a shared TranslationService
const auditReportDe = await auditIDSDocument(idsXml, { locale: 'de' });
const auditReportFr = await auditIDSDocument(idsXml, {
  translator: createTranslationService('fr'),
});
```

Use `auditIDSStructure(idsDocument)` to audit an already-parsed document. Each returned `IDSAuditIssue` carries a stable `detail.key` (`IDSAuditMessageKey`) and every interpolated parameter in `detail` so callers can also render custom translations without parsing `message`.

Against the vendored buildingSMART IDS corpus, the audit reports an error on
all 27 `invalid-` cases and on none of the 307 pass and fail cases. Among
other things it checks:

- values against their type: a property value against its `dataType`, an
  attribute value against the attribute's type on the applicability entity
  (`FALSE`, `42.0` for an integer and `42,3` are all rejected), and a
  restriction's base against either;
- entity names: upper case (`IFCWALL`, not `IfcWall`), and an entity
  requirement that no applicable class can satisfy (entity facets match the
  exact class, not subclasses);
- predefined types: any value is accepted when the enum has `USERDEFINED`
  (it is matched against `ObjectType`), IFC2X3 occurrences use their type
  object's enum, and an entity with no PredefinedType rejects one;
- every facet of a conjunctive restriction (`and`), not only the first;
- a prohibited specification (`maxOccurs="0"`) with requirements.

The audit checks that an IDS is valid IDS 1.0. To check that it means what you intend (abstract entities that match nothing, `^` in XSD patterns, millimetres where metres are expected, requirements that can never fail or never pass), lint it with `@ifc-lite/ids-authoring`; see [IDS lint rules](ids-lint/index.md).

### Audit codes and severity

Every emitted `IDSAuditIssue.code` uses a prefix that matches `issue.severity`: `E_*` for `error`, `W_*` for `warning`, and `I_*` for `info`.

If you upgrade from `@ifc-lite/ids` 4.x and dispatch on `issue.code`, update these six codes:

| Previous code | New code | Severity | Meaning |
| --- | --- | --- | --- |
| `W_IFC_DATATYPE_MISMATCH` | `E_IFC_DATATYPE_MISMATCH` | `error` | Declared `@dataType` disagrees with the standard property type (`W_IFC_DATATYPE_MISMATCH` remains in `IDSAuditCode` as a deprecated alias for type compatibility, but is no longer emitted) |
| `E_IFC_PROP_NOT_IN_PSET` (on `*.propertySet`) | `E_IFC_PSET_NOT_APPLICABLE` | `error` | Standard property set does not apply to the target entity (`E_IFC_PROP_NOT_IN_PSET` now refers only to a missing property on `*.baseName`) |
| `E_XSD_REQUIRED_ATTR` (on `info.title`) | `W_XSD_MISSING_TITLE` | `warning` | Document is missing a non-empty `<info><title>` |
| `E_XSD_STRUCTURE` (on `*.requirements`) | `W_XSD_NO_REQUIREMENTS` | `warning` | Specification has no `<requirements>` |
| `E_RESTRICTION_EMPTY` (blank entry) | `W_RESTRICTION_EMPTY_ENTRY` | `warning` | `xs:enumeration` contains a blank entry |
| `E_RESTRICTION_RANGE` (`xs:length` conflict) | `W_RESTRICTION_LENGTH_CONFLICT` | `warning` | `xs:length` is combined with `xs:minLength` / `xs:maxLength` |

## What `.rules.json` rule sets cover that IDS 1.0 cannot

IDS 1.0 has documented limitations (buildingSMART's own user manual
`Documentation/UserManual/specifications.md` §Limitations, plus several
open `buildingSMART/IDS` issues/discussions). IFClite's `.rules.json`
information-validation rule sets (`@ifc-lite/rules`, run by the viewer's
Data Validation panel, `ifc-lite check`, and `ifc-lite delivery`'s `rules`
field) cover a real subset of that gap — the rest is deferred or genuinely
out of scope, and is called out as such:

| IDS 1.0 limitation | Rule-set coverage |
|---|---|
| Geometry: clashes, distance to boundary | Out of scope — use the Clash panel / `ifc-lite clash` instead |
| Aggregate quantity (`sum(NetFloorArea) > 300`) | Covered: `aggregate` requirement kind (`sum`/`count`/`min`/`max`/`avg`) |
| Value uniqueness (`Name`, `AssetIdentifier` must be unique) | Covered: `unique` requirement kind, scope `federation` (default) or `perModel` |
| GUID uniqueness | Covered: `unique` on subject `globalId` |
| Pumps/AHUs must carry specific properties | Covered via `element` requirements (same as IDS) |
| System/group membership (`IfcRelAssignsToGroup`) | Covered: `group` rule kind (applicability and `element` requirements), optionally scoped to a group class such as `IfcSystem` (subclasses included) |
| Schedules, load time, CDE revision, as-built status | Out of scope — not model data |
| Units per property ("Width recorded in mm") | Covered: `unit` requirement kind — a property/quantity value's explicit unit, else the project unit for its measure type (#5300) |
| Georeferencing (`IfcMapConversion`, CRS), project units, header fields | Covered: a `modelFact` rule/subject (`georef.crs`, `georef.eastings`, `units.length`, `header.author`, …) that every value operator works on, read from the element's model (#5442) |
| List, enumerated and table values | Covered: an element rule matches ANY member / cell, as IDS does for lists and tables; a negated op (`ne`, `notContains`, `notMatches`) holds only when NO member has the value (#5475) |
| `IfcPropertyReferenceValue` | Covered: reads as the referenced object's `Name`, else its `Identification`, else `#<id>` (still present) (#5475) |
| Complex properties (`IfcComplexProperty`) | Covered: `memberPath: ['Frame', 'Width']` on a property rule or subject reads one member by name, one entry per nesting level (names compare case-insensitively); without it the property reads as its members' joined text. A missing member is absent. No IDS facet can address a member, so export refuses such a rule. A server-parsed model (no source bytes) carries no member breakdown, so there a `memberPath` rule reads as absent (#5475) |
| Negation / exceptions in applicability | Covered: `ne`/`notIn`/`notContains`/`notMatches`/`isNotSet`, OR-ed groups |
| OR logic in requirements | Covered: an `element` requirement is a `RuleBlock` with OR-ed groups |
| Value-to-value comparison (`WarrantyEnd > WarrantyStart`) | Covered: `compare` requirement kind (number or date) |
| Conditional / child-side / inverse `partOf` | Partially covered: applicability + `aggregate count groupBy parent`; arbitrary entity-to-entity predicates deferred |
| Case sensitivity (opt-in insensitive match) | Covered: per-rule `caseSensitive`, default `true` (IDS parity) |
| Class inheritance (exact-type match, no subclass expansion) | Covered: `exactClass` on an `ifcType` rule, default `false` |
| Float tolerance | Covered: per-rule `tolerance` (relative, default `1e-6`) |
| Grouped/aggregated object info inheritance | Covered: `inherit: 'aggregation'` on a property/quantity rule, subject or list condition takes the nearest `IfcRelAggregates` ancestor's value when the element has none; `inherit: 'type'` adds the type's quantity sets (properties always read the type) (#5433) |
| Dates | Covered: `compare` with `valueType: 'date'` (ISO-8601 only) |
| Cardinality on applicability / counts | Covered: `cardinality.minApplicable`/`maxApplicable`, plus `aggregate count` without `groupBy` |

**Empty string vs. absent.** IDS issues #403/#430 leave this ambiguous; rule
sets take a single, deliberately stricter position everywhere: a value is
`present` iff at least one candidate, after `String(v).trim()`, is
non-empty. An empty `IFCLABEL`, whitespace-only text, `$`,
and an `IfcPropertyReferenceValue` that references nothing are all **absent**, not
present-with-an-empty-value. Consequence: `exists`/`isSet` fails on `""`,
and `ne` on an absent property FAILS rather than vacuously passing — a rule
requiring `FireRating ne '2HR'` does not pass just because `FireRating` was
never set.

## Converting between rule sets and IDS

`@ifc-lite/rules` converts both ways. Nothing is approximated, and nothing is
dropped without being reported.

```typescript
import { parseIDS } from '@ifc-lite/ids';
import { idsToRuleSet, ruleSetToIds, type EvaluatorModel, type RuleSetFile } from '@ifc-lite/rules';

declare const ruleSet: RuleSetFile;
declare const idsXml: string;
declare const models: EvaluatorModel[]; // the models the rule set runs on

// Rule set -> IDS 1.0: rules IDS can express become specifications.
const exported = ruleSetToIds(ruleSet, { ifcVersions: ['IFC4'], models });
exported.xml;      // IDS XML, or null when no rule could be exported
exported.refused;  // [{ ruleId, ruleName, reasons: string[] }]
exported.notes;    // caveats for the exported set as a whole

// IDS -> rule set: simple specifications become rules you can extend.
const imported = idsToRuleSet(parseIDS(idsXml));
imported.file;     // a RuleSetFile, or null when nothing imported
imported.refused;  // [{ specificationName, reasons: string[] }]
imported.droppedChecks; // ['<rule>: Pset.Prop: data type IFCLABEL not checked', ...]
```

**Export** covers `element` requirements and applicability built from `eq`,
`contains`, `startsWith`, `matches` (regex), `isSet`, `in`, and numeric bounds
(a `between` pair becomes one restriction). The conditions can be on the IFC
class, `PredefinedType`, attributes, properties, quantities (IDS checks those
through the property facet), materials, and classification presence. Every
other rule is refused with each reason listed:

- `unique`, `aggregate` and `compare` requirements
- the negated operators (`ne`, `notContains`, `notMatches`, `isNotSet`, `notIn`)
- OR, whether across groups or inside a group
- an `ifcType` rule without `exactClass` (an IDS entity facet is exact-class)
- `caseSensitive: false`, a non-default `tolerance`, or `severity: 'warning'`
- `model` / `modelTag` targeting
- storey, elevation, relating-type and parent-name conditions
- a complex-property member (`memberPath`), which no IDS facet can address
- a classification code/name value (the rule matches code OR name, IDS only the code)
- a regex that uses JavaScript-only syntax
- applicable-count bounds IDS 1.0 can't state

**Units.** IDS states every measure value in SI units (metres, m², m³). A
property or quantity rule can compare in SI too: `valueUnit: 'si'` (the
**SI** toggle on the chip) converts each value with its own unit, meaning
an explicit `Unit` on the property or quantity, else the project unit for its
measure type, before comparing. In search and in filters it reads unsaved
in-session edits like any other property rule, the edited value converted
with its own unit; validation reads the model as loaded. Such a rule exports
unchanged. A numeric
rule without it compares the model's stored numbers. The export converts its
operand to SI with the unit the given `models` store that value in, and
refuses the rule when there are no models, when no model has the value, or
when the models disagree. Import sets `valueUnit: 'si'` on every numeric
property and quantity check, so an imported IDS gives the same verdicts on
a millimetre model as on a metre one.

One caveat is reported as a note. IDS matches property-set and property
names case-sensitively, while the engine matches literal names
case-insensitively.

**Import** covers specifications whose facets are all entity, attribute,
property, material or classification-presence facets, with simple values,
patterns, enumerations or numeric bounds. A property set named `Qto_…` imports
as a `quantity` rule. A property facet's `dataType` has no rule equivalent, so it is imported without that check, and each dropped one is listed in `droppedChecks` (and in the panel's import summary). An entity facet enumerating several classes imports as one `ifcType` rule with `exactClass`. These block a specification, with the reason:

- `partOf` facets
- `optional` and `prohibited` facets
- a pattern on an entity name, or a pattern or enumeration on an attribute name
- a non-string enumeration on a PredefinedType or GlobalId, or a bound that is not a finite number
- length or digit restrictions
- classification codes
- an entity facet in the requirements
- a specification with no requirements

In the viewer, the Data validation panel's Information validation side has
**Import IDS as rules** next to **Open .rules.json**. The rule-set editor has
**Export as IDS** next to **Save**. Both show what was converted and every
refused rule or specification with its reasons.

The export writes its IDS through `writeIdsXml` from `@ifc-lite/ids` (see
[Writing IDS documents](#writing-ids-documents)).

## Writing IDS documents

`writeIdsXml` (in `@ifc-lite/ids`) is the IDS 1.0 writer behind the rule-set
export and the viewer's assistant-drafted IDS. It writes the `info` block,
entity, attribute, property (with `dataType`), classification, material and
partOf facets, requirement cardinality and `instructions`, and every
constraint the parser produces: simple values, patterns, enumerations,
numeric bounds, length and digit restrictions (`xs:length`, `xs:minLength`,
`xs:maxLength`, `xs:totalDigits`, `xs:fractionDigits`) and conjunctive
restrictions (a pattern, an enumeration and bounds in one `xs:restriction`).
Bounds on `xs:decimal` and the integer bases are written without an exponent.

What has no valid IDS 1.0 form is refused with an error naming it, never
written as a weaker check: unparseable bounds, two patterns or two
enumerations in one conjunction (XSD would OR them), conjunctive facets with
different bases, and a bounds restriction without any facet. The writer also
refuses a classification without a system, an optional `partOf` requirement,
and an entity requirement marked optional or prohibited. Line breaks and
tabs in attributes such as `instructions` are written as character
references, so they read back unchanged; a control character XML cannot carry
is refused with the element or attribute it is in. Every pass/fail case of the
vendored buildingSMART IDS corpus reads back with the same specifications and
verdicts.

```typescript
import { parseIDS, writeIdsXml } from '@ifc-lite/ids';

declare const idsXml: string;
const rewritten = writeIdsXml(parseIDS(idsXml));
// Canonical layout: tab indents, CRLF, applicability facets in ids.xsd order.
const canonical = writeIdsXml(parseIDS(idsXml), { canonical: true, indent: '\t', newline: '\r\n' });
```

The optional second argument (`IdsXmlFormat`) changes layout and order only,
never meaning: `indent` (spaces, 0 to 8, or `'\t'`; default 2 spaces),
`newline` (`'\n'` or `'\r\n'`) and `canonical`. Canonical output writes
applicability facets in the `ids.xsd` sequence (entity, partOf,
classification, attribute, property, material) and `ifcVersion` tokens in
schema order without duplicates, so two documents with the same checks write
the same bytes; requirements keep their authored order. Writing is
idempotent: `writeIdsXml(parseIDS(xml), fmt)` returns `xml` for any `xml` it
wrote with the same `fmt`. `IFC4X3` is written as the IDS 1.0 token
`IFC4X3_ADD2`, which reads back as `IFC4X3`; a `partOf` relation of voids or
fills alone is refused, since IDS 1.0 only has the combined
`IFCRELVOIDSELEMENT IFCRELFILLSELEMENT`.

## IDS 1.1 preview (unstable)

!!! warning "Preview"
    IDS 1.1 is not released. The features below are **candidates** from the
    buildingSMART IDS 1.1 milestone. They are off unless you pass
    `preview: { ids11: true }`, and they will change or disappear when
    upstream decides. A document that uses them is not valid IDS 1.0.

Pass the flag to every entry point that should see the candidates:
`parseIDS(xml, { preview })`, `writeIdsXml(doc, fmt, { preview })`,
`validateIDS(doc, accessor, modelInfo, { preview })` and
`auditIDSDocument(xml, { preview })`. Without it, nothing changes: the parser
ignores the 1.1 attributes and elements, the audit reports them as IDS 1.0
errors, and every buildingSMART IDS 1.0 corpus file writes byte for byte the
same with the flag on as off. A document that does use a 1.1 feature is
never quietly downgraded: the writer and the validator throw
`IDS11PreviewRequiredError` when it reaches them without the flag.

| Feature | Upstream | What the preview does |
|---|---|---|
| `uri` on property, classification and material facets in applicability | IDS #188, #251 (merged on the upstream 1.1 branch) | Read and written; informational, never checked against a model |
| `instructions` on applicability facets | IDS #154 (open proposal) | Read and written. Requirement instructions stay on the requirement, as in 1.0 |
| Attribute, property, classification and material facets nested in `partOf` | IDS #379, draft PR #380 | The related element must match the entity **and** every nested facet. Exactly one related entity is required |
| Specification identifiers should be unique | IDS #339 (resolved as documentation) | The preview audit warns on a duplicate (`W_IDS11_IDENTIFIER_DUPLICATE`) |
| Equality tolerance: inclusive bounds, rounded to 15 decimals | IDS #418 (open) | Simple values and enumerations compare with `v ∓ (abs(v)·1e-6 + 1e-6)`, bounds rounded half-to-even to 15 decimal places, ends included. Ranges never use tolerance |

The audit with the flag reports each use as `I_IDS11_PREVIEW_FEATURE` (an
`info` issue naming the upstream issue), so a report always says which parts
are preview. The writer marks preview output with an XML comment and the
schema location `http://standards.buildingsmart.org/IDS/1.1/ids.xsd`, which
buildingSMART has not published yet.

```typescript
import {
  parseIDS, writeIdsXml, validateIDS, auditIDSDocument, findIds11Features,
} from '@ifc-lite/ids';

declare const idsXml: string;
const preview = { ids11: true };

const doc = parseIDS(idsXml, { preview });
for (const use of findIds11Features(doc)) console.log(use.feature, use.path);

const audit = await auditIDSDocument(idsXml, { preview });
const report = await validateIDS(doc, accessor, { modelId: 'model', schemaVersion: 'IFC4', entityCount: 0 }, { preview });
const xml = writeIdsXml(doc, {}, { preview });
```

The nested partOf facet expresses a case IDS 1.0 cannot: "the spaces of the
storey named `01` must be named `01-…`" (#379). The partOf finds the storey,
and the nested attribute facet is a condition on that storey:

```xml
<partOf relation="IFCRELAGGREGATES">
  <entity><name><simpleValue>IFCBUILDINGSTOREY</simpleValue></name></entity>
  <attribute>
    <name><simpleValue>Name</simpleValue></name>
    <value><simpleValue>01</simpleValue></value>
  </attribute>
</partOf>
```

Only the candidates in the table are modelled (`IDS11_PREVIEW_FEATURES`
lists them with their upstream sources); any other 1.1 proposal, for example
another `partOf` relation or an inverse `partOf`, is not modelled as a
preview feature. Where upstream is still undecided on a modelled candidate, the
preview takes the most conservative reading, described in the source
comments: `packages/ids/src/preview/partof-nested.ts` for nested `partOf`
facets (presence plus value, no cardinality) and
`packages/ids/src/preview/tolerance.ts` for the #418 tolerance (fixed, not
configurable, equality only).

## Viewer Integration

In the IFClite viewer, IDS validation is integrated through the Data validation panel's IDS validation entry:

1. **Load IDS** - Drag and drop an `.ids` XML file
2. **Run Validation** - Click validate to check the loaded model(s) against IDS rules
3. **Browse Results** - View pass/fail per specification and per entity
4. **3D Highlighting** - Failed entities are highlighted in red in the 3D view
5. **Filter** - Show all entities, only failed, or only passed
6. **Navigate** - Click a failed entity to zoom to it in 3D
7. **Export BCF** - Turn validation failures into BCF topics (see [BCF](bcf.md#ids-validation-reports-as-bcf))
8. **Re-run** - After editing the model, the header's Re-run button repeats the check with the same IDS against the same model the report describes. **Clear results** returns to the pre-run card and keeps the IDS loaded; **Unload IDS** removes both

To correct failures, select a failed specification whose requirement names an exact property and choose **Correct**. Enter the value as the IDS states it (base SI units) and pick the failed elements. **Review as changes** shows each element's stored value and the typed value it would get, scaled into the model's units; apply it from the review and use **Re-run validation** on the receipt to see the before and after counts per specification. **Apply to N entities** writes directly and re-runs validation, without a review or receipt. See [Reviewed table, bulk and IDS corrections](mutations.md#reviewed-table-bulk-and-ids-corrections).

No `.ids` file to hand? With no model of your own open, the empty panel's **Try with demo data** loads the demo project and the IDS written for it.

The [viewer assistant](viewer-assistant.md#reviewed-ids-rule-and-report-drafts) can also draft IDS specifications, information rules and report outlines. It runs the native IDS audit and a dry run on the loaded models before a draft can be saved into this panel's libraries, and keeps requirements no check can cover as explicit unsupported items.

Checks do not automatically create saved reports. To keep a completed IDS or information-validation result, choose **Save report** in its results toolbar. **Saved reports** holds the evidence from that run, including its evaluated model names and fingerprints. The same result can be saved once; later runs can be saved separately. Unsaved results last only for the current session and are replaced by a later completed run or cleared with the results.

### Manual validation

Some checks are done by eye rather than by a rule: the model was uploaded to the CDE on time, objects sit on the right storey. The Data validation panel's third tab, **Manual validation**, holds a checklist of groups of such checks. Each check takes **Pass**, **Fail** or **Warning** and an optional comment; a check with no verdict shows as **Not checked**. Each group has a ring chart and there is an overall ring; a warning is counted on its own and never as a pass.

**Edit checklist** adds, renames, reorders and deletes groups and checks. **Save .checklist.json** downloads the structure only (never the answers), so one file can be reused on every model; **Open .checklist.json** and **Recent checklists** load one back. Answers are stored in the browser per model, keyed by the model file's identity, so they come back when the same file is loaded again; with several models loaded, a picker chooses which one is being checked. Manual results are kept apart from IDS and information-validation reports and never replace them. To put them in a report, add a **Validation report** block to a [document](documents.md) and choose the saved or live manual report as its source.

Validation runs in a Web Worker so the UI stays responsive during large runs, with an automatic fallback to in-process validation if the worker is unavailable.

### Display Options

| Option | Default | Description |
|--------|---------|-------------|
| Highlight failed | On | Red highlight on failed entities in 3D |
| Highlight passed | Off | Green highlight on passed entities in 3D |
| Filter mode | All | Show all, failed only, or passed only |
| Locale | Viewer language | Language for validation messages: follows the viewer language for EN, DE, FR, IT and RU; any other language uses EN |

## Key Types

| Type | Description |
|------|-------------|
| `IDSDocument` | Parsed IDS file with info and specifications |
| `IDSSpecification` | A single validation rule with applicability and requirements |
| `IDSFacet` | Entity, Attribute, Property, Classification, Material, or PartOf |
| `IDSConstraint` | Simple, Pattern, Enumeration, or Bounds value matcher |
| `IDSValidationReport` | Complete validation results with per-entity details |
| `IDSEntityResult` | Pass/fail result for a single entity with failure details |


## Saved workflows and retained reports

[Session automation](flow.md#file-slots-reports-and-portability) can run several
enabled IDS or information-validation jobs over explicitly selected models and
retain each completed native report. IDS evaluates each target model separately:
a job targeting several models produces adjacent model reports rather than a
merged fictitious IFC model or an averaged pass rate. Information rule sets
evaluate their targeted federation as one job. Validation uses current effective
property/entity edits, preserving the same native evaluator semantics.

### Validate a filtered population

Enable **Filter objects before validation** in the IDS panel to choose objects
with the same Rules filters used by Search. Filters narrow the selected model
before the IDS applicability rules run; they do not modify the IDS file. For
example, combine the wall class with a project property that identifies new
construction to exclude existing walls from this run.

The controls apply to the next run. A completed report keeps its original scope.
Filtered results carry a candidate-count note in the panel, JSON and HTML
exports, BCF description, and saved document/PDF reports. A passing filtered
result does not establish compliance for the whole model. Disable the filter to
validate the entire selected model again.
