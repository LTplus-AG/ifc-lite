# Lenses

> In the viewer this function is called **Color by**: a button on the Home tab and a panel on the right edge. A saved lens is called a coloring there.

Lenses are rule-based 3D filters: they colorize, hide, or ghost entities based on what the model data says about them. The `@ifc-lite/lens` package evaluates a lens against model data and produces a color map you can apply to any renderer, plus counts and legends for UI.

## How It Works

A **lens** is a named set of rules. Each **rule** has:

- **Groups** - `FilterGroup[]` conditions from `@ifc-lite/rules`, the same selector as Search and Lists. The host evaluates them and passes each rule's matched global IDs to `evaluateLens`
- **Action** - `colorize`, `hide`, or `transparent`
- **Color** - A hex color used by `colorize` and `transparent`

`evaluateLens` checks each entity in the lens's population (every entity, or only the members of a captured scope, see below) against the enabled rules' matched IDs in order; the first matching rule wins. Entities in the population that match no rule are **ghosted** (a faint neutral color) so the matches stand out. A lens with no enabled rules returns empty maps: nothing is colored, hidden or ghosted.

Alternatively, a lens can use **auto-color**: instead of hand-written rules, it groups entities by the distinct values of one data source (IFC class, a property, a material, ...) and assigns each group a color automatically, producing a legend.

## Quick Start

```typescript
import { evaluateAutoColorLens, type LensDataProvider } from '@ifc-lite/lens';

// A small model with two walls and a door. Replace this adapter with yours.
const classes = new Map([[11, 'IfcWall'], [12, 'IfcDoor'], [13, 'IfcWall']]);
const provider: LensDataProvider = {
  getEntityCount: () => classes.size,
  forEachEntity: visit => classes.forEach((_, id) => visit(id, 'model-a')),
  getEntityType: id => classes.get(id),
  getPropertyValue: () => undefined,
  getPropertySets: () => [],
};

const result = evaluateAutoColorLens({ source: 'ifcType' }, provider);
for (const entry of result.legend) {
  console.log(entry.name, entry.count, result.ruleEntityIds.get(entry.id));
}
```

Expect `IfcWall 2 [11, 13]` followed by `IfcDoor 1 [12]`. The two walls
share a color. Use each legend entry’s `id` to find the members of that group
in the same result. Colors and generated IDs follow group size, so a value
can move to a different color after a model change.

The `provider` is a `LensDataProvider`, an adapter interface over your parsed model data (entity types, property values, materials, and so on), so the package is renderer- and parser-agnostic.

A saved `Lens.capturedScope` pins exact selected or visible members at capture time. It applies to manual rules, their unassigned context, and automatic color buckets; later selection and visibility changes do not change the captured population. For automatic color, pass the same metadata as the optional third argument to `evaluateAutoColorLens(spec, provider, capturedScope)`. A provider serving a captured lens must implement `resolveCapturedScope(scope)` and return its validated native global IDs. A provider without that capability refuses the run.

The shared Rules `resolveCapturedEntityScope` validates the full source identity and every member before evaluation. Missing or ambiguous files, replaced source bytes, deleted members, and reused authored IDs refuse rather than becoming an unscoped lens. Authored members also need their original authored record creation identity; reconstructing a view without that identity requires a new capture. Normal authored edits and delete undo retain membership.

## Built-in Lenses

`BUILTIN_LENSES` ships eight presets:

| Id | Name | What it does |
|----|------|--------------|
| `lens-by-class` | By IFC Class | Auto-colors every entity by its IFC class |
| `lens-structural` | Structural | Columns, beams, slabs, footings in distinct colors |
| `lens-envelope` | Building Envelope | Roofs, curtain walls, windows, doors, walls |
| `lens-openings` | Openings & Circulation | Doors, windows, stairs, ramps, railings |
| `lens-auto-material` | By Material | Auto-colors by material name |
| `lens-by-stage` | By Stage | Auto-colors vendor `CESIUM.Stage` property values |
| `lens-by-model` | By Model | Auto-colors by source model (federation) |
| `lens-by-zone` | By Zone | Auto-colors by IfcZone/IfcGroup membership |

