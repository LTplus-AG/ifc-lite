/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
// Namespace import: a missing export reads as undefined and fails an assertion
// below, instead of failing the module load.
import * as chunks from '../../vite-chunks';
import ts from 'typescript';

type Group = { name: string; priority: number; includeDependenciesRecursively?: boolean; test: RegExp };

function tslibGroup(): Group {
  const group = (chunks as Record<string, unknown>).tslibChunkGroup as Group | undefined;
  assert.ok(group, 'vite-chunks must export tslibChunkGroup');
  return group;
}

test('tslib is claimed by its own chunk before the recursive vendor groups', () => {
  const group = tslibGroup();
  assert.equal(group.name, 'tslib');
  // The vendor group runs at priority 0.
  assert.ok(group.priority > 0, 'must outrank the legacy group');
  assert.equal(group.includeDependenciesRecursively, false);
  for (const id of [
    '/repo/node_modules/.pnpm/tslib@2.8.1/node_modules/tslib/tslib.es6.mjs',
    '/repo/node_modules/.pnpm/tslib@2.9.1/node_modules/tslib/modules/index.js',
    '/repo/node_modules/tslib/tslib.es6.js',
  ]) assert.ok(group.test.test(id), id);
});

test('the tslib group claims nothing else', () => {
  const group = tslibGroup();
  for (const id of [
    '/repo/node_modules/.pnpm/cesium@1.146.0/node_modules/cesium/Source/Cesium.js',
    '/repo/node_modules/.pnpm/apache-arrow@21.2.0/node_modules/apache-arrow/Arrow.dom.mjs',
    '/repo/node_modules/.pnpm/@swc+helpers@0.5.21/node_modules/@swc/helpers/esm/index.js',
    '/repo/node_modules/tslib-extra/index.js',
  ]) assert.equal(group.test.test(id), false, id);
  const vendor = (chunks as Record<string, unknown>).vendorChunk;
  assert.equal(typeof vendor, 'function', 'vite-chunks must export vendorChunk');
  assert.equal((vendor as (id: string) => string | undefined)('/repo/node_modules/tslib/tslib.es6.mjs'), undefined);
});

// #9200: the recursive `sandbox` chunk is eager (eager code imports
// SandboxAbortError and the bridge schema), and it swallowed the QuickJS
// runtime core that only a script run needs. The runtime group claims that
// core first. It must leave the core's index alone: eager code reaches the
// index, and any eager module in a group makes the whole group eager.
test('the QuickJS runtime group claims the lazy runtime files, not the eager index', () => {
  const group = (chunks as Record<string, unknown>).quickjsRuntimeChunkGroup as Group | undefined;
  assert.ok(group, 'vite-chunks must export quickjsRuntimeChunkGroup');
  assert.ok(group.priority > 0, 'must outrank the recursive legacy group');
  assert.equal(group.includeDependenciesRecursively, false);
  const core = '/repo/node_modules/.pnpm/quickjs-emscripten-core@0.32.0/node_modules/quickjs-emscripten-core/dist/';
  for (const id of [
    `${core}chunk-V2S4ZYJR.mjs`,
    `${core}module-ES6BEMUI.mjs`,
    '/repo/node_modules/.pnpm/@jitl+quickjs-ffi-types@0.32.0/node_modules/@jitl/quickjs-ffi-types/dist/index.mjs',
  ]) assert.ok(group.test.test(id), id);
  for (const id of [
    `${core}index.mjs`,
    '/repo/node_modules/.pnpm/quickjs-emscripten@0.32.0/node_modules/quickjs-emscripten/dist/chunk-OHAYRCBA.mjs',
    '/repo/node_modules/.pnpm/@jitl+quickjs-wasmfile-release-sync@0.32.0/node_modules/@jitl/quickjs-wasmfile-release-sync/dist/index.mjs',
    '/repo/packages/sandbox/src/quickjs-module.ts',
  ]) assert.equal(group.test.test(id), false, id);
});

