/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A package's `sideEffects` declaration must cover every source module that
 * may do work at load time (#9200).
 *
 * `"sideEffects": false` tells the bundler it may drop any module whose
 * exports nobody uses, top-level code included. A module that registers
 * something at load (a `setX(...)` call, `const token = register(...)`, a bare
 * `import './x'`, a class static block) is then dropped without a warning,
 * and the registration with it. The viewer bundles @ifc-lite/sdk and
 * @ifc-lite/create from source, so this is a silent behaviour change, not a
 * build error. @ifc-lite/sdk's index wires the parser's schema check into
 * @ifc-lite/mutations that way, which is why its declaration is a list naming
 * that file rather than `false`.
 *
 * The detector is an allowlist, so a form it does not know counts as work:
 *   - allowed top-level statements: imports that bind something, re-exports
 *     and export lists, and type, interface, function, enum and ambient
 *     declarations; `const`/`let`/`var`, classes and `export default` when
 *     their values are inert (below). Everything else is flagged: expression
 *     statements, bare imports, `if`/`for`/`try`/blocks, namespaces, class
 *     static blocks, decorators, `import x = require(...)`.
 *   - an inert value is built from literals, names, property reads, object,
 *     array and untagged template literals, operators other than assignment,
 *     increment and the comma, stored functions and classes (their bodies run
 *     later, so they are not inspected, apart from a class's static fields),
 *     `new Set|Map|WeakMap|WeakSet(...)` and the few built-ins listed in
 *     PURE_CALLS that read only their arguments. A function under such a
 *     call's arguments may run (`Array.from`'s mapper), so its body is checked
 *     as load-time code. Any other call or `new` (an IIFE included), a tagged
 *     template, `await`, `yield` or `delete` is flagged.
 * TypeScript and JavaScript modules under each package's src/ are scanned.
 *
 * Every published package that declares `sideEffects` is checked: a module
 * with possible load-time work must be named by the list (and `false` names
 * none). A false alarm is resolved by moving the work into a function, or,
 * after reading the module, by an entry in REVIEWED_PURE with the reason.
 *
 * Run: node --test scripts/package-side-effects.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(import.meta.url)(join(ROOT, 'node_modules', 'typescript'));

const K = ts.SyntaxKind;
const PURE_CONSTRUCTORS = new Set(['Set', 'Map', 'WeakMap', 'WeakSet']);
/** Built-ins that read only their arguments and touch no module-external state. */
const PURE_CALLS = new Set([
  'Object.freeze', 'Object.keys', 'Object.values', 'Object.entries', 'Object.fromEntries',
  'Array.from', 'Array.of', 'Symbol', 'Symbol.for', 'String.fromCharCode', 'Number', 'String', 'BigInt',
  'Math.abs', 'Math.sqrt', 'Math.hypot', 'Math.pow', 'Math.min', 'Math.max', 'Math.round', 'Math.floor', 'Math.ceil',
  'Math.cos', 'Math.sin', 'Math.tan', 'Math.atan2', 'Math.log', 'Math.log2', 'Math.log10', 'Math.trunc', 'Math.sign',
]);
const ASSIGNMENT_OPERATORS = new Set([
  K.EqualsToken, K.PlusEqualsToken, K.MinusEqualsToken, K.AsteriskEqualsToken, K.AsteriskAsteriskEqualsToken,
  K.SlashEqualsToken, K.PercentEqualsToken, K.LessThanLessThanEqualsToken, K.GreaterThanGreaterThanEqualsToken,
  K.GreaterThanGreaterThanGreaterThanEqualsToken, K.AmpersandEqualsToken, K.BarEqualsToken, K.CaretEqualsToken,
  K.AmpersandAmpersandEqualsToken, K.BarBarEqualsToken, K.QuestionQuestionEqualsToken, K.CommaToken,
]);

const hasModifier = (node, kind) => !!node.modifiers?.some((m) => m.kind === kind);
const decorated = (node) => ts.canHaveDecorators(node) && (ts.getDecorators(node)?.length ?? 0) > 0;

/**
 * The first reason `node` may do work when evaluated, or null when it is inert.
 *
 * A function's body runs when it is called, so a function that is only stored
 * (assigned, exported, put in an array, object or `new Set|Map|...`) is not
 * inspected. A function that may be called during evaluation is: anything
 * under the arguments of a PURE_CALLS callee (`Array.from`'s mapper runs
 * there, `String`/`Number` call `toString`/`valueOf`), walked as load-time
 * code. Any other call, an IIFE included, is flagged as a call already.
 */
function work(node, sf) {
  let reason = null;
  const visit = (n, invoked) => {
    if (reason) return;
    const isFunction = ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n)
      || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) || ts.isConstructorDeclaration(n);
    if (isFunction && !invoked) return;
    if (ts.isClassExpression(n) || ts.isClassDeclaration(n)) { reason = classWork(n, sf); return; }
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText(sf);
      if (!PURE_CALLS.has(callee)) { reason = `call ${callee}()`; return; }
      // An allowed callee may still run what it is given: walk its arguments' functions too.
      visit(n.expression, invoked);
      for (const arg of n.arguments) visit(arg, true);
      return;
    } else if (ts.isNewExpression(n)) {
      const callee = n.expression.getText(sf);
      if (!PURE_CONSTRUCTORS.has(callee)) { reason = `new ${callee}`; return; }
    } else if (ts.isTaggedTemplateExpression(n)) { reason = 'tagged template'; return; }
    else if (ts.isAwaitExpression(n)) { reason = 'await'; return; }
    else if (ts.isYieldExpression(n)) { reason = 'yield'; return; }
    else if (ts.isDeleteExpression(n)) { reason = 'delete'; return; }
    else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n))
      && (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken)) { reason = 'increment'; return; }
    else if (ts.isBinaryExpression(n) && ASSIGNMENT_OPERATORS.has(n.operatorToken.kind)) {
      reason = n.operatorToken.kind === K.CommaToken ? 'comma expression' : 'assignment'; return;
    }
    ts.forEachChild(n, (child) => visit(child, invoked));
  };
  visit(node, false);
  return reason;
}

