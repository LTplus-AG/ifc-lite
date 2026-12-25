/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { assertNoLazyBarrelCycles, lazyBarrelChunkGroups, lazyBarrelCoreChunkGroups } from './vite-chunks-lazy';
export * from './vite-chunks-lazy';

/** Group large third-party payloads without claiming their shared dependencies. */
export function vendorChunk(id: string): string | undefined {
  // React and its DOM runtime in their own cacheable vendor chunk, outside the
  // boot chunk. React rides along so that this chunk imports nothing from boot.
  if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'react-dom';
  if (id.includes('/node_modules/jszip/')) return 'zip';
  if (id.includes('/node_modules/apache-arrow/')) return 'arrow';
  if (id.includes('/node_modules/parquet-wasm/')) return 'parquet';
  if (id.includes('/node_modules/cesium/')) return 'cesium';
  // ECharts (+ zrender) is reached through lazy chart features (#3944).
  if (id.includes('/node_modules/echarts/') || id.includes('/node_modules/zrender/')) return 'echarts';
  // three.js + addons — only the /mcp landing imports them, keep
  // the main viewer / pages off the hook.
  if (id.includes('/node_modules/three/') || id.includes('/node_modules/.pnpm/three@')) return 'three';
  return undefined;
}

/**
 * Assistant text edits share CodeMirror state. Keep its grapheme helper in the
 * same chunk so an editor import cannot make state and view depend on each other.
 */
const codemirrorStateChunkGroup = {
  name: 'codemirror-state',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/node_modules\/(?:@codemirror\/state|@marijn\/find-cluster-break)\//,
};

/** IFCX parsing, loaded when an IFCX file is opened. */
const ifcxParserChunkGroup = {
  name: 'ifcx-parser',
  priority: 100,
  includeDependenciesRecursively: false,
  test: /\/packages\/ifcx\/src\/(index|finalize|imported-[^/]*|geometry-extractor|pointcloud-extractor|generated\/[^/]*)\.(ts|js)$/,
};

/** Keep cache codecs lazy when eager code reaches the package via source fingerprints. */
const cacheIoChunkGroup = {
  name: 'ifc-cache-io',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/cache\/src\/(?:reader|writer|adapt|sections\/(?!instanced-shards)[^/]+|workers\/geometry-compression-client)\.(?:ts|js)$/,
};

/**
 * tslib's helpers are shared by eager code (Radix's scroll lock) and by lazy
 * vendors (cesium via @swc/helpers, apache-arrow). Left unclaimed, a vendor
 * group puts tslib in whichever vendor chunk reaches it first, and that whole
 * chunk becomes eager: a react bump that re-resolved Radix onto cesium's tslib
 * copy put all of cesium (~4.9 MB) on the eager path. A higher-priority,
 * non-recursive group claims tslib first, so no vendor rides along with it.
 * The boot group takes the copy startup uses; this one gathers the lazy copies.
 */
export const tslibChunkGroup = {
  name: 'tslib',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/node_modules\/tslib\//,
};

/**
 * The QuickJS runtime core, claimed before the recursive `sandbox` group can
 * pull it in (#9200). Eager code imports a little of the sandbox
 * (`SandboxAbortError`, the bridge schema), so the `sandbox` chunk is eager.
 * The sandbox reaches `quickjs-emscripten-core`, whose index statically
 * imports the ~50 KB runtime file; the recursive group put that file in the
 * eager chunk although only a script run uses it. The index stays with the
 * sandbox (eager code reaches it); the rest of the package and its FFI types
 * load with the first script run.
 */
export const quickjsRuntimeChunkGroup = {
  name: 'quickjs-runtime',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?(?:quickjs-emscripten-core\/dist\/(?!index\.mjs$)[^/]+\.mjs$|@jitl\/quickjs-ffi-types\/)/,
};

/**
 * Request validation and defaults for `bim.semantic.evaluate`, loaded only when
 * an extension invokes the capability. Claimed before the recursive `sandbox`
 * group so it stays off the eager startup bundle.
 */
const semanticRulesChunkGroup = {
  name: 'sandbox-semantic-rules',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/sandbox\/(?:src|dist)\/semantic-rules\.(?:ts|js)$/,
};

/**
 * QuickJS bridge runtime and TypeScript transpiler for the sandbox, loaded
 * only when a sandbox initializes or evaluates a script. Claimed before the
 * recursive `sandbox` group so they stay off the eager startup bundle.
 */