/** The quickjs-emscripten-core the viewer bundles: the sandbox's quickjs-emscripten resolves it. */
function installedQuickjsCore(): { root: string; pkg: { sideEffects?: unknown; exports?: Record<string, Record<string, string>> } } {
  const sandbox = resolve(dirname(new URL(import.meta.url).pathname), '../../../../packages/sandbox/package.json');
  const viaWrapper = createRequire(createRequire(sandbox).resolve('quickjs-emscripten'));
  let root = dirname(viaWrapper.resolve('quickjs-emscripten-core'));
  while (!existsSync(join(root, 'package.json'))) root = dirname(root);
  return { root, pkg: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) };
}

// The split works only while the installed package keeps the shape the group
// was written against (#9200 review). An upgrade that drops `sideEffects`
// keeps the index's static import of the runtime, and one that renames,
// moves or inlines the runtime file gets past the file names above. Either
// would quietly put the ~34 KB runtime back on the boot path.
test('the installed QuickJS core still splits where the runtime group expects', () => {
  const group = (chunks as Record<string, unknown>).quickjsRuntimeChunkGroup as Group | undefined;
  assert.ok(group, 'vite-chunks must export quickjsRuntimeChunkGroup');
  const { root, pkg } = installedQuickjsCore();
  assert.equal(pkg.sideEffects, false, 'eager code reaches the index; only sideEffects:false lets its unused runtime import go');
  assert.equal(pkg.exports?.['.']?.import, './dist/index.mjs', 'the ESM entry is the index the group leaves to the sandbox');
  const dist = join(root, 'dist');
  // @source-text-assertion-ok lists the installed package's file names, not file text
  const modules = readdirSync(dist).filter((name) => name.endsWith('.mjs'));
  // @source-text-assertion-ok a file-name check on the installed package, not file text
  assert.ok(modules.includes('index.mjs'));
  for (const name of modules) {
    // @source-text-assertion-ok runs the chunk rule on real installed paths, not file text
    assert.equal(group.test.test(join(dist, name)), name !== 'index.mjs', `${name} ${name === 'index.mjs' ? 'stays with the sandbox' : 'is claimed by the runtime group'}`);
  }
  const size = (name: string) => statSync(join(dist, name)).size;
  const largest = modules.reduce((a, b) => (size(b) > size(a) ? b : a));
  assert.notEqual(largest, 'index.mjs', 'the runtime lives outside the index, in a file the group claims');
});

test('the merged-export group claims the exporter and leaves shared helpers in their own groups', () => {
  // merged-guid and merged-remap also serve other export paths. merged-bake loads with the STEP writer.
  const group = chunks.mergedExportChunkGroup;
  for (const id of [
    '/repo/packages/export/src/merged-guid.js',
    '/repo/packages/export/src/merged-remap.js',
    '/repo/packages/export/src/merged-bake.js',
  ]) assert.equal(group.test.test(id), false, id);
  for (const id of [
    '/repo/packages/export/src/merged-exporter.js',
    '/repo/packages/export/src/merged-context.js',
  ]) assert.equal(group.test.test(id), true, id);
});

test('#11247 claims STEP writers and conversion tables ahead of recursive exporters', () => {
  const group = (chunks as Record<string, unknown>).stepExportChunkGroup as Group | undefined;
  assert.ok(group, 'STEP export needs its own chunk group');
  assert.ok(group.priority > 0, 'must outrank the recursive exporters group');
  assert.equal(group.includeDependenciesRecursively, false);
  for (const file of [
    'step-exporter.ts',
    'step-retype-type-link.ts',
    'schema-converter.ts',
    'schema-converter-ifc2x3-slots.ts',
    'schema-project-time-unit.ts',
    'schema-work-control-durations.ts',
    'schema-calendar-date-values.ts',
    'schema-calendar-dates.ts',
    'schema-ifc2x3-placements.ts',
    'schema-ifc2x3-style-assignments.ts',
    'schema-value-form-policy.ts',
    'schema-untranslatable.ts',
    'schema-structural-varying-effective.ts',
    'generated/ifc2x3-required-slots.ts',
    'step-header.ts',
    'step-pass-source-conversion.ts',
    'step-property-set-readers.ts',
    // Imports step-property-set-readers; eager, it pulled step-exporter.ts into startup (#12512).
    'step-property-set-source-text.ts',
    'step-pset-live-members.ts',
    'step-source-property.ts', 'step-source-save.ts',
  ]) assert.ok(group.test.test(`/repo/packages/export/src/${file}`), file);
  for (const file of [
    'appearance-dependencies.ts',
    'schema-ifc2x3-records.ts',
    'step-argument-parser.ts',
    'step-coordinate-options.ts',
    'declared-property-type.ts',
  ]) assert.equal(group.test.test(`/repo/packages/export/src/${file}`), false, file);
});

