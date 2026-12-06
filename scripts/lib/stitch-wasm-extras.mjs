#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stitch the lazy `@ifc-lite/wasm/extras` bridge into `packages/wasm/pkg/`
 * after wasm-pack builds both `pkg` (`--features core`) and `pkg-extras`
 * (`--features extras`).
 *
 * Keeps `@ifc-lite/wasm`'s public API surface 100% intact while ensuring
 * browsers never download or compile `ifc-lite-extras_bg.wasm` until a feature
 * calls `initExtras()` (or imports `@ifc-lite/wasm/extras` directly). Under
 * Node.js (20.19+ / 22.12+), calling an extras export auto-initializes
 * `pkg-extras` synchronously via `process.getBuiltinModule('node:module').createRequire`;
 * older Node runtimes fall back cleanly to `await initExtras()`.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isMainEntry } from './is-main-entry.mjs';
import { compareWasmExports } from './wasm-export-parity.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MARKER_JS = '// ifc-lite lazy extras bridge (scripts/lib/stitch-wasm-extras.mjs)';
const MARKER_DTS = '// ifc-lite lazy extras declarations (scripts/lib/stitch-wasm-extras.mjs)';

function parseDts(filename, text) {
  return ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function fullNodeText(node, text) {
  return text.slice(node.getFullStart(), node.getEnd()).trimStart();
}

function topLevelInfo(source, text) {
  const names = new Set();
  let ifcApi = null;
  const decls = [];
  for (const stmt of source.statements) {
    if (ts.isClassDeclaration(stmt) && stmt.name) {
      const name = stmt.name.text;
      names.add(name);
      if (name === 'IfcAPI') ifcApi = stmt;
      decls.push({ kind: 'class', name, text: fullNodeText(stmt, text), node: stmt });
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const isDefault = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if (!isDefault) {
        const name = stmt.name.text;
        names.add(name);
        decls.push({ kind: 'function', name, text: fullNodeText(stmt, text), node: stmt });
      }
    } else if (ts.isInterfaceDeclaration(stmt) && stmt.name) {
      names.add(stmt.name.text);
      decls.push({ kind: 'interface', name: stmt.name.text, text: fullNodeText(stmt, text), node: stmt });
    } else if (ts.isTypeAliasDeclaration(stmt) && stmt.name) {
      names.add(stmt.name.text);
      decls.push({ kind: 'type', name: stmt.name.text, text: fullNodeText(stmt, text), node: stmt });
    } else if (ts.isEnumDeclaration(stmt) && stmt.name) {
      names.add(stmt.name.text);
      decls.push({ kind: 'enum', name: stmt.name.text, text: fullNodeText(stmt, text), node: stmt });
    }
  }
  return { names, ifcApi, decls };
}

function classMembers(cls, text) {
  const members = [];
  for (const member of cls.members) {
    if (ts.isConstructorDeclaration(member)) continue;
    const nameNode = member.name;
    if (!nameNode || (!ts.isIdentifier(nameNode) && !ts.isStringLiteral(nameNode))) continue;
    const name = nameNode.text;
    if (name === 'free') continue;
    members.push({ name, text: fullNodeText(member, text), node: member });
  }
  return members;
}

export function buildLazyExtrasBridgeJs({ extrasMethods, extrasFunctions, extrasClasses }) {
  const methodList = JSON.stringify(extrasMethods);
  const fnDecls = extrasFunctions
    .map((fn) => `export function ${fn}(...args) { return __requireExtras(${JSON.stringify(fn)}).${fn}(...args); }`)
    .join('\n');
  const clsDecls = extrasClasses
    .map((cls) => `export const ${cls} = __wrapExtrasClass(${JSON.stringify(cls)});`)
    .join('\n');

  return `
${MARKER_JS}
let __extrasMod = null;
let __extrasReady = null;
let __extrasInitKey;
const __FN_PROPS = new Set(['length', 'toString', 'valueOf', 'call', 'apply', 'bind', 'constructor']);
function __unwrapExtrasInput(module_or_path) {
  if (typeof module_or_path === 'object' && module_or_path !== null && 'module_or_path' in module_or_path) {
    return module_or_path.module_or_path;
  }
  return module_or_path;
}
function __resolveNodeExtrasPaths() {
  const proc = globalThis.process;
  if (!proc || typeof proc.getBuiltinModule !== 'function' || !import.meta.url.startsWith('file:')) return null;
  const nodeModule = proc.getBuiltinModule('node:module');
  const nodeFs = proc.getBuiltinModule('node:fs');
  const nodePath = proc.getBuiltinModule('node:path');
  const nodeUrl = proc.getBuiltinModule('node:url');
  if (!nodeModule || !nodeFs || !nodePath || !nodeUrl) return null;
  const baseDir = nodePath.dirname(nodeUrl.fileURLToPath(import.meta.url));
  const extrasJs = nodePath.join(baseDir, '..', 'pkg-extras', 'ifc-lite-extras.js');
  const extrasWasm = extrasJs.replace(/\\.js$/, '_bg.wasm');
  return { nodeModule, nodeFs, extrasJs, extrasWasm };
}
function __resolveNodeExtras() {
  const ctx = __resolveNodeExtrasPaths();
  if (!ctx) return null;
  let mod;
  try {
    const req = ctx.nodeModule.createRequire(import.meta.url);
    mod = req(ctx.extrasJs);
  } catch (err) {
    if (err && (err.code === 'ERR_REQUIRE_ESM' || err.code === 'ERR_UNSUPPORTED_ESM_URL_SCHEME')) {
      return null;
    }
    throw err;
  }
  mod.initSync({ module: ctx.nodeFs.readFileSync(ctx.extrasWasm) });
  __extrasMod = mod;
  return mod;
}
export function initExtras(module_or_path) {
  if (__extrasMod) return Promise.resolve();
  const key = __unwrapExtrasInput(module_or_path);
  if (__extrasReady && (key === undefined || key === __extrasInitKey)) return __extrasReady;
  __extrasInitKey = key;
  const pending = (async () => {
    const mod = await import('../pkg-extras/ifc-lite-extras.js');
    if (__extrasMod) return;
    let initInput = key;
    if (initInput === undefined) {
      const ctx = __resolveNodeExtrasPaths();
      if (ctx) initInput = ctx.nodeFs.readFileSync(ctx.extrasWasm);
    }
    const arg = initInput === undefined ? undefined : { module_or_path: initInput };
    await mod.default(arg);
    __extrasMod = mod;
  })();
  pending.catch(() => {
    if (__extrasReady === pending) {
      __extrasReady = null;
      __extrasInitKey = undefined;
    }
  });
  __extrasReady = pending;
  return pending;
}
function __requireExtras(name) {
  if (__extrasMod) return __extrasMod;
  const nodeMod = __resolveNodeExtras();
  if (nodeMod) return nodeMod;
  throw new Error(\`@ifc-lite/wasm extras module not initialized; await initExtras() before using \${name}.\`);
}
function __wrapExtrasClass(name) {
  const target = function() {};
  return new Proxy(target, {
    construct(_t, args) { return new (__requireExtras(name)[name])(...args); },
    get(t, prop) {
      if (prop === Symbol.hasInstance) return (inst) => __extrasMod !== null && inst instanceof __extrasMod[name];
      if (prop === 'prototype') return __extrasMod ? __extrasMod[name].prototype : t.prototype;
      if (prop === 'name') return name;
      if (__extrasMod === null) {
        if (prop === 'then' || prop === '$$typeof' || prop === '__esModule' || typeof prop === 'symbol') {
          return undefined;
        }
        if (__FN_PROPS.has(prop)) {
          const val = Reflect.get(t, prop, t);
          return typeof val === 'function' ? val.bind(t) : val;
        }
      }
      const cls = __requireExtras(name)[name];
      return Reflect.get(cls, prop, cls);
    },
    getPrototypeOf() { return __extrasMod ? Object.getPrototypeOf(__extrasMod[name]) : Function.prototype; },
  });
}
for (const __m of ${methodList}) {
  IfcAPI.prototype[__m] = function(...args) {
    if (!this || !this.__wbg_ptr) throw new Error('Attempt to use a moved value');
    const ext = new (__requireExtras(__m).IfcAPI)();
    let __async = false;
    let __threw = false;
    try {
      const res = ext[__m](...args);
      if (res && typeof res.then === 'function') {
        __async = true;
        return Promise.resolve(res).finally(() => ext.free());
      }
      return res;
    } catch (err) {
      __threw = true;
      throw err;
    } finally {
      if (!__async) {
        if (__threw) {
          try { ext.free(); } catch { /* swallow-ok: preserve original WASM trap/error */ }
        } else {
          ext.free();
        }
      }
    }
  };
}
${fnDecls}
${clsDecls}
`;
}

export function stitchWasmExtras({ pkgDir, extrasDir }) {
  const coreDtsPath = join(pkgDir, 'ifc-lite.d.ts');
  const coreJsPath = join(pkgDir, 'ifc-lite.js');
  const extrasDtsPath = join(extrasDir, 'ifc-lite-extras.d.ts');

  const coreDts = readFileSync(coreDtsPath, 'utf8');
  const coreJs = readFileSync(coreJsPath, 'utf8');
  const extrasDts = readFileSync(extrasDtsPath, 'utf8');

  if (coreJs.includes(MARKER_JS) || coreDts.includes(MARKER_DTS)) {
    throw new Error('pkg/ifc-lite.{js,d.ts} already stitched; rebuild pkg before stitching again.');
  }

  const coreSrc = parseDts('ifc-lite.d.ts', coreDts);
  const extrasSrc = parseDts('ifc-lite-extras.d.ts', extrasDts);
  const coreInfo = topLevelInfo(coreSrc, coreDts);
  const extrasInfo = topLevelInfo(extrasSrc, extrasDts);

  if (!coreInfo.ifcApi || !extrasInfo.ifcApi) {
    throw new Error('Expected export class IfcAPI in both core and extras declarations.');
  }

  const coreApiMethods = new Set(classMembers(coreInfo.ifcApi, coreDts).map((m) => m.name));
  const extrasApiMembers = classMembers(extrasInfo.ifcApi, extrasDts)
    .filter((m) => !coreApiMethods.has(m.name));
  for (const member of extrasApiMembers) {
    if (!ts.isMethodDeclaration(member.node)) {
      throw new Error(
        `Unsupported non-method member '${member.name}' on extras IfcAPI; update stitch-wasm-extras.mjs to delegate it.`,
      );
    }
  }
  const extrasMethods = [...new Set(extrasApiMembers.map((m) => m.name))].sort();

  const extrasTypes = extrasInfo.decls.filter(
    (d) => (d.kind === 'interface' || d.kind === 'type' || d.kind === 'enum') && !coreInfo.names.has(d.name),
  );
  const extrasClassDecls = extrasInfo.decls.filter(
    (d) => d.kind === 'class' && d.name !== 'IfcAPI' && !coreInfo.names.has(d.name),
  );
  const extrasFnDecls = extrasInfo.decls.filter(
    (d) => d.kind === 'function' && !coreInfo.names.has(d.name),
  );

  // Insert extras IfcAPI methods directly before the closing `}` of core's IfcAPI.
  const closeIdx = coreDts.lastIndexOf('}', coreInfo.ifcApi.getEnd());
  if (closeIdx < 0) throw new Error('Could not locate closing brace of IfcAPI in pkg/ifc-lite.d.ts.');
  const methodBlock = extrasApiMembers.map((m) => `  ${m.text.replace(/\n/g, '\n  ')}`).join('\n');
  let mergedDts = `${coreDts.slice(0, closeIdx)}\n${methodBlock}\n${coreDts.slice(closeIdx)}`;

  const appendedDts = [
    '',
    MARKER_DTS,
    ...extrasTypes.map((d) => d.text),
    ...extrasClassDecls.map((d) => d.text),
    ...extrasFnDecls.map((d) => d.text),
    '/** Lazily load and initialize the secondary `@ifc-lite/wasm/extras` module (exporters, LandXML, clash, scan, appearance, 2D/zone tools). Safe to call repeatedly; in Node.js 20.19+/22.12+ extras also auto-initialize synchronously on first call. */',
    'export function initExtras(module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<void>;',
    '',
  ].join('\n\n');
  mergedDts = `${mergedDts.trimEnd()}\n${appendedDts}`;

  const extrasFunctions = extrasFnDecls.map((d) => d.name).sort();
  const extrasClasses = extrasClassDecls.map((d) => d.name).sort();
  const mergedJs = `${coreJs.trimEnd()}\n${buildLazyExtrasBridgeJs({ extrasMethods, extrasFunctions, extrasClasses })}`;

  const parity = compareWasmExports(mergedDts, mergedJs);
  if (parity.missing.length > 0 || parity.extra.length > 0) {
    throw new Error(
      `Stitched export parity mismatch — missing: [${parity.missing.join(', ')}], extra: [${parity.extra.join(', ')}]`,
    );
  }

  writeFileSync(coreDtsPath, mergedDts);
  writeFileSync(coreJsPath, mergedJs);

  return {
    extrasMethods: extrasMethods.length,
    extrasFunctions: extrasFunctions.length,
    extrasClasses: extrasClasses.length,
    extrasTypes: extrasTypes.length,
  };
}

if (isMainEntry(import.meta.url)) {
  const pkgDir = resolve(process.argv[2] ?? join(ROOT, 'packages/wasm/pkg'));
  const extrasDir = resolve(process.argv[3] ?? join(ROOT, 'packages/wasm/pkg-extras'));
  const stats = stitchWasmExtras({ pkgDir, extrasDir });
  console.log(
    `🧩 stitched lazy extras bridge into ${pkgDir}: ` +
      `${stats.extrasMethods} IfcAPI methods, ${stats.extrasFunctions} functions, ` +
      `${stats.extrasClasses} classes, ${stats.extrasTypes} types`,
  );
}