const sandboxRuntimeChunkGroup = {
  name: 'sandbox-runtime',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/sandbox\/(?:src|dist)\/(?:transpile|bridge|bridge-runtime|bridge-async|bridge-marshal|bridge-unmarshal|script-surfaces)\.(?:ts|js)$/,
};

/**
 * Vite's dynamic-import preload helper, claimed so it does not land in
 * whichever vendor chunk reaches it first. It did: the hosted entry
 * (`main-hosted.tsx`), whose dynamic imports are the viewer and its error
 * screen's translator, pulled
 * the 3 MB `exporters` chunk in statically just for this helper, which held
 * back the configuration request it exists to start early.
 */
const preloadHelperChunkGroup = {
  name: 'preload-helper',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /vite\/preload-helper/,
};

/** The hosted entry validates hashes before it imports the viewer and its processing client. */
const processedModelRefChunkGroup = {
  name: 'processed-model-ref',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/server-client\/src\/processed-model\.ts$/,
};

/**
 * The merged STEP export, which runs only when the user exports a federation. The viewer loads it through a dynamic
 * import of `@ifc-lite/export/merged-exporter`; left to the recursive `exporters` group it would sit in that eager
 * chunk. `merged-guid` and `merged-remap` are also used by other exporters. `merged-bake` loads with the STEP writer.
 */
export const mergedExportChunkGroup = {
  name: 'merged-export',
  priority: 50,
  includeDependenciesRecursively: false,
  test: /\/packages\/export\/src\/merged-(?!guid\.|remap\.|bake\.)[^/]*\.(ts|js)$/,
};

/**
 * Claim STEP serialization and schema-conversion tables before the recursive
 * exporters group shared by startup CSV, property and appearance helpers.
 */
export const stepExportChunkGroup = {
  name: 'step-export',
  priority: 50,
  includeDependenciesRecursively: false,
  test: new RegExp([
    '/packages/export/src/(?:',
    'schema-conver[^/]*|schema-style-flatten|generated/ifc(?:2x3|4)-required-slots',
    '|schema-calendar-date(?:s|-values)|schema-value-form-policy|schema-ifc2x3-(?:placements|style-assignments)',
    '|step-(?:collection|exporter|header|internal-pset-ids|native-set-record|overlay-entities|pass-builder|pass-source-conversion',
    '|property-set[^/]*|pset-(?:copy-on-write|live-members)|retype-type-link|shared-atom-retention|source-(?:iteration|property|save)|type-owned-quantities)',
    '|anonymize-export|ifc5-(?:exporter|step-roundtrip|step-scan|step-prune|step-ambiguous|ifcx-restore)|ifcx-(?:to-step|step-native(?:-helpers)?)|merged-bake|schema-untranslatable|section-export',
    '|schema-structural-varying-effective|schema-project-time-unit|schema-work-control-durations',
    ')\\.(?:ts|js)$',
  ].join('')),
};

/**
 * Startup: the light half of `@ifc-lite/drawing-2d` that startup code imports
 * (section config, plane math, sheet presets, PDF scale, raster sizing, DXF
 * placement). Claimed before the `drawing-2d` group below, which keeps the
 * generator, exporters and DXF reader in a lazy chunk that viewer code reaches
 * only through `loadDrawing2DHeavy()`. The boot group takes these modules
 * because this group, not the lazy `drawing-2d` one, would claim them. A member
 * that statically imports another drawing-2d module pulls it onto startup;
 * `audit-viewer-eager.mjs --expect-lazy` fails the build if it does.
 */
export const drawing2dCoreModules = [
  'types', 'section-config', 'math', 'projection-depth', 'view-plane', 'styles', 'hatch-patterns', 'storey-bands', 'xml-escape', 'pdf-scale',
  'color-raster', 'raster-core', 'cut-join-style', 'dxf/types', 'sheet/sheet-types', 'sheet/paper-sizes', 'sheet/frame-types',
  'sheet/title-block-types', 'sheet/scale-bar-types', 'sheet/scale-stamp',
  'graphic-overrides/presets', 'graphic-overrides/discipline-presets', 'graphic-overrides/rule-engine',
  'graphic-overrides/criteria-evaluator', 'graphic-overrides/ifc-type-hierarchy',
] as const;
export const drawing2dCoreChunkGroup = allowlistGroup('drawing-2d-core', drawing2dCoreModules, '/packages/drawing-2d/src/', 50);