test('drawing-2d core and light helpers stay self-contained so the generator stays lazy', () => {
  const groups = chunks as Record<string, unknown>;
  const core = groups.drawing2dCoreChunkGroup as Group | undefined;
  const light = groups.drawing2dLightChunkGroup as Group | undefined;
  const rest = groups.drawing2dChunkGroup as Group | undefined;
  const coreMembers = groups.drawing2dCoreModules as readonly string[] | undefined;
  const lightMembers = groups.drawing2dLightModules as readonly string[] | undefined;
  assert.ok(core && light && rest && coreMembers && lightMembers, 'vite-chunks must export the drawing-2d groups');
  // The lazy group must not pull @ifc-lite/geometry modules that startup code shares.
  for (const group of [core, light, rest]) assert.equal(group.includeDependenciesRecursively, false, group.name);
  // A module in both lists goes to core (higher priority), silently making it eager.
  assert.deepEqual(lightMembers.filter((member) => coreMembers.includes(member)), []);
  assert.ok(core.priority > light.priority && light.priority > rest.priority && rest.priority > 0, 'core, then light, claim their members first');
  for (const file of [
    'drawing-generator.ts', 'drawing-session.ts', 'dxf/parser.ts', 'dxf/convert.ts', 'index.ts',
    'dxf-exporter.ts', 'dxf-annotations.ts', 'svg-annotation-text.ts', 'svg-annotation-fill.ts',
  ]) {
    assert.equal(core.test.test(`/repo/packages/drawing-2d/src/${file}`), false, file);
    assert.equal(light.test.test(`/repo/packages/drawing-2d/src/${file}`), false, file);
    assert.ok(rest.test.test(`/repo/packages/drawing-2d/src/${file}`), file);
  }
  const src = resolve(dirname(new URL(import.meta.url).pathname), '../../../../packages/drawing-2d/src');
  // Core may import only core (or the lazy chunk turns eager); light only core or light (or the generator loads with it).
  for (const [group, members, allowed] of [[core, coreMembers, new Set(coreMembers)], [light, lightMembers, new Set([...coreMembers, ...lightMembers])]] as const) {
    for (const member of members) {
      const file = join(src, `${member}.ts`);
      assert.ok(existsSync(file), `${member}.ts exists`);
      assert.ok(group.test.test(`/repo/packages/drawing-2d/src/${member}.ts`), `${group.name} claims ${member}`);
      // Transpiling erases type-only imports, as the build does.
      const emitted = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
      for (const node of ts.createSourceFile(`${member}.js`, emitted, ts.ScriptTarget.Latest).statements) {
        if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
        const target = join(dirname(member), node.moduleSpecifier.text).replace(/\.js$/, '');
        assert.ok(allowed.has(target), `${member} imports ${target}, outside ${group.name}`);
      }
    }
  }
});