## Rule Filters

The viewer Lens editor now authors `FilterGroup[]` chips using the same selector
as Search and Lists. Saved v1 `criteria` are converted when their meaning is
exactly representable; other saved conditions remain visible with a warning
until the user explicitly replaces them. For programmatic evaluation, pass a
map of rule IDs to selected global IDs as the required third argument to
`evaluateLens`. Missing rule IDs match nothing. The viewer keeps the saved v1
criteria shape private to its JSON migration path; the published Lens package
exposes only shared group based manual rules.

## Lenses as custom groupings

Because a rule-based Lens gives every element to the first rule it matches, its
rule names form an exclusive, one-level classification. The viewer reuses them
everywhere a filter is authored: add a **Custom grouping** rule in the search
filter, a clash set, a list scope, a validation rule or another Lens, pick the
Lens, then pick the groups (rule names) to keep or exclude. The rule is
`customGrouping` from `@ifc-lite/rules`; hosts pass the definitions on
`EvaluatorModel.customGroupings`.

A reference stores the Lens id and name. An existing Lens with that id wins,
even if it was renamed; only when no Lens has the id does the name decide, and
then it must match exactly one Lens (trimmed, case-insensitive). So a Lens file
imported into another project still resolves. A disabled rule keeps its name
but has no members, and its action (colour, hide, transparent) does not change
membership. An unknown Lens or group matches nothing and the chip says so; a
Lens that reaches itself through its own rules is refused.

## Worked Example: Color by Fire Rating

Hand-authored groups, one rule per rating value you care about:

```typescript
import { evaluateLens, type Lens } from '@ifc-lite/lens';

const fireLens: Lens = {
  id: 'fire-rating',
  name: 'Fire Rating',
  rules: [
    {
      id: 'fr-90',
      name: 'REI 90',
      enabled: true,
      groups: [{
        combinator: 'AND',
        rules: [{
          kind: 'property', setName: 'Pset_WallCommon', setNameKind: 'literal',
          propertyName: 'FireRating', propertyNameKind: 'literal', op: 'eq', value: '90',
        }],
      }],
      action: 'colorize',
      color: '#E53935',
    },
    // ...more rules for other rating values
  ],
};

// Suppose the host matched global IDs 11 and 13 for this rule.
const selectedByRule = new Map([['fr-90', new Set([11, 13])]]);
const result = evaluateLens(fireLens, provider, selectedByRule);
console.log(result.ruleCounts.get('fr-90')); // 2 if both IDs are in scope
```

For a real check, evaluate each rule’s groups with `@ifc-lite/rules` and
replace the example set with the matched global IDs. The label **REI 90**
does not determine the filter value. This example looks for `90`. If your
model stores `REI 90`, change the value to match.

To see which ratings the model actually contains, use auto-color with a
provider that reads the property values.

```typescript
import { evaluateAutoColorLens, type AutoColorSpec } from '@ifc-lite/lens';

const spec: AutoColorSpec = {
  source: 'property',
  psetName: 'Pset_WallCommon',
  propertyName: 'FireRating',
};

const result = evaluateAutoColorLens(spec, provider);

result.legend; // [{ id, name, color, count }, ...] one entry per distinct rating
```

Auto-color groups entities by value, assigns colors in descending order of
group size and normally ghosts entities without a value. An element with
several materials can appear in multiple legend counts. The first of those
groups supplies its displayed color. Use `result.colorMap.size` for the
number of painted entities, including ghosts.

`AutoColorSpec.source` accepts `ifcType`, `attribute`, `property`, `quantity`, `classification`, `material`, `model`, or `group`.

Property set and property names are matched as exact strings against whatever the model actually contains; use discovery (below) to find the real names first.

## Discovering What a Model Contains

To populate a lens editor UI:

```typescript
import { discoverClasses, discoverDataSources } from '@ifc-lite/lens';

const classes = discoverClasses(provider);
// sorted unique IFC class names present in the model

const sources = discoverDataSources(provider, { properties: true, materials: true });
// samples entities to list available psets, qsets, classification systems, materials
```

## Applying Results to the Renderer

`result.colorMap` is a `Map<number, [r, g, b, a]>` with components in the 0-1 range, which is exactly what `SceneContents.setColorOverrides` in `@ifc-lite/renderer` accepts:

```typescript
import { evaluateAutoColorLens, BUILTIN_LENSES } from '@ifc-lite/lens';

const lens = BUILTIN_LENSES.find(item => item.id === 'lens-by-class');
if (!lens?.autoColor) throw new Error('Expected the By IFC Class preset');
const lensResult = evaluateAutoColorLens(lens.autoColor, provider, lens.capturedScope);

// scene is a SceneContents, from renderer.getScene()
scene.setColorOverrides(lensResult.colorMap, device, pipeline);
```

Keep the overrides in place while the lens is active. When the user turns
it off, call `scene.clearColorOverrides()` and restore any visibility
changes your host made for the lens.

If **By IFC Class** gives an empty map, check the evaluator first. The
preset has `autoColor` and an empty `rules` array, so `evaluateLens` has
no rules to apply. For a manual preset such as **Structural**, use
`evaluateLens` with the host’s matches keyed by rule ID. If everything is
ghosted, check that the map uses IDs like `col` and `beam` and that its
sets contain the same numeric global IDs the provider iterates.

Color overrides are shaded from a per-entity color table during opaque model draws, so the base model is never modified or copied. An eligible opaque mesh that streams in after the call is painted too; `hiddenIds` is applied separately through your visibility mechanism. Ghosted (unmatched) entries carry a shared ghost color you can detect with `isGhostColor` if you want to filter them out of legends.

This is exactly how the viewer wires it: the Color by panel evaluates the active lens, pushes `colorMap` into the store, and the geometry streaming hook calls `scene.setColorOverrides` on the next frame. See [Rendering](rendering.md) for the renderer setup.

## Key Exports

| Export | Description |
|--------|-------------|
| `evaluateLens(lens, provider, matchedByRule)` | Apply rule actions to shared evaluator global-ID sets; returns `LensEvaluationResult` |
| `evaluateAutoColorLens(spec, provider, capturedScope?)` | Group-by-value colorization with legend and optional captured membership |
| `discoverClasses(provider)` / `discoverDataSources(provider, categories)` | Populate editor UIs |
| `BUILTIN_LENSES` | The eight built-in presets |
| `hexToRgba` / `rgbaToHex` / `uniqueColor` / `isGhostColor` / `GHOST_COLOR` | Color helpers |
| `AUTO_COLOR_SOURCES` / `COMMON_IFC_CLASSES` / `ENTITY_ATTRIBUTE_NAMES` / `IFC_SUBTYPE_TO_BASE` / `LENS_PALETTE` | Constants for editor UIs |

Key types: `Lens`, `LensRule`, `AutoColorSpec`, `AutoColorLegendEntry`, `AutoColorEvaluationResult`, `LensEvaluationResult`, `LensDataProvider`, `RGBAColor`, `DiscoveredLensData`.

## Construction-stage tagging

In **Author → Bulk Edit**, choose **Construction stage preset**. It targets the current selection and prepares an integer `CESIUM.Stage` property, initially `1`. Review the selection and value before applying. Assignments support workspace undo and are preserved in exported IFC. Select the **By Stage** Lens to color the assigned stages; unassigned elements are ghosted.

`CESIUM.Stage` is vendor metadata, separate from standard IFC tasks and schedules. The preset and Lens adapt the workflow published by the [GeoBIM MPL fork](https://github.com/christof2304/ifc-lite/releases/tag/geobim-2026-09-24), using IFClite's existing editing and visualization paths.