/**
 * Lazy, apart from the generator: small helpers that report, PDF and appearance
 * code imports statically (pens, level markers, DXF text encoding, half-space
 * clipping). Without this group they would share the generator's chunk and
 * load it on those routes. Members import only core or each other.
 */
export const drawing2dLightModules = [
  'drawing-pen', 'level-markers', 'grid-symbols', 'svg-level-markers', 'svg-transform', 'dxf/encoding', 'half-space-clip',
] as const;
export const drawing2dLightChunkGroup = allowlistGroup('drawing-2d-light', drawing2dLightModules, '/packages/drawing-2d/src/', 48);

/**
 * Lazy: the rest of `@ifc-lite/drawing-2d`. Not recursive: the generator
 * imports `@ifc-lite/geometry` modules that startup code shares, and a
 * recursive group would pull them in and make this chunk eager.
 */
export const drawing2dChunkGroup = {
  name: 'drawing-2d',
  priority: 45,
  includeDependenciesRecursively: false,
  test: /\/packages\/drawing-2d\//,
};

/** A non-recursive group that claims exactly these modules under `root` (`.ts`, no query). */
function allowlistGroup(name: string, modules: readonly string[], root = '/apps/viewer/src/', priority = 40) {
  const escaped = modules.map((module) => module.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
  return { name, priority, includeDependenciesRecursively: false, test: new RegExp(`${root}(?:${escaped.join('|')})\\.ts$`) };
}

/**
 * Agent operation modules (lazy, `lib/agent-tools/operations/generated/loaders.ts`)
 * share small modules with the Drawing and Appearance panels. Left alone,
 * Rolldown gives each shared module its own chunk, and every chunk adds a name
 * to the entry's dynamic-import preload map plus its own import/export glue
 * (#10587). These allowlists keep each family in one chunk.
 *
 * A group claims a module however it is imported, so every member must contain
 * no `import()`, `?worker`/`?url` import or `new URL(...)`: otherwise the group
 * would merge a deferred boundary into every chunk that shares it.
 * src/test/vite-chunk-allowlists.test.ts checks that each member still exists.
 */
export const drawingSharedModules = [
  // Tiny runtime helpers shared between startup and lazy drawing/operation chunks; the boot group takes the startup ones.
  'components/viewer/tools/computePolygonArea', 'components/viewer/tools/formatDistance',
  'services/coordination-loader', 'lib/renderer/line-overlay-rte', 'lib/drawing/drawing-runtime',
] as const;
export const drawingSharedChunkGroup = allowlistGroup('drawing-shared', drawingSharedModules);

/** Lazy: small drawing, DXF, georef and appearance modules the Drawing panel and operations share. */
export const drawingLeavesModules = [
  'hooks/useDxfUnderlay', 'hooks/dxfUnderlayWorldLines', 'hooks/dxfUnderlayMath', 'hooks/dxfExportGeoref', 'hooks/pdfSectionLayout',
  'hooks/ingest/dxfIngest', 'lib/drawing/element-tags',
  'lib/drawing2d-markup/dimension-graphics', 'lib/geo/useAnchorGeoreference',
] as const;
const drawingLeavesChunkGroup = allowlistGroup('drawing-leaves', drawingLeavesModules);

/**
 * Lazy: capture, scan, transfer and preview workflows the Appearance panel and
 * operations share. The textured-product family stays out because the Drawing
 * panel's reference library imports it, and this group would then ride along.
 */
export const appearanceWorkflowsModules = [
  'lib/appearance/face-masks', 'lib/appearance/settings',
  'lib/appearance/appearance-native-preview', 'lib/appearance/appearance-native-scan', 'lib/appearance/appearance-native-scan-sources',
  'lib/appearance/appearance-native-capture', 'lib/appearance/appearance-native-transfer', 'lib/appearance/raster-payload',
  'lib/appearance/baked-images', 'lib/appearance/create-captured-mesh', 'lib/appearance/snapshot', 'lib/appearance/prepare-native-preview',
  'lib/appearance/pdf/page-preview', 'lib/appearance/capture/region', 'lib/appearance/capture/source', 'lib/appearance/scan/landmarks',
  'lib/appearance/scan/point-source', 'lib/appearance/scan/geometry-proof', 'lib/appearance/scan/session-source', 'lib/appearance/scan/session',
  'lib/appearance/scan/transfer-frame', 'lib/appearance/scan/prepare-transfer', 'components/viewer/appearance/scan-validation-message',
] as const;
const appearanceWorkflowsChunkGroup = allowlistGroup('appearance-workflows', appearanceWorkflowsModules);

/**
 * Tagged `$initial` but not startup code, so the boot group skips it:
 * - entry modules and the preload polyfill index.html runs first, which stay in their entry chunk;
 * - the E2E-only laz probe entry's own modules;
 * - modules reached only through a side-effect-free barrel (`@ifc-lite/ids`,
 *   `@ifc-lite/export`, `@ifc-lite/plugin-api`): `$initial` counts a barrel's
 *   unused re-exports. `audit-viewer-eager.mjs --expect-lazy` and the eager byte
 *   ceiling catch one this list misses.
 * The hosted entry is excluded with its whole graph (viewerCodeSplitting).
 */
const notBootCode = new RegExp([
  '\\.html(?:$|\\?)', 'vite/modulepreload-polyfill', '/apps/viewer/src/main\\.tsx$', '/apps/viewer/src/e2e/',
  '/packages/pointcloud/src/streaming/(?:laz-perf-loader|memo)\\.ts$',
  '/packages/ids/(?:src|dist)/(?!bridge/)', '/packages/plugin-api/dist/progress\\.js$', '/packages/export/src/section-export-entry\\.ts$',
].join('|'));

/**
 * Groups the boot group leaves their modules to: the ones that keep code off
 * startup, and the preload helper, a leaf that every entry using `import()`
 * imports (in boot, the E2E-only laz probe page would import all startup code).
 */
const bootDefersTo = new Set([
  ifcxParserChunkGroup, cacheIoChunkGroup, codemirrorStateChunkGroup, quickjsRuntimeChunkGroup, sandboxRuntimeChunkGroup,
  semanticRulesChunkGroup, mergedExportChunkGroup, stepExportChunkGroup, drawing2dLightChunkGroup, drawing2dChunkGroup,
  drawingLeavesChunkGroup, appearanceWorkflowsChunkGroup, preloadHelperChunkGroup, ...lazyBarrelChunkGroups,
]);

/** Every group below the boot group, in declaration order (Rolldown's tie-break for equal priority). */
const chunkGroups = [
  ifcxParserChunkGroup, cacheIoChunkGroup, tslibChunkGroup, codemirrorStateChunkGroup,
  quickjsRuntimeChunkGroup, sandboxRuntimeChunkGroup, semanticRulesChunkGroup, mergedExportChunkGroup, stepExportChunkGroup,
  preloadHelperChunkGroup, processedModelRefChunkGroup, ...lazyBarrelCoreChunkGroups, ...lazyBarrelChunkGroups,
  drawing2dCoreChunkGroup, drawing2dLightChunkGroup, drawing2dChunkGroup, drawingSharedChunkGroup, drawingLeavesChunkGroup,
  appearanceWorkflowsChunkGroup,
];
/** The order Rolldown offers a module to the groups: priority, then declaration order (a stable sort). */
const byPriority = [...chunkGroups].sort((a, b) => b.priority - a.priority);

type ModuleGraph = {
  getModuleIds(): IterableIterator<string>;
  getModuleInfo(id: string): { importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] } | null;
};