// #13220: the boot group gathers what startup loads (Rolldown's `$initial` tag)
// into one chunk, but leaves the lazy groups' code and the preload helper, entry modules,
// and, in the hosted build, the hosted entry's own graph.
test('the boot group claims startup modules and leaves the groups it defers to, entries and the hosted entry alone', () => {
  const { plugin, boot: group, hostedTranslator: translator, groups } = chunks.viewerCodeSplitting();
  assert.equal(groups[0], group, 'the boot group leads the list');
  assert.deepEqual(group.tags, ['$initial']);
  assert.equal(group.includeDependenciesRecursively, false);
  for (const other of [chunks.drawing2dCoreChunkGroup, chunks.drawingSharedChunkGroup, chunks.tslibChunkGroup, chunks.stepExportChunkGroup]) {
    assert.ok(group.priority > other.priority, `outranks ${other.name}, so no startup chunk imports the boot chunk back`);
  }
  const claims = (id: string) => group.test(`/repo/${id}`);
  for (const id of [
    'apps/viewer/src/store/index.ts', 'apps/viewer/src/bootstrap.tsx', 'packages/drawing-2d/src/math.ts',
    'node_modules/.pnpm/tslib@2.8.1/node_modules/tslib/tslib.es6.mjs', 'packages/ids/src/bridge/materials.ts', 'packages/ids/dist/bridge/index.js',
  ]) assert.ok(claims(id), id);
  for (const id of [
    // Lazy groups: the drawing generator, STEP export, the CodeMirror state.
    'packages/drawing-2d/src/drawing-generator.ts', 'packages/export/src/step-exporter.ts',
    'node_modules/@codemirror/state/dist/index.js',
    // Vendors keep their own chunks: React's chunk imports nothing from boot.
    'node_modules/.pnpm/react-dom@19.2.0/node_modules/react-dom/cjs/react-dom.production.js',
    'node_modules/.pnpm/react@19.2.0/node_modules/react/index.js',
    // Entries and what index.html runs before them.
    'apps/viewer/index.html', 'apps/viewer/src/main.tsx', 'vite/modulepreload-polyfill.js',
    // The preload helper keeps its own leaf chunk, so the laz probe page does not import boot.
    'vite/preload-helper.js',
    // Reached only through a side-effect-free barrel.
    'packages/ids/src/validation/validator.ts', 'packages/ids/dist/validation/validator.js',
    'packages/data/src/ifc-schema/generated/attributes.ts', 'packages/data/src/ifc-schema/generated/entities-ifc4x3.ts',
    'packages/parser/src/generated/schema-registry.ts', 'packages/parser/src/schema-family.ts',
    'packages/parser/src/ifc-parser.ts', 'packages/parser/src/step-envelope.ts',
    'packages/parser/src/ifczip-extract.ts', 'packages/parser/src/lazy-by-type-scan.ts',
    'packages/parser/src/source-project-length-unit.ts',
    'packages/flow/dist/scheduler.js', 'packages/flow/dist/checkpoint.js',
    'packages/clash/dist/run-document.js', 'packages/clash/dist/review.js',
    'packages/rules/dist/filter/filter-evaluate-entity.js', 'packages/rules/dist/filter/filter-group-rule.js',
    'packages/lists/src/engine.ts', 'packages/lens/src/engine.ts',
  ]) assert.equal(claims(id), false, id);
  // Eager leaf helpers in those same packages stay in boot.
  for (const id of [
    'packages/data/src/ifc-schema/generated/entity-names.ts',
    'packages/parser/src/schedule-task-products.ts',
    'packages/flow/dist/document.js',
    'packages/clash/dist/disciplines.js',
    'packages/rules/dist/filter/empty-filter-group.js',
    'packages/lists/src/legacy-condition-migration.ts',
    'packages/lens/src/presets.ts',
  ]) assert.ok(claims(id), id);

  const imports: Record<string, string[]> = {
    '/repo/apps/viewer/src/main-hosted.tsx': ['/repo/apps/viewer/src/lib/features/host-start.ts'],
    '/repo/apps/viewer/src/lib/features/host-start.ts': ['/repo/apps/viewer/src/lib/features/runtime-config.ts'],
    '/repo/apps/viewer/src/bootstrap.tsx': ['/repo/apps/viewer/src/lib/features/runtime-config.ts', '/repo/apps/viewer/src/store/index.ts', '/repo/apps/viewer/src/i18n/registry.ts', '/repo/apps/viewer/src/i18n/locales.boot.ts'],
    '/repo/apps/viewer/src/i18n/registry.ts': ['/repo/apps/viewer/src/i18n/en.ts', '/repo/packages/export/src/step-exporter.ts'],
  };
  const loads: Record<string, string[]> = {
    // The error screen's translator, and the viewer itself.
    '/repo/apps/viewer/src/main-hosted.tsx': ['/repo/apps/viewer/src/i18n/registry.ts', '/repo/apps/viewer/src/i18n/locales.boot.ts', '/repo/apps/viewer/src/bootstrap.tsx'],
  };
  const ids = [...new Set([...Object.keys(imports), ...Object.values(imports).flat()])];
  plugin.buildEnd.call({
    getModuleIds: () => ids.values(),
    getModuleInfo: (id: string) => ({ importedIds: imports[id] ?? [], dynamicallyImportedIds: loads[id] ?? [] }),
  });
  assert.equal(claims('apps/viewer/src/lib/features/runtime-config.ts'), false, 'the hosted entry must not import the viewer statically');
  assert.equal(claims('apps/viewer/src/main-hosted.tsx'), false);
  assert.equal(groups[1], translator);
  for (const other of groups.slice(2)) assert.ok(translator.priority > other.priority, `the translator group outranks ${typeof other.name === 'function' ? 'vendor' : other.name}`);
  for (const id of ['apps/viewer/src/i18n/registry.ts', 'apps/viewer/src/i18n/en.ts', 'apps/viewer/src/i18n/locales.boot.ts']) {
    assert.equal(claims(id), false, `${id}: the error screen must not run the boot chunk`);
    assert.ok(translator.test(`/repo/${id}`), id);
  }
  assert.equal(translator.test('/repo/apps/viewer/src/store/index.ts'), false);
  assert.equal(translator.test('/repo/packages/export/src/step-exporter.ts'), false, 'a lazy group keeps its modules');
  assert.ok(claims('apps/viewer/src/store/index.ts'));
});

