# @ifc-lite/lists

Install this package to build a list definition in your own UI. For a list people read use `ifc-lite schedule`; for raw rows use `ifc-lite export --format csv`. Define a list once (entity types, Rules filter groups, columns, grouping) and execute it against model data to get typed rows, group summaries, and CSV output. The viewer evaluates Rules filters before the provider-only Lists engine builds rows.

## Install

```bash
npm install @ifc-lite/lists
```

## Usage

```ts
import { executeList, listResultToCSV, LIST_PRESETS } from '@ifc-lite/lists';
import type { ListDataProvider } from '@ifc-lite/lists';

// Bridge your data source (IfcDataStore, a server API, IndexedDB, ...)
// to the engine by implementing ListDataProvider.
// The host supplies `provider`. For a STEP store, start from parseModel after report.completeness === 'complete'.
declare const provider: ListDataProvider;

// LIST_PRESETS includes ready-made schedules (for example a Wall Schedule)
const result = executeList(LIST_PRESETS[0], provider);
console.log(result.rows);

const csv = listResultToCSV(result);
```

Providers can supply the optional `getPropertySetsByName` and `getQuantitySetsByName` methods for exact occurrence set names. The full-read methods also serve pattern matches and providers without the optional methods.

## Features

- `ListDefinition`: entity types, Rules `FilterGroup[]`, columns, grouping, or an explicit express-ID scope per model
- Column sources (`ColumnDefinition.source`): entity attributes, property sets, quantity sets, materials, classifications, spatial containers (immediate container, storey, building, site, project), source model, location zones (`zone`), world coordinates or rendered triangle count (`geometry`: World X/Y/Z or `TriangleCount`), and the element's custom grouping (`customGrouping`)
- Viewer filtering uses `@ifc-lite/rules` for `groups`. The provider-only `executeList` projects an already-filtered source set and rejects nonempty Rules filters, so callers cannot silently skip them.
- `migrateLegacyListDefinition` converts v1 JSON and earlier provider-only rows to `groups`: a property comparison becomes a `property` rule and every other Lists predicate a `listCondition` rule the Lists engine answers (`listConditionMatcher(provider)`). Only unreadable data stays in `unreadableConditions`. A repeated column id gets a fresh `<id>-<n>` id; the first keeps its id, so `grouping` and `sortBy` still name the same column. `legacyConditions` is for provider-only `executeList` callers (the SDK's flat conditions).
- Property and quantity columns accept a `/regex/` set or property name (for example `/^Pset_.*Common$/`) and take the first match (`compileNameMatcher`, `isNamePattern`). Unsafe patterns are rejected with an error.
- Grouping with per-group summaries (`summariseListRows`)
- `discoverColumns` finds available columns from the actual model data
- CSV export with formula-injection guarding (`listResultToCSV`)
- `LIST_PRESETS` with common schedules

## Links

- Docs: https://ifclite.dev/docs/
- Source: https://github.com/LTplus-AG/ifc-lite

## License

MPL-2.0