type BundleChunk = { name?: string; isEntry?: boolean; moduleIds?: string[]; imports?: string[]; dynamicImports?: string[] };

/** `roots` and every module their static imports reach, barrels' unused re-exports included. */
function staticClosure(graph: ModuleGraph, roots: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...roots];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(graph.getModuleInfo(id)?.importedIds ?? []));
  }
  return seen;
}

/** The viewer's module, which the hosted build adds as a build input named HOSTED_VIEWER_NAME (viewer-host-config.ts). */
export const HOSTED_VIEWER_INPUT = 'src/bootstrap.tsx';
export const HOSTED_VIEWER_NAME = 'viewer';
const HOSTED_ENTRY = '/apps/viewer/src/main-hosted.tsx';

/**
 * The viewer's `codeSplitting.groups`, led by a boot group that puts every
 * module startup loads in one chunk (#13220). Without it Rolldown gave each
 * module shared between startup and a lazy chunk its own chunk, which put ~670
 * `modulepreload` files in index.html. Startup loads all of them anyway, so
 * merging them costs nothing, and a lazy chunk that imports one imports an
 * already-loaded chunk.
 *
 * Startup is what Rolldown tags `$initial`: what an entry's static imports
 * reach. The hosted build makes `src/bootstrap.tsx` an entry for this
 * (viewer-host-config.ts); the hosted entry's own graph stays out, so that
 * entry does not wait for the viewer, and the translator its error screen
 * imports on demand gets its own chunk (hosted-translator). The boot group outranks the groups that
 * gather only startup code, so no startup chunk imports it back, and leaves a
 * module to a group in bootDefersTo that would claim it.
 */