test('the build fails when the hosted entry reaches the boot chunk other than through the viewer (#13220)', () => {
  const { plugin } = chunks.viewerCodeSplitting();
  const bundle = (translatorImports: string[], hosted = true) => ({
    ...(hosted ? { 'main.js': { name: 'main', isEntry: true, moduleIds: ['/repo/apps/viewer/index.html', '/repo/apps/viewer/src/main-hosted.tsx'], imports: [], dynamicImports: ['viewer.js', 'registry.js'] } } : {}),
    'viewer.js': { name: chunks.HOSTED_VIEWER_NAME, isEntry: true, imports: ['boot.js'] },
    'registry.js': { name: 'registry', imports: ['translator.js'], dynamicImports: ['de.js'] },
    'translator.js': { name: 'hosted-translator', imports: [] },
    'de.js': { name: 'de', imports: translatorImports },
    'boot.js': { name: 'boot', imports: [] },
  });
  plugin.generateBundle(undefined, bundle([]));
  assert.throws(() => plugin.generateBundle(undefined, bundle(['boot.js'])), /reaches the boot chunk \(boot\.js\)/, 'a locale the error screen loads');
  assert.throws(() => plugin.generateBundle(undefined, bundle([], false)), /No chunk of its own holds \/apps\/viewer\/src\/main-hosted\.tsx/);
  assert.throws(() => plugin.generateBundle(undefined, { ...bundle([]), 'main.js': { ...bundle([])['main.js']!, name: 'boot' } }), /reaches the boot chunk \(main\.js\)/, 'the entry itself');
  // A stock build has no viewer input, so nothing to check.
  plugin.generateBundle(undefined, { 'boot.js': { name: 'boot', imports: [] } });
});

