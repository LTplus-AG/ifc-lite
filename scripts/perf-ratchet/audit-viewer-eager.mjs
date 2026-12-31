/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Attribution report; --expect-lazy is a structural CI gate, not a byte ceiling.
// Build with VITE_BUNDLE_ANALYSIS=1.
import { readFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { eagerJsFiles, brotliSize } from './measure-bundle.mjs';
import { staticImports } from '../check-viewer-retained-free.mjs';

const args = process.argv.slice(2);
const dist = resolve(args.find(arg => !arg.startsWith('--')) ?? 'apps/viewer/dist');
const chunks = JSON.parse(readFileSync(resolve(dist, 'bundle-analysis.json'), 'utf8'));
const { files } = eagerJsFiles(dist, readFileSync(resolve(dist, 'index.html'), 'utf8'));
const closure = new Set(files.map(({ file }) => file));
// Include transitive static imports as well as the HTML preload list.
for (const file of closure) {
  for (const specifier of staticImports(readFileSync(file, 'utf8'))) {
    if (specifier.startsWith('.')) closure.add(resolve(file, '..', specifier));
  }
}
const totals = new Map();
const modules = new Map();
const rows = [...closure].map(file => {
  const bytes = readFileSync(file);
  const chunk = chunks.find(chunk => chunk.file === relative(dist, file));
  if (!chunk) throw new Error(`Missing attribution for ${file}`);
  for (const module of chunk.modules) {
    const id = module.id;
    const name = id.includes('/node_modules/')
      ? id.split('/node_modules/').at(-1).split('/').slice(0, id.split('/node_modules/').at(-1).startsWith('@') ? 2 : 1).join('/')
      : id.match(/\/(packages\/[^/]+|apps\/viewer)/)?.[1] ?? 'other';
    totals.set(name, (totals.get(name) ?? 0) + module.renderedLength);
    modules.set(id, (modules.get(id) ?? 0) + module.renderedLength);
  }
  return [relative(dist, file), bytes.length, brotliSize(bytes)];
}).sort((a, b) => b[1] - a[1]);
console.log(`# Viewer eager closure\n\nHTML list: ${files.length} files; complete static closure: ${closure.size} files.`);
console.log('\nChunk bytes are exact raw/Brotli-11; module/package lengths are bundler attribution before final minification (not additive raw-byte savings).');
console.log('\n| Chunk | Raw bytes | Brotli bytes |\n| --- | ---: | ---: |');
for (const row of rows) console.log(`| ${row.join(' | ')} |`);
console.log(`| **Total** | **${rows.reduce((n, r) => n + r[1], 0)}** | **${rows.reduce((n, r) => n + r[2], 0)}** |`);
for (const [label, values] of [['Package', totals], ['Module', modules]]) {
  console.log(`\n| ${label} | Rendered length |\n| --- | ---: |`);
  for (const [name, size] of [...values].sort((a, b) => b[1] - a[1])) console.log(`| ${name} | ${size} |`);
}

// Optional acceptance assertion for this diet: inspect emitted module ownership,
// not source text or chunk names. Also catches a shared module pulling a panel back.
if (args.includes('--expect-lazy')) {
  for (const suffix of [
    '/components/viewer/BCFPanel.tsx',
    '/components/viewer/bcf/BCFOverlay.tsx',
    '/components/viewer/CesiumOverlay.tsx',
    '/lib/geo/cesium-bridge.ts',
    '/packages/geo/dist/egm96-undulation-data.js',
    '/components/viewer/PropertiesPanel.tsx',
    '/components/viewer/SearchModal.tsx',
    '/components/viewer/ExportDialog.tsx',
    '/components/viewer/RenderStillExportDialog.tsx',
    '/lib/collab/collab-session-runtime.ts',
    '/packages/renderer/src/pointcloud/point-cloud-renderer.ts',
    '/hooks/useBCF.ts',
    '/hooks/ingest/dxfIngest.ts',
    '/hooks/useDrawingGeneration.ts',
    '/hooks/useDrawing2DPersistence.ts',
    '/lib/geo/ground-height.ts',
    '/lib/geo/reproject.ts',
    '/lib/geo/pick-to-geo.ts',
    '/lib/geo/cesium-placement.ts',
    '/components/viewer/tools/MeasurePanel.tsx',
    '/components/viewer/tools/command/CommandHud.tsx',
    '/components/viewer/tools/SelectEditScene.tsx',
    '/components/viewer/plan/PlanView.tsx',
    '/store/slices/mutationSlice.ts',
    '/lib/actions/model-authoring.ts',
    '/utils/model-mutation-view.ts',
    '/lib/commands/modeling/transaction.ts',
    '/lib/commands/modeling/copy-clipboard.ts',
    '/lib/validation/definition-library.ts',
    '/packages/ids/src/parser/xml-parser.ts',
    '/services/sources/registered-providers.ts',
    '/packages/source-dalux/dist/provider.js',
    '/packages/source-autodesk/dist/auth.js',
    '/components/viewer/MobileShell.tsx',
    '/components/viewer/MobileToolbar.tsx',
    '/components/viewer/walk/walkController.ts',
    '/components/viewer/walk/walkSession.ts',
    '/components/viewer/useSpaceMouseControls.ts',
    '/lib/spacemouse/device.ts',
    '/components/viewer/FederationSetupControls.tsx',
    '/lib/federation/federationSetupFile.ts',
    '/hooks/ingest/loadFromServerImpl.ts',
    '/packages/server-client/src/client.ts',
    '/lib/llm/script-preflight.ts',
    '/packages/sandbox/src/bridge-create.ts',
    '/packages/create/src/ifc-creator.ts',
    '/packages/geo/dist/reproject-point.js',
    '/packages/drawing-2d/src/dxf/parser.ts',
    '/packages/drawing-2d/src/polygon-builder.ts',
    '/components/viewer/BasepointOverlay.tsx',
    '/components/viewer/annotations/AnnotationLayer.tsx',
    '/components/viewer/CollabPresenceLayer.tsx',
    '/components/viewer/scene/MeasurementSceneLayer.tsx',
    '/components/viewer/tools/ZoneOverlay.tsx',
    '/components/viewer/placement/CesiumPlacementGizmo.tsx',
    '/hooks/useSolarEnvironment.ts',
    '/hooks/useSymbolicAnnotations.ts',
    '/components/viewer/useClashRendererOverlays.ts',
    '/components/viewer/useAppearanceReferences.ts',
    '/components/viewer/useModelAssetsSync.ts',
    '/components/viewer/validation/ValidationPanel.tsx',
    '/components/viewer/LensPanel.tsx',
    '/components/viewer/bcf/BCFDraftsDialog.tsx',
    '/components/viewer/schedule/GanttPanel.tsx',
    '/components/viewer/lists/ListPanel.tsx',
    '/components/extensions/ExtensionsPanel.tsx',
    // Pin panel-only subtrees too: a root can stay lazy while an inner UI leaks.
    '/components/viewer/lists/ListBuilder.tsx',
    '/components/viewer/lists/ListResultsTable.tsx',
    '/components/viewer/schedule/GanttTimeline.tsx',
    '/components/viewer/schedule/GenerateScheduleDialog.tsx',
    '/components/extensions/IdeasPanel.tsx',
    '/components/extensions/AuditLogPanel.tsx',
    '/components/viewer/properties/StructuralCard.tsx',
    '/components/viewer/properties/structural-card-model.ts',
    '/packages/export/src/step-exporter.ts',
    '/packages/export/src/schema-converter.ts',
    '/components/sources/OciPushTo.tsx',
    '/components/sources/RegistryLaunchRoute.tsx',
    '/lib/registry/handoff-client.ts',
    '/lib/registry/export-model.ts',
    '/packages/oci/dist/build-manifest.js',
    '/packages/oci/dist/client.js',
    '/packages/oci/dist/manifest-shape.js',
    '/packages/oci/dist/push.js',
    // drawing-2d's generator, exporters and DXF reader load on first drawing use
    // (apps/viewer/src/lib/drawing/load-drawing-2d-heavy.ts).
    '/packages/drawing-2d/src/drawing-generator.ts',
    '/packages/drawing-2d/src/drawing-session.ts',
    '/packages/drawing-2d/src/gpu-section-cutter.ts',
    '/packages/drawing-2d/src/svg-exporter.ts',
    '/packages/drawing-2d/src/dxf-exporter.ts',
    '/packages/drawing-2d/src/dxf/parser.ts',
    // Light helpers (pens, level markers) load with report, PDF and drawing routes.
    '/packages/drawing-2d/src/level-markers.ts',
    '/packages/drawing-2d/src/grid-symbols.ts',
    '/packages/drawing-2d/src/drawing-pen.ts',
    // Overlay write runtime and rename/replay helpers load on first authoring or edit use.
    '/packages/mutations/src/mutable-property-view.ts',
    '/packages/mutations/src/store-editor.ts',
    '/components/viewer/lca/LcaPanel.tsx',
    // Shared by the panel and lca operations; only its layer id lives in the eager store.
    '/lib/lca/impact-colours.ts',
    '/lib/lca/dataset.ts',
    '/packages/lca/dist/calculate.js',
    // Generated IFC schema tables and registries load on demand after a model arrives.
    '/packages/data/src/ifc-schema/generated/attributes.ts',
    '/packages/data/src/ifc-schema/generated/entities-ifc4x3.ts',
    '/packages/data/src/ifc-schema/generated/entities-ifc4.ts',
    '/packages/data/src/ifc-schema/generated/entities-ifc2x3.ts',
    '/packages/parser/src/generated/ifc4x3/schema-registry.ts',
    '/packages/parser/src/generated/schema-registry.ts',
    '/packages/parser/src/generated/ifc2x3/schema-registry.ts',
    '/packages/parser/src/ifc-parser.ts',
    '/packages/parser/src/columnar-store-builder.ts',
    // Optional analysis, query, diff, create, flow, clash, rules, lists, lens, and flood-check engines stay off cold boot.
    '/packages/clash/dist/run-document.js',
    '/packages/flow/dist/scheduler.js',
    '/packages/rules/dist/filter/filter-evaluate-entity.js',
    '/packages/rules/dist/filter/filter-group-rule.js',
    '/packages/lists/src/engine.ts',
    '/packages/lens/src/engine.ts',
    '/packages/query/src/ifc-query.ts',
    '/packages/flood-check/dist/bafu/dataset.js',
    '/packages/wasm/pkg-diff/ifc-lite-diff.js',
    '/packages/create/src/in-store/extract-walls-footprint.ts',
    '/packages/create/src/in-store/extract-grids.ts',
    '/packages/create/src/in-store/host-geometry-frame.ts',
    '/components/viewer/site-context/FloodCheckOverlay.tsx',
    '/components/viewer/model/WorkplaneScene.tsx',
    '/lib/commands/modeling/workplane.ts',
    '/lib/model-placement/parent-axes.ts',
    '/hooks/useLens.ts',
    '/lib/export/report/compose.ts',
    // Guided tour registry/controller/demo-kit/IFCX demo stack and section alignment controller load on demand.
    '/lib/tours/registry.ts',
    '/lib/tours/controller.ts',
    '/lib/tours/demo-kit.ts',
    '/lib/layers/demo-stack.ts',
    '/lib/section/alignment-controller.ts',
  ]) {
    if (![...chunks].some(chunk => chunk.modules.some(module => module.id.endsWith(suffix)))) {
      throw new Error(`Expected lazy feature missing from output: ${suffix}`);
    }
    if ([...modules.keys()].some(id => id.endsWith(suffix))) {
      throw new Error(`Feature leaked into the eager closure: ${suffix}`);
    }
    console.log(`Verified outside eager closure: ${suffix}`);
  }
}
