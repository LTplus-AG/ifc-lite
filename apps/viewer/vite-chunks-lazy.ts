/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Non-recursive lazy chunk groups that `boot` defers to in `vite-chunks.ts`.
 *
 * Rolldown's `$initial` tag includes unused re-exports of side-effect-free
 * barrels (`@ifc-lite/data`, `@ifc-lite/parser`, `@ifc-lite/flow`,
 * `@ifc-lite/clash`, `@ifc-lite/rules`, `@ifc-lite/lists`, `@ifc-lite/lens`).
 * Grouping those packages' lazy engines and generated schema tables here keeps
 * them out of the `boot` chunk while leaving tiny startup-used helpers in
 * `boot`. `audit-viewer-eager.mjs --expect-lazy` and `check-startup-chunks.mjs`
 * fail the build if startup code actually imports a symbol from any of these.
 */

/** Generated IFC schema tables and registries, loaded on demand after a model arrives. */
export const schemaTablesChunkGroup = {
  name: 'schema-tables',
  priority: 50,
  includeDependenciesRecursively: false,
  test: new RegExp([
    '/packages/data/(?:src|dist)/ifc-schema/(?:generated/(?!entity-names\\.)[^/]+|attribute-xsd-types|descendants|entity-attribute-names|entities-ifc4-express|entities-by-version)\\.(?:ts|js)$',
    '|/packages/parser/(?:src|dist)/(?:generated/|ifc-schema\\.|schema-exports\\.|schema-entity-name\\.)',
  ].join('')),
};

/** Main-thread IFC parser and on-demand extractors not used before a model loads. */
export const parserLazyChunkGroup = {
  name: 'parser-lazy',
  priority: 50,
  includeDependenciesRecursively: false,
  test: new RegExp([
    '/packages/parser/(?:src|dist)/(?:',
    'ifc-parser|parse-model|columnar-parser(?:-[^/]+)?|columnar-store-builder|columnar-entity-preparation|data-store-accessors',
    '|scan-worker-source|entity-scanner|entity-refs-from-index|on-demand-extractors',
    '|property-extractor|quantity-extractor|relationship-extractor|spatial-hierarchy-builder',
    '|material-(?:extractor|definitions|members|overlay|volumes)|classification-(?:extractor|usage-tree)',
    '|current-(?:type-quantities|occurrence-quantities|type-relationships|property-sets|property-record|project-units)',
    '|defined-set-order|quantity-collect|property-(?:definition-refs|definition-members|value-parser|complex-value)',
    '|complex-property-store|predefined-property-set|occurrence-quantity-read-error',
    '|effective-(?:entity-record|metadata-record|relationship-overlay|structural-view|storey)',
    '|relationship-schema-slots|metadata-edit-value|schedule-(?:extractor|serializer)|iso8601-duration',
    '|cost(?:-reader)?|structural-(?:extractor|counterparts|consistency(?:-facts)?|glyphs)',
    '|query-backend-maps|identity-hints|drop-census',
    ')\\.(?:ts|js)$',
  ].join('')),
};

/** Workflow execution runtime (`@ifc-lite/flow`); startup only persists saved flow documents. */
export const flowRuntimeChunkGroup = {
  name: 'flow-runtime',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/flow\/(?:src|dist)\/(?:scheduler|checkpoint-record|lift|table|availability|orphans|wiring|introspect|prepare|tracking-progress|registry|values|order|secret-refs)\.(?:ts|js)$/,
};

/** Clash geometry engine and Plato table (`@ifc-lite/clash`); startup only holds slice state/presets. */
export const clashEngineChunkGroup = {
  name: 'clash-engine',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/clash\/(?:src|dist)\/(?:engine|engine-ts\/[^/]+|contact\/[^/]+|triage|run-document[^/]*|run-compare|lifecycle|revision|duplicates|duplicate-sets|export\/[^/]+)\.(?:ts|js)$/,
};

/** Filter and rule evaluation engines (`@ifc-lite/rules`); startup only holds shape guards and empty defaults. */
export const rulesEngineChunkGroup = {
  name: 'rules-engine',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/rules\/(?:src|dist)\/(?:engine\/[^/]+|ids\/[^/]+|rule-set\/[^/]+|filter\/(?:filter-group-rule|filter-evaluate[^/]*|filter-match|filter-iteration[^/]*|filter-storey|read-subject|read-measure-subject|subject-match|effective-filter-fields|entity-predefined-type|lens-material-names))\.(?:ts|js)$/,
};

/** List evaluation engine (`@ifc-lite/lists`); startup only decodes saved list definitions. */
export const listsEngineChunkGroup = {
  name: 'lists-engine',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/lists\/(?:src|dist)\/(?:engine|column-values|conditions|presets|grouping|material-layers|discovery|source-set|entity-attributes|geometry-column|opening-dimension|condition-inherit|condition-value-kind|classification-system|list-condition-matcher|model-tag-scope|name-pattern)\.(?:ts|js)$/,
};

/** Lens evaluation engine (`@ifc-lite/lens`); startup only holds preset definitions and saved state. */
export const lensEngineChunkGroup = {
  name: 'lens-engine',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/lens\/(?:src|dist)\/(?:engine|auto-color-values|discovery|scoped-provider)\.(?:ts|js)$/,
};

export const lazyBarrelChunkGroups = [
  schemaTablesChunkGroup,
  parserLazyChunkGroup,
  flowRuntimeChunkGroup,
  clashEngineChunkGroup,
  rulesEngineChunkGroup,
  listsEngineChunkGroup,
  lensEngineChunkGroup,
] as const;