/** Load-time work in a class: decorators, static blocks and static field values. */
function classWork(node, sf) {
  if (decorated(node)) return 'decorator';
  if (node.heritageClauses) {
    for (const clause of node.heritageClauses) for (const type of clause.types) {
      const r = work(type.expression, sf);
      if (r) return `${r} in extends`;
    }
  }
  for (const member of node.members) {
    if (decorated(member) || member.parameters?.some?.(decorated)) return 'decorator';
    if (ts.isClassStaticBlockDeclaration(member)) return 'static block';
    if (member.name && ts.isComputedPropertyName(member.name)) {
      const r = work(member.name.expression, sf);
      if (r) return `${r} in a computed member name`;
    }
    if (ts.isPropertyDeclaration(member) && hasModifier(member, K.StaticKeyword) && member.initializer) {
      const r = work(member.initializer, sf);
      if (r) return `${r} in a static field`;
    }
  }
  return null;
}

/** Why a top-level statement may do work at load, or null when it cannot. */
function statementWork(st, sf) {
  if (hasModifier(st, K.DeclareKeyword)) return null; // ambient: emits nothing
  if (ts.isImportDeclaration(st)) return st.importClause ? null : 'bare import';
  if (ts.isExportDeclaration(st)) return null;
  if (ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isFunctionDeclaration(st)) return null;
  if (ts.isEnumDeclaration(st)) {
    for (const member of st.members) {
      const r = member.initializer && work(member.initializer, sf);
      if (r) return `${r} in an enum member`;
    }
    return null;
  }
  if (ts.isVariableStatement(st)) {
    for (const d of st.declarationList.declarations) {
      const r = d.initializer && work(d.initializer, sf);
      if (r) return r;
    }
    return null;
  }
  if (ts.isClassDeclaration(st)) return classWork(st, sf);
  if (ts.isExportAssignment(st)) return work(st.expression, sf);
  if (ts.isExpressionStatement(st)) return ts.isStringLiteral(st.expression) ? null /* a directive */ : (work(st.expression, sf) ?? 'statement');
  if (ts.isEmptyStatement(st)) return null;
  if (ts.isModuleDeclaration(st)) return 'namespace';
  if (ts.isImportEqualsDeclaration(st)) return st.isTypeOnly ? null : 'import =';
  return ts.SyntaxKind[st.kind].replace(/Statement$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() || 'statement';
}

/** Top-level statements that may run work when the module loads. */
export function topLevelEffects(fileName, source) {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const effects = [];
  for (const st of sf.statements) {
    const reason = statementWork(st, sf);
    if (reason) effects.push(`${reason} at line ${sf.getLineAndCharacterOfPosition(st.getStart(sf)).line + 1}`);
  }
  return effects;
}

/** Whether a `sideEffects` value keeps the module at `relPath` (relative to the package). */
export function declaredEffectful(sideEffects, relPath) {
  if (sideEffects === false) return false;
  if (!Array.isArray(sideEffects)) throw new Error(`unsupported sideEffects value ${JSON.stringify(sideEffects)}`);
  return sideEffects.some((entry) => {
    // @source-text-assertion-ok refuses a sideEffects glob read from package.json JSON, not source text
    if (/[*?{[]/.test(entry)) throw new Error(`glob ${entry} is not supported by this check; name the file`);
    return entry.replace(/^\.\//, '') === relPath;
  });
}

function declaringPackages() {
  const manifests = execFileSync('git', ['ls-files', 'packages/*/package.json'], { cwd: ROOT, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
  return manifests
    .map((m) => ({ dir: dirname(m), pkg: JSON.parse(readFileSync(join(ROOT, m), 'utf8')) }))
    .filter(({ pkg }) => pkg.sideEffects !== undefined);
}

function sourceModules(dir) {
  return execFileSync('git', ['ls-files', `${dir}/src`], { cwd: ROOT, encoding: 'utf8' })
    .trim().split('\n')
    .filter((f) => /\.(tsx?|[cm]?js)$/.test(f) && !f.endsWith('.d.ts'))
    .filter((f) => !/\.(test|spec|bench)\.(tsx?|[cm]?js)$|\/__tests?__\//.test(f));
}

/**
 * Modules the detector flags whose top-level work was read and found to be
 * pure: it builds a module-local constant from local helpers or built-ins and
 * writes nothing outside the module. Each entry must still be flagged (a stale
 * entry fails), so the list only shrinks. Re-read the file before adding one.
 */
const REVIEWED_PURE = new Map([
  ['packages/ai/src/request-digest.ts', 'a module-local TextEncoder'],
  ['packages/bcf/src/ids-camera.ts', 'normalised camera basis constants built from pure vector math'],
  ['packages/clash/src/contact/shared-faces.ts', 'no-op void expression retaining an imported helper'],
  ['packages/clash/src/contact/tri-tri.ts', 'no-op void expression retaining an imported helper'],
  ['packages/clash/src/engine-wasm/index.ts', 'createLifetime constructs a module-local lazy loader holder without touching external state'],
  ['packages/clash/src/math/generated/plato.g.ts', 'generated pure math helper namespaces'],
  ['packages/create/src/in-store/wall-join-mesh.oracle.ts', 'test-only oracle (only *.test.ts import it); a normalised ray constant'],
  ['packages/data/src/generated/epsg-index.generated.ts', 'decodes a bundled literal EPSG table with JSON.parse'],
  ['packages/data/src/ifc-schema/descendants.ts', 'maps a local alias constant into a lookup table'],
  ['packages/data/src/ifc-schema/entities-ifc4-express.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/ifc-schema/generated/attributes.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/ifc-schema/generated/data-types.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/ifc-schema/generated/entities-ifc2x3.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/ifc-schema/generated/entities-ifc4.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/ifc-schema/generated/entities-ifc4x3.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/ifc-schema/generated/psets-ifc2x3.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/ifc-schema/generated/psets-ifc4.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/ifc-schema/generated/psets-ifc4x3.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/data/src/spatial-types.ts', 'maps a local enum constant into a lookup set'],
  ['packages/data/src/utf8-decode.ts', 'a module-local TextDecoder'],
  ['packages/drawing-2d/src/dxf/aci-colors.ts', 'buildAciTable builds the AutoCAD colour index lookup table from literals'],
  ['packages/drawing-2d/src/graphic-overrides/ifc-type-hierarchy.ts', 'merges local subtype and alias constants into a lookup table'],
  ['packages/drawing-2d/src/graphic-overrides/presets.ts', 'createRule builds plain rule objects from literals'],
  ['packages/drawing-2d/src/symbols/stair-arrow-symbols.ts', 'projectTo2D builds a constant arrow geometry from literals'],
  ['packages/encoding/src/guid.ts', 'populates a module-local base64 reverse lookup table'],
  ['packages/encoding/src/ifc-string.ts', 'parses local ISO-8859 codepage hex rows into lookup tables'],
  ['packages/export/src/declared-property-type.ts', 'materialises local map keys into a readonly array'],
  ['packages/export/src/entity-subgraph.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/export/src/entity-type-sets.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/export/src/ifc5-tree-scope.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/export/src/merged-empty-containers.ts', 'asSourceBytes wraps a local literal array into a source-bytes constant'],
  ['packages/export/src/merged-inverse-claims.ts', 'rule() builds plain inverse-claim descriptors from literals'],
  ['packages/export/src/reference-collector.ts', 'a module-local RegExp constant'],
  ['packages/export/src/schema-converter-ifc2x3-slots.ts', 'indexes local IFC2X3 required-slot rows into a lookup map'],
  ['packages/export/src/schema-converter-ifc4-slots.ts', 'byType indexes local IFC4/IFC4X3 required-slot rows into lookup maps'],
  ['packages/export/src/schema-converter-mep.ts', 'flattens local MEP type entries into a lookup map'],
  ['packages/export/src/subset-roots.ts', '/* @__PURE__ */ eagerSchemaTable builds a module-local schema table'],
  ['packages/export/src/unit-normalize.ts', 'module-local RegExp constants'],
  ['packages/extensions/src/audit/log.ts', 'a module-local TextEncoder'],
  ['packages/extensions/src/authoring/format-prompt.ts', 'a module-local TextDecoder'],
  ['packages/extensions/src/capability/catalogue.ts', 'maps a local capability entry list into a lookup map'],
  ['packages/extensions/src/log/writer.ts', 'a module-local TextEncoder'],
  ['packages/extensions/src/miner/starter-ideas.ts', 'plan() builds plain starter-idea records from literals'],
  ['packages/extensions/src/testing/runner.ts', 'a module-local TextDecoder'],
  ['packages/flow-nodes/src/ai-service.ts', 'joins local prompt lines into a constant string'],
  ['packages/flow-nodes/src/base64.ts', 'populates a module-local base64 reverse lookup table'],
  ['packages/flow-nodes/src/session-nodes.ts', 'optionalToken builds plain flow port metadata from literals'],
  ['packages/flow-nodes/src/speckle-receive-node.ts', 'maps local pset list into flow node parameter metadata'],
  ['packages/flow/src/digest.ts', 'a module-local TextEncoder'],
  ['packages/geo/src/engine-state.ts', 'createEngineState builds the default engine\'s empty caches; nothing is registered'],
  ['packages/geo/src/precision-grid-table.ts', 'gridSpec/utm build the EPSG-to-grid table from literals; nothing is registered'],
  ['packages/geometry/src/domain-export-call.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/geometry/src/export-payload.ts', 'lazyPayload returns a plain lazy wrapper object'],
  ['packages/geometry/src/ifc-lite-bridge.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/geometry/src/style-finishes.ts', 'a module-local Float32Array finish constant'],
  ['packages/geometry/src/worker-trace.ts', 'createWorkerTraceHost returns a module-local tracer closure without touching globals'],
  ['packages/ids-agent/src/sandbox/handles.ts', 'a module-local RegExp'],
  ['packages/ids-agent/src/tools/act-tools.ts', 'defineTool/objectSchema return plain objects; nothing is registered'],
  ['packages/ids-agent/src/tools/ask-user.ts', 'defineTool returns a plain object; nothing is registered'],
  ['packages/ids-agent/src/tools/bsdd-tools.ts', 'defineTool returns a plain object; nothing is registered'],
  ['packages/ids-agent/src/tools/ids-read.ts', 'defineTool returns a plain object; nothing is registered'],
  ['packages/ids-agent/src/tools/model-tools.ts', 'defineTool returns a plain object; nothing is registered'],
  ['packages/ids-agent/src/tools/schema-tools.ts', 'defineTool returns a plain object; nothing is registered'],
  ['packages/ids-authoring/src/bsdd/mapping.ts', 'maps a literal unit list into a constant'],
  ['packages/ids-authoring/src/document/fields.ts', 'flattens a local constant'],
  ['packages/ids-authoring/src/lint/precision.ts', 'filters a local constant'],
  ['packages/ids-authoring/src/ops/schema-values.ts', 'JSON Schema built by local obj()/ref() helpers'],
  ['packages/ids-authoring/src/ops/schema.ts', 'JSON Schema built by local obj()/ref()/buildDefs() helpers'],
  ['packages/ids-authoring/src/revision/sha256.ts', 'a module-local Uint32Array round-constant table'],
  ['packages/ids-authoring/src/sidecar/idsz.ts', 'a fixed Date constant'],
  ['packages/ids-authoring/src/sidecar/sidecar-schema.ts', 'JSON Schema built by a local object() helper'],
  ['packages/ids/src/audit/xsd/index.ts', 'joins a local IFC version token constant into a pattern string'],
  ['packages/ids/src/constraints/xsd-regex.ts', 'splits a literal Unicode category list into a lookup set'],
  ['packages/ids/src/facets/ifc2x3-type-mapping.ts', 'indexes a local mapping row list into module-local maps'],
  ['packages/ifcx/src/canonical.ts', 'a module-local TextEncoder'],
  ['packages/ifcx/src/types.ts', 'type tables derived from local constants'],
  ['packages/lens/src/presets.ts', 'typeGroups builds plain preset rule records from literals'],
  ['packages/lists/src/presets.ts', 'makePreset builds plain list preset records from literals'],
  ['packages/mutations/src/change-set-to-ops.ts', 'a module-local TextEncoder'],
  ['packages/parser/src/columnar-parser.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/parser/src/entity-extractor.ts', 'createLogger and module-local RegExp constants'],
  ['packages/parser/src/generated/ifc2x3/schema-registry.ts', '/* @__PURE__ */ eagerSchemaRegistry builds a module-local schema registry'],
  ['packages/parser/src/generated/ifc4x3/schema-registry.ts', '/* @__PURE__ */ eagerSchemaRegistry builds a module-local schema registry'],
  ['packages/parser/src/generated/schema-registry.ts', '/* @__PURE__ */ eagerSchemaRegistry builds a module-local schema registry'],
  ['packages/parser/src/generated/type-ids.ts', 'a module-local Uint32Array type-id lookup table'],
  ['packages/parser/src/georef-epset.ts', 'maps local georeferencing pset constants into lookup tables'],
  ['packages/parser/src/ifc-parser.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/parser/src/map-unit-label.ts', 'builds a module-local unit label factor map from local constants'],
  ['packages/parser/src/parse-model.ts', 'a module-local RegExp constant'],
  ['packages/parser/src/quantity-extractor.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/parser/src/query-backend-maps.ts', 'maps local RelationshipType enum values into a lookup table'],
  ['packages/parser/src/relationship-extractor.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/parser/src/source-bytes.ts', 'a module-local EmptySourceBytes singleton constant'],
  ['packages/parser/src/source-project-length-unit.ts', 'builds a module-local length unit spelling map from local constants'],
  ['packages/parser/src/spatial-hierarchy-attributes.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/parser/src/spatial-hierarchy-canonical-parent.ts', 'createLogger returns a plain module-local logger object'],
  ['packages/parser/src/step-record-boundary.vectors.ts', 'expands local whitespace test vectors into a constant array'],
  ['packages/pointcloud/src/formats/ascii-points.ts', 'a module-local TextDecoder'],
  ['packages/pointcloud/src/formats/e57.ts', 'a module-local TextDecoder'],
  ['packages/pointcloud/src/formats/pcd-header.ts', 'a module-local TextDecoder'],
  ['packages/pointcloud/src/formats/pcd.ts', 'module-local TextDecoder and typed-array scratch buffers'],
  ['packages/pointcloud/src/formats/ply.ts', 'a module-local TextDecoder'],
  ['packages/pointcloud/src/streaming/laz-perf-loader.ts', 'memoizeAsync creates a module-local lazy promise cache without running work'],
  ['packages/pointcloud/src/streaming/ply-source.ts', 'a module-local TextDecoder'],
  ['packages/pointcloud/src/streaming/ply-stream-decode.ts', 'a module-local TextDecoder'],
  ['packages/provenance/src/node-hash.ts', 'a module-local TextEncoder'],
  ['packages/renderer/src/ao-params.ts', 'spiralKernel computes a module-local AO sampling kernel from literals'],
  ['packages/renderer/src/bvh.ts', 'module-local typed-array scratch buffers'],
  ['packages/renderer/src/compact-groups.ts', 'a module-local Float32Array scratch buffer'],
  ['packages/renderer/src/deviation/deviation-pipeline.ts', 'a module-local Float32Array scratch buffer'],
  ['packages/renderer/src/deviation/deviation-statistics-kernel.ts', 'module-local typed-array scratch buffers'],
  ['packages/renderer/src/draw-stream-picks.ts', 'a module-local Uint8Array scratch buffer'],
  ['packages/renderer/src/entity-color-table.ts', 'a module-local Uint32Array scratch buffer'],
  ['packages/renderer/src/environment.ts', 'normalises a literal default sun-direction vector'],
  ['packages/renderer/src/extra-clip-planes.ts', 'module-local scratch arrays and pure WGSL string snippet'],
  ['packages/renderer/src/federation-registry.ts', 'new FederationRegistry creates an empty module-local registry instance'],
  ['packages/renderer/src/full-detail-batches.ts', 'a module-local empty FullDetailPart sentinel'],
  ['packages/renderer/src/gaussian/gaussian-pack.ts', 'module-local typed-array scratch buffers'],
  ['packages/renderer/src/instanced-render.ts', 'a module-local Float32Array scratch buffer'],
  ['packages/renderer/src/lane-pick-pass.ts', 'a module-local Float32Array scratch buffer'],
  ['packages/renderer/src/point-picker.ts', 'a module-local Float32Array scratch buffer'],
  ['packages/renderer/src/scene-bucket-routing.ts', 'module-local typed-array scratch buffers'],
  ['packages/renderer/src/scene-rect-select.ts', 'a module-local Uint8Array scratch buffer'],
  ['packages/renderer/src/section-cap-pipelines.ts', 'maps a local vertex-attribute constant into layout descriptors'],
  ['packages/renderer/src/selection-highlight.ts', 'entityHighlightImage builds an empty sentinel highlight object'],
  ['packages/renderer/src/selection-outline-frame.ts', 'a module-local Float32Array scratch buffer'],
  ['packages/renderer/src/shaders/ghost.wgsl.ts', 'deriveGhostShader builds a WGSL shader string from a local template'],
  ['packages/renderer/src/shaders/main-opaque-fast.wgsl.ts', 'withoutFragmentDiscards strips discards from a local WGSL string'],
  ['packages/renderer/src/shaders/section-2d-overlay.wgsl.ts', 'builds WGSL shader strings from local templates'],
  ['packages/renderer/src/shaders/symbolic-overlay.wgsl.ts', 'builds WGSL shader strings from local templates'],
  ['packages/renderer/src/shaders/textured.wgsl.ts', 'deriveTexturedShader builds a WGSL shader string from a local template'],
  ['packages/renderer/src/test/ortho-fidelity.ts', 'test fixture helper building constant vertex arrays'],
  ['packages/sandbox/src/bridge-create.ts', 'storeyRelativeCoords builds plain parameter schema metadata'],
  ['packages/sandbox/src/bridge-schedule.ts', 'mk/buildReturnType build plain bridge schema descriptors from literals'],
  ['packages/sandbox/src/bridge-schema.ts', 'buildModelNamespace builds a plain namespace schema object from literals'],
  ['packages/sandbox/src/bridge-structural.ts', 'mk/buildReturnType build plain bridge schema descriptors from literals'],
  ['packages/sandbox/src/creator-registry.ts', 'creates a module-local session map closure without touching external state'],
  ['packages/sandbox/src/script-surfaces.ts', 'builds local zod schemas and a module-local TextEncoder'],
  ['packages/semantic/src/profiles.ts', 'iri/type build plain semantic profile metadata from literals'],
  ['packages/source-buildagil/src/scan.ts', 'a query string built from a local constant'],
]);

const flags = (source, file = 'x.ts') => topLevelEffects(file, source);

test('inert module shapes are not flagged', () => {
  assert.deepEqual(flags([
    "'use strict';",
    "import { a } from './a.js';",
    "import type { B } from './b.js';",
    "export { c } from './c.js';",
    "export * from './d.js';",
    'export type T = string;',
    'export interface I { x: number }',
    'export enum E { A = 1, B = A << 1 }',
    'export function f() { register(1); }',
    'export const table = new Map([[1, 2]]);',
    // Concatenated so the fixture keeps a literal `${3}` without tripping no-template-curly-in-string.
    'const ids = Object.freeze({ a: 1, b: [2, `t$' + '{3}`] });',
    'export const n = -1, s = cond ? a.b : null, g = () => register(2);',
    'export const handlers = new Map([[1, () => register(5)]]), set = new Set([() => register(6)]);',
    'const copy = Array.from([1, 2]);',
    'class C { static x = 1; static y = new Set(); m() { register(3); } }',
    'export default function main() { register(4); }',
    'export { a as default };',
    'declare global { interface Window { x: number } }',
    'const R = Math.hypot(1, 2);',
  ].join('\n')), []);
});

test('every load-time form the first detector missed is flagged (#9200 review)', () => {
  const cases = {
    'register(a);': 'call register() at line 1',
    "import './polyfill.js';": 'bare import at line 1',
    'class C { static { init(); } }': 'static block at line 1',
    'const _reg = registerX(1);': 'call registerX() at line 1',
    'export const _reg = registerX(1);': 'call registerX() at line 1',
    'export default registerX(1);': 'call registerX() at line 1',
    'if (ok) registerX(1);': 'if at line 1',
    'try { registerX(1); } catch {}': 'try at line 1',
    'for (const x of xs) registerX(x);': 'for of at line 1',
    '{ registerX(1); }': 'block at line 1',
    'class Z { static x = registerX(1); }': 'call registerX() in a static field at line 1',
    'namespace N { registerX(1); }': 'namespace at line 1',
    'const y = (registerX(1), 2);': 'comma expression at line 1',
    'const y = (a, b);': 'comma expression at line 1',
    '@register class D {}': 'decorator at line 1',
    'class D { @field x = 1; }': 'decorator at line 1',
    'const t = gql`query`;': 'tagged template at line 1',
    'const v = await load();': 'await at line 1',
    'const w = await ready;': 'await at line 1',
    'const o = new Registry();': 'new Registry at line 1',
    'const k = (counter = 1);': 'assignment at line 1',
    'const i = counter++;': 'increment at line 1',
    'const { a } = registerX();': 'call registerX() at line 1',
    'const f = (() => registerX())();': 'call (() => registerX())() at line 1',
    'class W extends mixin(Base) {}': 'call mixin() in extends at line 1',
    'enum E { A = compute() }': 'call compute() in an enum member at line 1',
    'import fs = require("fs");': 'import = at line 1',
    // #9200 review: allowed callees that run what they are given, and what was always flagged.
    'const entries = Array.from([1], () => registerX());': 'call registerX() at line 1',
    'const doubled = [1, 2].map((x) => registerX(x));': 'call [1, 2].map() at line 1',
    'const once = (() => { registerX(); return 1; })();': 'call (() => { registerX(); return 1; })() at line 1',
    'const s = String({ toString() { registerX(); return ""; } });': 'call registerX() at line 1',
    'const table = Object.fromEntries([1].map((k) => [k, registerX(k)]));': 'call [1].map() at line 1',
    'export const installed = register();': 'call register() at line 1',
  };
  for (const [source, expected] of Object.entries(cases)) assert.deepEqual(flags(source), [expected], source);
});

test('JavaScript modules are parsed and checked too', () => {
  assert.deepEqual(flags('globalThis.registry = new Map();\nexport const x = 1;', 'x.mjs'), ['assignment at line 1']);
  assert.deepEqual(flags('export const ok = 1;', 'x.js'), []);
});

test('declaredEffectful reads false and file lists, and refuses globs', () => {
  assert.equal(declaredEffectful(false, 'src/index.ts'), false);
  assert.equal(declaredEffectful(['./src/index.ts', './dist/index.js'], 'src/index.ts'), true);
  assert.equal(declaredEffectful(['./src/index.ts'], 'src/other.ts'), false);
  assert.throws(() => declaredEffectful(['**/*.css'], 'src/index.ts'), /not supported/);
});

test('@ifc-lite/create and @ifc-lite/sdk declare sideEffects (#9200)', () => {
  const byName = new Map(declaringPackages().map(({ pkg }) => [pkg.name, pkg]));
  // Without a declaration the viewer's eager code keeps every module a barrel
  // re-exports, so planners only lazy code uses still land on the boot path.
  assert.equal(byName.get('@ifc-lite/create')?.sideEffects, false);
  const sdk = byName.get('@ifc-lite/sdk')?.sideEffects;
  assert.ok(Array.isArray(sdk), '@ifc-lite/sdk must list its effectful modules');
  assert.ok(declaredEffectful(sdk, 'src/index.ts'), 'the sdk index registers the schema normalizer at load');
  assert.ok(declaredEffectful(sdk, 'dist/index.js'), 'published consumers bundle dist, which needs the same entry');
});

test('every module with possible load-time work is named by its package sideEffects', () => {
  const problems = [];
  const reviewedStillFlagged = new Set();
  let checked = 0;
  for (const { dir, pkg } of declaringPackages()) {
    for (const file of sourceModules(dir)) {
      checked++;
      const effects = topLevelEffects(file, readFileSync(join(ROOT, file), 'utf8'));
      if (!effects.length || declaredEffectful(pkg.sideEffects, relative(dir, file))) continue;
      if (REVIEWED_PURE.has(file)) { reviewedStillFlagged.add(file); continue; }
      problems.push(`${file} (${pkg.name}): ${effects.join(', ')}`);
    }
  }
  assert.ok(checked > 300, `expected the sdk and create sources at least, checked ${checked}`);
  assert.deepEqual(problems, [], 'name these files in sideEffects, or move the load-time work into a function');
  assert.deepEqual([...REVIEWED_PURE.keys()].filter((file) => !reviewedStillFlagged.has(file)), [],
    'these reviewed entries are no longer flagged; delete them from REVIEWED_PURE');
});