test('lazy-barrel core allowlists stay self-contained so non-core files cannot orphan into cycles', () => {
  const families = (chunks as Record<string, unknown>).lazyBarrelChunkFamilies as ReadonlyArray<{
    pkg: string;
    core: Group;
    coreModules: readonly string[];
    lazy: Group;
  }> | undefined;
  const schemaTables = (chunks as Record<string, unknown>).schemaTablesChunkGroup as Group | undefined;
  assert.ok(families && families.length > 0 && schemaTables, 'vite-chunks must export lazyBarrelChunkFamilies and schemaTablesChunkGroup');

  for (const { pkg: packageName, core, coreModules, lazy } of families) {
    assert.equal(core.includeDependenciesRecursively, false, core.name);
    assert.equal(lazy.includeDependenciesRecursively, false, lazy.name);
    assert.ok(core.priority > lazy.priority && lazy.priority > 0, `${core.name} outranks ${lazy.name}`);
    assert.ok(coreModules.length > 0, `${core.name} lists startup core leaves`);
    for (const member of coreModules) {
      assert.ok(core.test.test(`/repo/packages/${packageName}/src/${member}.ts`), `${core.name} claims src/${member}.ts`);
      assert.ok(core.test.test(`/repo/packages/${packageName}/dist/${member}.js`), `${core.name} claims dist/${member}.js`);
    }
    // Catch-all lazy group claims arbitrary sibling files outside core so nothing leaks to upper chunks.
    assert.ok(lazy.test.test(`/repo/packages/${packageName}/src/index.ts`), `${lazy.name} claims src/index.ts`);
    assert.ok(lazy.test.test(`/repo/packages/${packageName}/dist/index.js`), `${lazy.name} claims dist/index.js`);
  }
  assert.ok(schemaTables.priority > families[0]!.core.priority, 'schema-tables outranks parser-core');
  for (const schemaPath of [
    '/repo/packages/data/src/ifc-schema/entity-aliases.ts',
    '/repo/packages/data/src/ifc-schema/ifc4-express-corrections.ts',
    '/repo/packages/data/src/ifc-schema/table-codec.ts',
    '/repo/packages/data/src/ifc-schema/entities-ifc4-express.ts',
    '/repo/packages/data/src/ifc-schema/descendants.ts',
    '/repo/packages/data/src/ifc-schema/generated/entities-ifc4x3.ts',
    '/repo/packages/parser/src/ifc-schema.ts',
    '/repo/packages/parser/src/schema-family.ts',
    '/repo/packages/parser/src/generated/schema-registry.ts',
    '/repo/packages/parser/dist/schema-family.js',
  ]) {
    assert.ok(schemaTables.test.test(schemaPath), `schema-tables claims ${schemaPath}`);
  }
  for (const excludedPath of [
    '/repo/packages/data/src/ifc-schema/generated/entity-names.ts',
    '/repo/packages/parser/src/generated/serializers.ts',
    '/repo/packages/parser/src/generated/index.ts',
    '/repo/packages/parser/src/generated/test-compile.ts',
  ]) {
    assert.equal(schemaTables.test.test(excludedPath), false, `schema-tables excludes ${excludedPath}`);
  }

  const ifczipExtract = (chunks as Record<string, unknown>).ifczipExtractChunkGroup as Group | undefined;
  const parserGeorefHelpers = (chunks as Record<string, unknown>).parserGeorefHelpersChunkGroup as Group | undefined;
  assert.ok(ifczipExtract && parserGeorefHelpers, 'vite-chunks must export ifczipExtractChunkGroup and parserGeorefHelpersChunkGroup');
  for (const group of [ifczipExtract, parserGeorefHelpers]) {
    assert.equal(group.includeDependenciesRecursively, false, group.name);
    assert.ok(families[0]!.core.priority > group.priority && group.priority > families[0]!.lazy.priority, `${group.name} sits between parser-core and parser-lazy`);
  }
  for (const zipPath of ['ifczip-extract.ts', 'zip-entry.ts', 'zip-structure.ts']) {
    assert.ok(ifczipExtract.test.test(`/repo/packages/parser/src/${zipPath}`), zipPath);
    assert.equal(parserGeorefHelpers.test.test(`/repo/packages/parser/src/${zipPath}`), false, zipPath);
  }
  for (const helperPath of ['lazy-by-type-scan.ts', 'source-project-length-unit.ts']) {
    assert.ok(parserGeorefHelpers.test.test(`/repo/packages/parser/src/${helperPath}`), helperPath);
    assert.equal(ifczipExtract.test.test(`/repo/packages/parser/src/${helperPath}`), false, helperPath);
  }
});

