/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Non-recursive lazy chunk groups that `boot` defers to in `vite-chunks.ts`,
 * paired with their self-contained startup core allowlists (the same pattern
 * `drawing2dCoreChunkGroup` / `drawing2dChunkGroup` uses in `vite-chunks.ts`).
 *
 * Rolldown's `$initial` tag includes unused re-exports of side-effect-free
 * barrels (`@ifc-lite/data`, `@ifc-lite/parser`, `@ifc-lite/flow`,
 * `@ifc-lite/clash`, `@ifc-lite/rules`, `@ifc-lite/lists`, `@ifc-lite/lens`).
 * Claiming each package's tiny startup-used leaves in a higher-priority core
 * group (NOT in `bootDefersTo`) and claiming ALL remaining files of the package
 * in its catch-all lazy group (IN `bootDefersTo`) guarantees that:
 * - startup helpers stay in `boot`;
 * - no non-startup file in these packages can leak into an upper-layer chunk
 *   and create a cross-chunk circular dependency (`Class extends value undefined`).
 */

type BundleChunkLike = { name?: string; imports?: string[] };

function packageCoreGroup(name: string, pkg: string, modules: readonly string[], priority = 55) {
  const escaped = modules.map((module) => module.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
  return {
    name,
    priority,
    includeDependenciesRecursively: false,
    test: new RegExp(`/packages/${pkg}/(?:src|dist)/(?:${escaped.join('|')})\\.(?:ts|js)$`),
  };
}

/** Generated IFC schema tables and registries, loaded on demand after a model arrives. */
export const schemaTablesChunkGroup = {
  name: 'schema-tables',
  priority: 60,
  includeDependenciesRecursively: false,
  test: new RegExp([
    '/packages/data/(?:src|dist)/ifc-schema/(?:generated/(?!entity-names\\.)[^/]+|attribute-xsd-types|descendants|entity-aliases|entity-attribute-names|entities-ifc4-express|entities-by-version|ifc4-express-corrections|table-codec)\\.(?:ts|js)$',
    '|/packages/parser/(?:src|dist)/(?:generated/(?!serializers\\.|index\\.|test-compile\\.)|ifc-schema\\.|schema-exports\\.|schema-entity-name\\.|schema-family\\.)',
  ].join('')),
};

/** Self-contained startup leaves of `@ifc-lite/parser` (claimed into `boot`). */
export const parserCoreModules = [
  'aggregate-parent', 'attribute-helpers', 'block-ref-bloom', 'block-store', 'checked-byte-span',
  'compact-entity-index-columns', 'compact-entity-index-membership', 'compact-entity-index-pack', 'compact-entity-index',
  'conversion-factor-scale', 'declared-length-unit', 'decoded-step-kind', 'deterministic-global-id',
  'effective-spatial-edges', 'effective-spatial-members', 'entity-extractor', 'entity-source', 'entity-type-lookup',
  'express-id',
  'georef-candidates', 'georef-coordinate-operation', 'georef-epset', 'georef-extractor',
  'georef-map-conversion', 'georef-name-filter', 'georef-owner', 'georef-projected-crs', 'georef-transform',
  'ifc-input-error', 'ifcx-classification-marker', 'ifcx-data-store', 'ifczip',
  'lazy-by-type-map', 'length-unit-source', 'lz4-block', 'map-unit-label',
  'on-demand-cache', 'on-demand-georeferencing', 'owning-project',
  'project-unit-set', 'project-unit-walk', 'project-units-symbols', 'project-units',
  'property-definition-value',
  'quantity-scale', 'record-width',
  'schedule-task-products', 'schedule-types',
  'source-bytes-contract', 'source-bytes', 'source-compress', 'source-header',
  'step-entity-parameters', 'step-lexing', 'step-ref-attribute', 'step-trivia',
  'survey-length-units', 'synthetic-data-store', 'table-data-store-accessors', 'tabular-data-store',
  'unit-by-name', 'unit-extractor', 'unit-record-text', 'unit-record-type', 'wasm-source-limit',
] as const;
export const parserCoreChunkGroup = packageCoreGroup('parser-core', 'parser', parserCoreModules);

/** `.ifcZIP` extraction + ZIP preflight (statically imports `jszip`), loaded only when opening a zip archive. */
export const ifczipExtractChunkGroup = {
  name: 'ifczip-extract',
  priority: 52,
  includeDependenciesRecursively: false,
  test: /\/packages\/parser\/(?:src|dist)\/(?:ifczip-extract|zip-entry|zip-structure)\.(?:ts|js)$/,
};

/** Small georef/scan parser helpers (`lazy-by-type-scan`, `source-project-length-unit`) shared without pulling full `parser-lazy`. */
export const parserGeorefHelpersChunkGroup = {
  name: 'parser-georef-helpers',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/parser\/(?:src|dist)\/(?:lazy-by-type-scan|source-project-length-unit)\.(?:ts|js)$/,
};

/** Main-thread IFC parser and on-demand extractors not used before a model loads. */
export const parserLazyChunkGroup = {
  name: 'parser-lazy',
  priority: 45,
  includeDependenciesRecursively: false,
  test: /\/packages\/parser\/(?:src|dist)\//,
};

/** Self-contained startup leaves of `@ifc-lite/flow` (saved flow document persistence). */
export const flowCoreModules = ['digest', 'document', 'tracking'] as const;
export const flowCoreChunkGroup = packageCoreGroup('flow-core', 'flow', flowCoreModules);

/** Workflow execution runtime (`@ifc-lite/flow`); startup only persists saved flow documents. */
export const flowRuntimeChunkGroup = {
  name: 'flow-runtime',
  priority: 45,
  includeDependenciesRecursively: false,
  test: /\/packages\/flow\/(?:src|dist)\//,
};

/** Self-contained startup leaves of `@ifc-lite/clash` (slice state, presets, grouping projection). */
export const clashCoreModules = [
  'analysis', 'disciplines', 'exclude', 'grouping-cluster', 'grouping-subcells', 'grouping',
  'math/generated/plato.g', 'math/vec3', 'object-identity', 'selectors', 'types', 'union-find',
] as const;
export const clashCoreChunkGroup = packageCoreGroup('clash-core', 'clash', clashCoreModules);

/** Clash geometry engine, adapters, and comparison/export runtime (`@ifc-lite/clash`). */
export const clashEngineChunkGroup = {
  name: 'clash-engine',
  priority: 45,
  includeDependenciesRecursively: false,
  test: /\/packages\/clash\/(?:src|dist)\//,
};

/** Self-contained startup leaves of `@ifc-lite/rules` (filter shape guards, empty defaults, unit helpers). */
export const rulesCoreModules = [
  'filter/captured-scope', 'filter/empty-filter-group', 'filter/filter-custom-grouping',
  'filter/filter-group-rule-shape', 'filter/filter-groups', 'filter/filter-list-condition',
  'filter/filter-model-fact', 'filter/filter-ops', 'filter/filter-rule-guards', 'filter/filter-rules',
  'filter/legacy-operator-adapters', 'filter/measure-units', 'filter/model-tag', 'filter/subject-read-options',
] as const;
export const rulesCoreChunkGroup = packageCoreGroup('rules-core', 'rules', rulesCoreModules);

/** Filter, IDS, and rule-set evaluation engines (`@ifc-lite/rules`). */
export const rulesEngineChunkGroup = {
  name: 'rules-engine',
  priority: 45,
  includeDependenciesRecursively: false,
  test: /\/packages\/rules\/(?:src|dist)\//,
};

/** Self-contained startup leaves of `@ifc-lite/lists` (saved list decoding and legacy migration). */
export const listsCoreModules = ['legacy-condition-migration', 'name-pattern', 'types', 'unique-column-ids'] as const;
export const listsCoreChunkGroup = packageCoreGroup('lists-core', 'lists', listsCoreModules);

/** List evaluation engine (`@ifc-lite/lists`); startup only decodes saved list definitions. */
export const listsEngineChunkGroup = {
  name: 'lists-engine',
  priority: 45,
  includeDependenciesRecursively: false,
  test: /\/packages\/lists\/(?:src|dist)\//,
};

/** Self-contained startup leaves of `@ifc-lite/lens` (preset definitions and types). */
export const lensCoreModules = ['presets', 'types'] as const;
export const lensCoreChunkGroup = packageCoreGroup('lens-core', 'lens', lensCoreModules);

/** Lens evaluation engine (`@ifc-lite/lens`); startup only holds preset definitions and saved state. */
export const lensEngineChunkGroup = {
  name: 'lens-engine',
  priority: 45,
  includeDependenciesRecursively: false,
  test: /\/packages\/lens\/(?:src|dist)\//,
};

/** Core groups NOT in `bootDefersTo` so `boot` claims their `$initial` startup leaves. */
export const lazyBarrelCoreChunkGroups = [
  parserCoreChunkGroup,
  flowCoreChunkGroup,
  clashCoreChunkGroup,
  rulesCoreChunkGroup,
  listsCoreChunkGroup,
  lensCoreChunkGroup,
] as const;

/** Lazy groups IN `bootDefersTo` that claim every non-core file of these packages. */
export const lazyBarrelChunkGroups = [
  schemaTablesChunkGroup,
  ifczipExtractChunkGroup,
  parserGeorefHelpersChunkGroup,
  parserLazyChunkGroup,
  flowRuntimeChunkGroup,
  clashEngineChunkGroup,
  rulesEngineChunkGroup,
  listsEngineChunkGroup,
  lensEngineChunkGroup,
] as const;

/** Core/lazy family descriptors verified for self-containment by `vite-chunks.test.ts`. */
export const lazyBarrelChunkFamilies = [
  { pkg: 'parser', core: parserCoreChunkGroup, coreModules: parserCoreModules, lazy: parserLazyChunkGroup },
  { pkg: 'flow', core: flowCoreChunkGroup, coreModules: flowCoreModules, lazy: flowRuntimeChunkGroup },
  { pkg: 'clash', core: clashCoreChunkGroup, coreModules: clashCoreModules, lazy: clashEngineChunkGroup },
  { pkg: 'rules', core: rulesCoreChunkGroup, coreModules: rulesCoreModules, lazy: rulesEngineChunkGroup },
  { pkg: 'lists', core: listsCoreChunkGroup, coreModules: listsCoreModules, lazy: listsEngineChunkGroup },
  { pkg: 'lens', core: lensCoreChunkGroup, coreModules: lensCoreModules, lazy: lensEngineChunkGroup },
] as const;

const LAZY_BARREL_CHUNK_NAMES = new Set<string>(lazyBarrelChunkGroups.map((group) => group.name));

/**
 * Build-time cycle guard for `lazyBarrelChunkGroups`: fails the bundle if any
 * `schema-tables`, `parser-lazy`, `flow-runtime`, `clash-engine`, `rules-engine`,
 * `lists-engine`, or `lens-engine` chunk participates in a multi-chunk static
 * import cycle. Benign vendor-internal cycles (e.g. `apache-arrow`) are ignored.
 */
export function assertNoLazyBarrelCycles(bundle: Record<string, BundleChunkLike>): void {
  const files = Object.keys(bundle);
  let nextIndex = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const offending: string[] = [];

  for (const root of files) {
    if (idx.has(root)) continue;
    const work: Array<{ node: string; next: number; edges: readonly string[] }> = [
      { node: root, next: 0, edges: bundle[root]?.imports ?? [] },
    ];
    idx.set(root, nextIndex);
    low.set(root, nextIndex);
    nextIndex++;
    stack.push(root);
    onStack.add(root);

    while (work.length > 0) {
      const frame = work[work.length - 1];
      if (frame.next < frame.edges.length) {
        const target = frame.edges[frame.next++];
        if (!(target in bundle)) continue;
        if (!idx.has(target)) {
          idx.set(target, nextIndex);
          low.set(target, nextIndex);
          nextIndex++;
          stack.push(target);
          onStack.add(target);
          work.push({ node: target, next: 0, edges: bundle[target]?.imports ?? [] });
        } else if (onStack.has(target)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, idx.get(target)!));
        }
        continue;
      }
      work.pop();
      const v = frame.node;
      if (work.length > 0) {
        const parent = work[work.length - 1].node;
        low.set(parent, Math.min(low.get(parent)!, low.get(v)!));
      }
      if (low.get(v) === idx.get(v)) {
        const component: string[] = [];
        for (;;) {
          const w = stack.pop()!;
          onStack.delete(w);
          component.push(w);
          if (w === v) break;
        }
        if (component.length > 1) {
          const lazyMembers = component
            .map((file) => bundle[file]?.name)
            .filter((name): name is string => typeof name === 'string' && LAZY_BARREL_CHUNK_NAMES.has(name));
          if (lazyMembers.length > 0) {
            offending.push(`[${[...new Set(lazyMembers)].sort().join(', ')}] (${component.length} chunks: ${component.sort().slice(0, 6).join(' <-> ')}${component.length > 6 ? ', ...' : ''})`);
          }
        }
      }
    }
  }

  if (offending.length > 0) {
    throw new Error(
      `Lazy barrel chunk(s) participate in a static import cycle: ${offending.join('; ')}. `
      + 'An orphaned package module probably fell into an upper-layer chunk; keep every non-core module inside its package lazy group in apps/viewer/vite-chunks-lazy.ts.',
    );
  }
}
