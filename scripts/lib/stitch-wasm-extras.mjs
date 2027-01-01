#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stitch the lazy `@ifc-lite/wasm/extras` bridge into `packages/wasm/pkg/`
 * after wasm-pack builds both `pkg` (`--features core`) and `pkg-extras`
 * (`--features extras`).
 *
 * Uses Node builtins only (no `node_modules` dependencies) so `build-wasm.sh`
 * works in `pnpm install`-free CI jobs (`wasm-build-cache.yml`, `na-wasm`).
 * Keeps extras-backed names on `@ifc-lite/wasm`. Browsers load their WASM
 * only after a feature requests it through `initExtras()` or initializes
 * `@ifc-lite/wasm/extras` directly. Node can also initialize synchronously
 * if `require(esm)` is enabled and the package files are installed on disk.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './is-main-entry.mjs';
import { parseClassMembers, parseTopLevelDecls, stripExportedFunctionDts } from './wasm-dts-scanner.mjs';
import { compareWasmExports } from './wasm-export-parity.mjs';

const INTERNAL_BRIDGE_EXPORTS = new Set(['__ifcLiteSetBlobRasterDecoder', '__ifcLiteDecodeBlobRaster']);
const BLOB_RASTER_BRIDGE_JS = `let __blobRasterMissingWarned = false;
let __blobRasterLoadingWarned = false;
function __decodeBlobRasterBridge(bytes) {
  let mod = __extrasMod;
  if (!mod && !__extrasReady) {
    try {
      mod = __resolveNodeExtras();
    } catch (err) {
      if (!__blobRasterMissingWarned) {
        __blobRasterMissingWarned = true;
        console.warn('[ifc-lite] Embedded IfcBlobTexture decoder failed to initialize; continuing without texture:', err);
      }
      return undefined;
    }
  }
  if (!mod && __extrasReady) {
    if (!__blobRasterLoadingWarned) {
      __blobRasterLoadingWarned = true;
      console.warn('[ifc-lite] Embedded IfcBlobTexture decoder is still loading; continuing without texture. Await initExtras() before loading a textured model synchronously.');
    }
    return undefined;
  }
  if (!mod || typeof mod.__ifcLiteDecodeBlobRaster !== 'function') {
    if (!__blobRasterMissingWarned) {
      __blobRasterMissingWarned = true;
      console.warn('[ifc-lite] Embedded IfcBlobTexture decoder is not initialized; continuing without texture.');
    }
    return undefined;
  }
  return mod.__ifcLiteDecodeBlobRaster(bytes);
}`;