export function viewerCodeSplitting() {
  let hostedEntry = new Set<string>();
  let hostedLoads = new Set<string>();
  const plugin = {
    name: 'ifc-lite-boot-chunk',
    apply: 'build' as const,
    buildEnd(this: ModuleGraph) {
      const entry = [...this.getModuleIds()].filter((id) => id.endsWith(HOSTED_ENTRY));
      hostedEntry = staticClosure(this, entry);
      // The error screen's translator, which the entry imports on demand next to the viewer.
      const loads = entry.flatMap((id) => this.getModuleInfo(id)?.dynamicallyImportedIds ?? [])
        .filter((id) => !id.endsWith(`/apps/viewer/${HOSTED_VIEWER_INPUT}`));
      hostedLoads = new Set([...staticClosure(this, loads)].filter((id) => !hostedEntry.has(id)));
    },
    // The hosted entry, and what it loads on demand other than the viewer, must not reach the boot
    // chunk, or the configuration request waits for it or a failed one loads all startup code.
    // Strict on purpose: any lazy load outside the viewer counts, even one the error screen never makes.
    generateBundle(_options: unknown, bundle: Record<string, BundleChunk>) {
      assertNoLazyBarrelCycles(bundle);
      const viewer = Object.keys(bundle).find((file) => bundle[file].isEntry && bundle[file].name === HOSTED_VIEWER_NAME);
      if (!viewer) return;
      // index.html is the entry chunk's facade, so look for the module inside it.
      const entry = Object.keys(bundle).find((file) => bundle[file].moduleIds?.some((id) => id.endsWith(HOSTED_ENTRY)));
      if (!entry || entry === viewer) throw new Error(`No chunk of its own holds ${HOSTED_ENTRY}; update the boot chunk guard in vite-chunks.ts.`);
      const queue = [entry];
      const seen = new Set<string>([viewer]);
      while (queue.length) {
        const file = queue.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);
        const chunk = bundle[file];
        if (chunk?.name === boot.name) throw new Error(`The hosted entry reaches the boot chunk (${file}) other than through the viewer; see hostedTranslator in vite-chunks.ts.`);
        queue.push(...(chunk?.imports ?? []), ...(chunk?.dynamicImports ?? []));
      }
    },
  };
  /** Left to its entry, a vendor chunk or a group boot defers to, so not gathered for startup. */
  const leftOutOfStartup = (id: string) => {
    if (notBootCode.test(id) || vendorChunk(id)) return true;
    const claimant = byPriority.find((group) => group.test.test(id));
    return Boolean(claimant && bootDefersTo.has(claimant));
  };
  const boot = {
    name: 'boot',
    priority: 1000,
    includeDependenciesRecursively: false,
    tags: ['$initial' as const],
    test: (id: string) => !hostedEntry.has(id) && !hostedLoads.has(id) && !leftOutOfStartup(id),
  };
  /**
   * Hosted build: the startup modules the error screen's translator also needs,
   * in one chunk, so a failed configuration request does not load and run the
   * boot chunk. Modules a group in bootDefersTo claims stay in that group; generateBundle
   * fails the build if that ever makes this path reach the boot chunk.
   */
  const hostedTranslator = {
    name: 'hosted-translator',
    priority: 999,
    includeDependenciesRecursively: false,
    tags: ['$initial' as const],
    test: (id: string) => hostedLoads.has(id) && !leftOutOfStartup(id),
  };
  const vendor = { name: vendorChunk, priority: 0, includeDependenciesRecursively: false };
  return { plugin, boot, hostedTranslator, groups: [boot, hostedTranslator, ...chunkGroups, vendor] };
}