test('generateBundle rejects static import cycles across cross-package chunk graphs and allows acyclic boot/schema-tables/parser-lazy layers', () => {
  const { plugin, groups } = chunks.viewerCodeSplitting();
  const orderedGroups = [...groups].sort((a, b) => b.priority - a.priority);

  const assignChunk = (id: string, isInitial: boolean): string => {
    for (const group of orderedGroups) {
      const tags = 'tags' in group ? group.tags : undefined;
      if (tags?.includes('$initial') && !isInitial) continue;
      if ('test' in group) {
        const matched = typeof group.test === 'function' ? group.test(id) : group.test.test(id);
        if (matched) return group.name;
      } else {
        const vendorName = group.name(id);
        if (vendorName) return vendorName;
      }
    }
    return isInitial ? 'entry' : `lazy:${id}`;
  };

  const toBundle = (edges: Record<string, readonly string[]>, initialIds: ReadonlySet<string>) => {
    const chunkOf = new Map<string, string>();
    const allIds = new Set<string>([...Object.keys(edges), ...Object.values(edges).flat()]);
    for (const id of allIds) chunkOf.set(id, assignChunk(id, initialIds.has(id)));
    const chunkImports = new Map<string, Set<string>>();
    for (const chunkName of chunkOf.values()) {
      if (!chunkImports.has(chunkName)) chunkImports.set(chunkName, new Set());
    }
    for (const [fromId, targets] of Object.entries(edges)) {
      const fromChunk = chunkOf.get(fromId)!;
      for (const toId of targets) {
        const toChunk = chunkOf.get(toId)!;
        if (toChunk !== fromChunk) chunkImports.get(fromChunk)!.add(toChunk);
      }
    }
    const bundle: Record<string, { name: string; imports: string[] }> = {};
    for (const [chunkName, deps] of chunkImports) {
      bundle[`${chunkName}.js`] = { name: chunkName, imports: [...deps].map((dep) => `${dep}.js`) };
    }
    return { bundle, chunkOf };
  };

  // Cross-package boot <-> schema-tables cycle: a boot module importing parser/ifc-schema
  // while schema-tables/schema-family imports parser/source-bytes (boot) forms a 2-chunk cycle.
  const bootCycleEdges = {
    '/repo/apps/viewer/src/store/slices/collabSlice.createMirror.ts': ['/repo/packages/parser/src/ifc-schema.ts'],
    '/repo/packages/parser/src/ifc-schema.ts': [
      '/repo/packages/data/src/ifc-schema/entities-ifc4-express.ts',
      '/repo/packages/parser/src/schema-family.ts',
    ],
    '/repo/packages/data/src/ifc-schema/entities-ifc4-express.ts': [
      '/repo/packages/data/src/ifc-schema/ifc4-express-corrections.ts',
      '/repo/packages/data/src/ifc-schema/table-codec.ts',
    ],
    '/repo/packages/parser/src/schema-family.ts': ['/repo/packages/parser/src/source-bytes.ts'],
    '/repo/packages/parser/src/source-bytes.ts': [],
  };
  const bootCycleInitial = new Set([
    '/repo/apps/viewer/src/store/slices/collabSlice.createMirror.ts',
    '/repo/packages/parser/src/ifc-schema.ts',
    '/repo/packages/data/src/ifc-schema/entities-ifc4-express.ts',
    '/repo/packages/data/src/ifc-schema/ifc4-express-corrections.ts',
    '/repo/packages/data/src/ifc-schema/table-codec.ts',
    '/repo/packages/parser/src/schema-family.ts',
    '/repo/packages/parser/src/source-bytes.ts',
  ]);
  const cyclic = toBundle(bootCycleEdges, bootCycleInitial);
  assert.equal(cyclic.chunkOf.get('/repo/apps/viewer/src/store/slices/collabSlice.createMirror.ts'), 'boot');
  assert.equal(cyclic.chunkOf.get('/repo/packages/parser/src/ifc-schema.ts'), 'schema-tables');
  assert.equal(cyclic.chunkOf.get('/repo/packages/parser/src/source-bytes.ts'), 'boot');
  assert.throws(
    () => plugin.generateBundle(undefined, cyclic.bundle),
    /Lazy barrel chunk\(s\) participate in a static import cycle: \[schema-tables\]/,
  );

  // Acyclic cross-package graph: boot uses entity-names leaf (boot), while lazy callers and
  // parser-lazy (generated/serializers) import schema-tables, which only imports boot (source-bytes).
  const acyclicEdges = {
    '/repo/apps/viewer/src/store/slices/collabSlice.createMirror.ts': [
      '/repo/packages/data/src/ifc-schema/generated/entity-names.ts',
    ],
    '/repo/packages/data/src/ifc-schema/generated/entity-names.ts': [],
    '/repo/apps/viewer/src/lib/schema-tables/warm-schema-tables.ts': ['/repo/packages/parser/src/ifc-schema.ts'],
    '/repo/packages/parser/src/generated/serializers.ts': [
      '/repo/packages/parser/src/generated/schema-registry.ts',
      '/repo/packages/data/src/step-serializers.ts',
    ],
    '/repo/packages/parser/src/ifc-schema.ts': [
      '/repo/packages/data/src/ifc-schema/entities-ifc4-express.ts',
      '/repo/packages/data/src/ifc-schema/descendants.ts',
      '/repo/packages/parser/src/schema-family.ts',
      '/repo/packages/parser/src/generated/schema-registry.ts',
    ],
    '/repo/packages/data/src/ifc-schema/entities-ifc4-express.ts': [
      '/repo/packages/data/src/ifc-schema/ifc4-express-corrections.ts',
      '/repo/packages/data/src/ifc-schema/table-codec.ts',
    ],
    '/repo/packages/data/src/ifc-schema/descendants.ts': ['/repo/packages/data/src/ifc-schema/entity-aliases.ts'],
    '/repo/packages/parser/src/schema-family.ts': ['/repo/packages/parser/src/source-bytes.ts'],
    '/repo/packages/parser/src/source-bytes.ts': [],
    '/repo/packages/data/src/step-serializers.ts': [],
  };
  const acyclicInitial = new Set([
    '/repo/apps/viewer/src/store/slices/collabSlice.createMirror.ts',
    '/repo/packages/data/src/ifc-schema/generated/entity-names.ts',
    '/repo/packages/parser/src/source-bytes.ts',
    '/repo/packages/data/src/step-serializers.ts',
  ]);
  const acyclic = toBundle(acyclicEdges, acyclicInitial);
  assert.equal(acyclic.chunkOf.get('/repo/packages/data/src/ifc-schema/generated/entity-names.ts'), 'boot');
  assert.equal(acyclic.chunkOf.get('/repo/packages/data/src/ifc-schema/table-codec.ts'), 'schema-tables');
  assert.equal(acyclic.chunkOf.get('/repo/packages/data/src/ifc-schema/entity-aliases.ts'), 'schema-tables');
  assert.equal(acyclic.chunkOf.get('/repo/packages/data/src/ifc-schema/ifc4-express-corrections.ts'), 'schema-tables');
  assert.equal(acyclic.chunkOf.get('/repo/packages/parser/src/generated/serializers.ts'), 'parser-lazy');
  plugin.generateBundle(undefined, acyclic.bundle);

  // Cross-package schema-tables <-> parser-lazy cycle is rejected.
  const crossLazyCycle = toBundle(
    {
      '/repo/packages/parser/src/generated/schema-registry.ts': ['/repo/packages/parser/src/generated/serializers.ts'],
      '/repo/packages/parser/src/generated/serializers.ts': ['/repo/packages/parser/src/generated/schema-registry.ts'],
    },
    new Set(),
  );
  assert.throws(
    () => plugin.generateBundle(undefined, crossLazyCycle.bundle),
    /Lazy barrel chunk\(s\) participate in a static import cycle: \[parser-lazy, schema-tables\]/,
  );

  // Multi-chunk lazy-barrel cycles (parser-lazy and clash-engine) are rejected; benign vendor cycles pass.
  assert.throws(() => plugin.generateBundle(undefined, {
    'parser-lazy.js': { name: 'parser-lazy', imports: ['mcp.js'] },
    'mcp.js': { name: 'McpPlayground', imports: ['storey.js'] },
    'storey.js': { name: 'storey-model', imports: ['parser-lazy.js'] },
  }), /Lazy barrel chunk\(s\) participate in a static import cycle: \[parser-lazy\]/);

  assert.throws(() => plugin.generateBundle(undefined, {
    'clash.js': { name: 'clash-engine', imports: ['helper.js'] },
    'helper.js': { name: 'clash-helper', imports: ['clash.js'] },
  }), /Lazy barrel chunk\(s\) participate in a static import cycle: \[clash-engine\]/);

  // Benign vendor-internal cycles (e.g. apache-arrow) do not trigger the lazy-barrel guard.
  plugin.generateBundle(undefined, {
    'arrow-a.js': { name: 'arrow', imports: ['arrow-b.js'] },
    'arrow-b.js': { name: 'arrow-internal', imports: ['arrow-a.js'] },
  });
});