export function wireCoreBlobRasterBridge(coreJs) {
  if (!coreJs.includes('__ifcLiteSetBlobRasterDecoder')) return coreJs;
  const exportFn = /^export function __ifcLiteSetBlobRasterDecoder\(/gm;
  if ([...coreJs.matchAll(exportFn)].length !== 1) throw new Error('Unexpected __ifcLiteSetBlobRasterDecoder export shape in pkg/ifc-lite.js; update stitch-wasm-extras.mjs.');
  const finalizeTail = /^([ \t]*)wasm\.__wbindgen_start\(\);\r?\n\1return wasm;\r?\n\}/gm;
  if ([...coreJs.matchAll(finalizeTail)].length !== 1) throw new Error('Unexpected wasm-bindgen __wbg_finalize_init shape in pkg/ifc-lite.js; update stitch-wasm-extras.mjs.');
  return coreJs
    .replace(exportFn, 'function __ifcLiteSetBlobRasterDecoder(')
    .replace(finalizeTail, (_, indent) => `${indent}wasm.__wbindgen_start();\n${indent}__ifcLiteSetBlobRasterDecoder(__decodeBlobRasterBridge);\n${indent}return wasm;\n}`);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MARKER_JS = '// ifc-lite lazy extras bridge (scripts/lib/stitch-wasm-extras.mjs)';
const MARKER_DTS = '// ifc-lite lazy extras declarations (scripts/lib/stitch-wasm-extras.mjs)';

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
${BLOB_RASTER_BRIDGE_JS}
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
async function __readNodeExtrasBytesAsync() {
  const proc = globalThis.process;
  if (!proc || !proc.versions || !proc.versions.node || !import.meta.url.startsWith('file:')) return undefined;
  const fsMod = 'node:fs/promises';
  const pathMod = 'node:path';
  const urlMod = 'node:url';
  const [{ readFile }, { dirname, join }, { fileURLToPath }] = await Promise.all([
    import(/* @vite-ignore */ fsMod),
    import(/* @vite-ignore */ pathMod),
    import(/* @vite-ignore */ urlMod),
  ]);
  return readFile(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'pkg-extras', 'ifc-lite-extras.js').replace(/\\.js$/, '_bg.wasm'),
  );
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
  const key = __unwrapExtrasInput(module_or_path);
  // Observe promised inputs synchronously so Node never raises an unhandled rejection before await/dedup.
  if (key && typeof key.then === 'function') key.then(() => {}, () => {});
  if (__extrasMod) return Promise.resolve();
  if (__extrasReady) {
    if (key === undefined || key === __extrasInitKey) return __extrasReady;
    return __extrasReady.then(
      () => undefined,
      () => initExtras(module_or_path),
    );
  }
  __extrasInitKey = key;
  let pending;
  pending = (async () => {
    try {
      const mod = await import('../pkg-extras/ifc-lite-extras.js');
      if (__extrasMod) return;
      let initInput = key;
      if (initInput === undefined) {
        const ctx = __resolveNodeExtrasPaths();
        initInput = ctx ? ctx.nodeFs.readFileSync(ctx.extrasWasm) : await __readNodeExtrasBytesAsync();
      }
      const arg = initInput === undefined ? undefined : { module_or_path: initInput };
      await mod.default(arg);
      __extrasMod = mod;
    } finally {
      if (__extrasReady === pending) {
        __extrasReady = null;
        __extrasInitKey = undefined;
      }
    }
  })();
  __extrasReady = pending;
  return pending;
}
function __requireExtras(name) {
  if (__extrasMod) return __extrasMod;
  if (__extrasReady) {
    throw new Error(\`@ifc-lite/wasm extras initialization is in progress; await initExtras() before using \${name}.\`);
  }
  const nodeMod = __resolveNodeExtras();
  if (nodeMod) return nodeMod;
  throw new Error(\`@ifc-lite/wasm extras module not initialized; await initExtras() before using \${name}.\`);
}
function __wrapExtrasClass(name) {
  const earlyPrototype = {};
  // A bound function is constructable without an own prototype slot.
  const target = (function() {}).bind(null);
  delete target.name;
  delete target.length;
  const wrapper = new Proxy(target, {
    apply() { throw new TypeError(\`Class constructor \${name} cannot be invoked without 'new'\`); },
    construct(t, args, newTarget) {
      const cls = __requireExtras(name)[name];
      const prototype = newTarget === wrapper ? null : newTarget.prototype;
      const instance = new cls(...args);
      if (prototype && (typeof prototype === 'object' || typeof prototype === 'function')) {
        // A subclass declared before init extends the placeholder prototype.
        Object.setPrototypeOf(earlyPrototype, cls.prototype);
        Object.setPrototypeOf(instance, prototype);
      }
      return instance;
    },
    get(t, prop) {
      if (prop === Symbol.hasInstance) {
        return function(inst) {
          if (this === wrapper) return __extrasMod !== null && inst instanceof __extrasMod[name];
          return Function.prototype[Symbol.hasInstance].call(this, inst);
        };
      }
      if (prop === 'prototype') return __extrasMod ? __extrasMod[name].prototype : earlyPrototype;
      if (prop === 'name') return name;
      if (__extrasMod === null) {
        if (prop === 'then' || prop === '$$typeof' || prop === '__esModule' || typeof prop === 'symbol') {
          return undefined;
        }
        if (__FN_PROPS.has(prop)) {
          const val = Reflect.get(t, prop, t);
          // Bind function methods to the proxy so they still run its call and construction traps.
          return typeof val === 'function' && prop !== 'constructor' ? val.bind(wrapper) : val;
        }
      }
      const cls = __requireExtras(name)[name];
      return Reflect.get(cls, prop, cls);
    },
  });
  return wrapper;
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
        return Promise.resolve(res).then(
          (val) => { ext.free(); return val; },
          (err) => { try { ext.free(); } catch { /* swallow-ok: preserve original WASM trap/error */ } throw err; },
        );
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

function guardExtrasInitialization(js) {
  if (!js.includes('__wbg_finalize_init(')) return js;
  const finalize = /^function __wbg_finalize_init\(instance, module\) \{\n((?:[ \t].*\n)*)    wasm\.__wbindgen_start\(\);\n    return wasm;\n\}/gm;
  const resume = /(^[ \t]*const \{ instance, module \} = await __wbg_load\(await module_or_path, imports\);)(?:[ \t]*\r?\n)+([ \t]*)(return __wbg_finalize_init\(instance, module\);)/gm;
  const fastPath = /^([ \t]*)if \(wasm !== undefined\) return wasm;$/gm;
  if ([...js.matchAll(finalize)].length !== 1 || [...js.matchAll(resume)].length !== 1 || [...js.matchAll(fastPath)].length !== 2) {
    throw new Error('Unexpected wasm-bindgen __wbg_init_once finalize shape in pkg-extras/ifc-lite-extras.js; update stitch-wasm-extras.mjs guard.');
  }
  // The generated startup needs the exports during __wbindgen_start, but only
  // a successfully started instance should win over a pending async load.
  return js.replace(finalize, (_, setup) => {
    const resets = (setup.match(/^    cached\w+ = null;$/gm) ?? []).map((line) => `    ${line}\n`).join('');
    return `let __ifcLiteExtrasInitialized = false;
function __wbg_finalize_init(instance, module) {
    if (wasm !== undefined) throw new Error('WASM extras startup is in progress');
${setup}    try {
        wasm.__wbindgen_start();
    } catch (error) {
        wasmInstance = wasm = wasmModule = undefined;
${resets}        throw error;
    }
    __ifcLiteExtrasInitialized = true;
    return wasm;
}`;
  }).replace(fastPath, '$1if (__ifcLiteExtrasInitialized) return wasm;')
    .replace(resume, '$1\n$2if (__ifcLiteExtrasInitialized) return wasm;\n$2$3');
}

export function stitchWasmExtras({ pkgDir, extrasDir }) {
  const core = resolve(pkgDir);
  if (basename(core) !== 'pkg' || resolve(extrasDir) !== resolve(core, '../pkg-extras')) {
    throw new Error('Expected sibling pkg and pkg-extras directories for WASM stitching');
  }
  const coreDtsPath = join(pkgDir, 'ifc-lite.d.ts');
  const coreJsPath = join(pkgDir, 'ifc-lite.js');
  const extrasDtsPath = join(extrasDir, 'ifc-lite-extras.d.ts');
  const extrasJsPath = join(extrasDir, 'ifc-lite-extras.js');

  const coreDts = stripExportedFunctionDts(readFileSync(coreDtsPath, 'utf8'), '__ifcLiteSetBlobRasterDecoder');
  const coreJs = wireCoreBlobRasterBridge(readFileSync(coreJsPath, 'utf8'));
  const rawExtrasDts = readFileSync(extrasDtsPath, 'utf8');
  const extrasDts = stripExportedFunctionDts(rawExtrasDts, '__ifcLiteDecodeBlobRaster');
  const extrasJs = readFileSync(extrasJsPath, 'utf8');

  if (coreJs.includes(MARKER_JS) || coreDts.includes(MARKER_DTS)) {
    throw new Error('pkg/ifc-lite.{js,d.ts} already stitched; rebuild pkg before stitching again.');
  }

  const guardedExtrasJs = guardExtrasInitialization(extrasJs);

  const coreInfo = parseTopLevelDecls(coreDts);
  const extrasInfo = parseTopLevelDecls(extrasDts);

  if (!coreInfo.ifcApi || !extrasInfo.ifcApi) {
    throw new Error('Expected export class IfcAPI in both core and extras declarations.');
  }

  const coreApiMethods = new Set(parseClassMembers(coreDts, coreInfo.ifcApi).map((m) => m.name));
  const extrasApiMembers = parseClassMembers(extrasDts, extrasInfo.ifcApi).filter((m) => !coreApiMethods.has(m.name));
  for (const member of extrasApiMembers) {
    if (!member.isMethod) throw new Error(`Unsupported non-method member '${member.name}' on extras IfcAPI; update stitch-wasm-extras.mjs to delegate it.`);
  }
  const extrasMethods = [...new Set(extrasApiMembers.map((m) => m.name))].sort();

  for (const decl of extrasInfo.decls) {
    if ((decl.kind === 'enum' || decl.kind === 'var') && !coreInfo.names.has(decl.name)) {
      throw new Error(`Unsupported runtime ${decl.kind} '${decl.name}' in pkg-extras; update stitch-wasm-extras.mjs to proxy it.`);
    }
  }
  const extrasTypes = extrasInfo.decls.filter((d) => (d.kind === 'interface' || d.kind === 'type' || d.kind === 'const-enum') && !coreInfo.names.has(d.name));
  const extrasClassDecls = extrasInfo.decls.filter((d) => d.kind === 'class' && d.name !== 'IfcAPI' && !coreInfo.names.has(d.name));
  const extrasFnDecls = extrasInfo.decls.filter((d) => d.kind === 'function' && !coreInfo.names.has(d.name) && !INTERNAL_BRIDGE_EXPORTS.has(d.name));

  // Insert extras IfcAPI methods directly before the closing `}` of core's IfcAPI.
  const closeIdx = coreInfo.ifcApi.closeBrace;
  const methodBlock = extrasApiMembers.map((m) => m.text.split('\n').map((line) => (line.trim() ? `    ${line.trimStart()}` : '')).join('\n')).join('\n');
  let mergedDts = `${coreDts.slice(0, closeIdx)}\n${methodBlock}\n${coreDts.slice(closeIdx)}`;

  const appendedDts = [
    '',
    MARKER_DTS,
    ...extrasTypes.map((d) => d.text),
    ...extrasClassDecls.map((d) => d.text),
    ...extrasFnDecls.map((d) => d.text),
    '/** Lazily load and initialize the secondary `@ifc-lite/wasm/extras` module (exporters, LandXML, clash, scan, appearance, 2D/zone tools). Safe to call repeatedly; in Node.js 20.19+/22.12+ extras can also initialize synchronously if require(esm) is enabled and the package files are installed on disk. */',
    'export function initExtras(module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<void>;',
    '',
  ].join('\n\n');
  mergedDts = `${mergedDts.trimEnd()}\n${appendedDts}`;

  const extrasFunctions = extrasFnDecls.map((d) => d.name).sort();
  const extrasClasses = extrasClassDecls.map((d) => d.name).sort();
  const mergedJs = `${coreJs.trimEnd()}\n${buildLazyExtrasBridgeJs({ extrasMethods, extrasFunctions, extrasClasses })}`;

  const parity = compareWasmExports(mergedDts, mergedJs);
  if (parity.missing.length > 0 || parity.extra.length > 0) throw new Error(`Stitched export parity mismatch — missing: [${parity.missing.join(', ')}], extra: [${parity.extra.join(', ')}]`);

  if (extrasDts !== rawExtrasDts) writeFileSync(extrasDtsPath, extrasDts);
  if (guardedExtrasJs !== extrasJs) writeFileSync(extrasJsPath, guardedExtrasJs);
  writeFileSync(coreDtsPath, mergedDts);
  writeFileSync(coreJsPath, mergedJs);
  return { extrasMethods: extrasMethods.length, extrasFunctions: extrasFunctions.length, extrasClasses: extrasClasses.length, extrasTypes: extrasTypes.length };
}

if (isMainEntry(import.meta.url)) {
  const pkgDir = resolve(process.argv[2] ?? join(ROOT, 'packages/wasm/pkg'));
  const extrasDir = resolve(process.argv[3] ?? join(ROOT, 'packages/wasm/pkg-extras'));
  const stats = stitchWasmExtras({ pkgDir, extrasDir });
  console.log(`🧩 stitched lazy extras bridge into ${pkgDir}: ${stats.extrasMethods} IfcAPI methods, ${stats.extrasFunctions} functions, ${stats.extrasClasses} classes, ${stats.extrasTypes} types`);
}
