/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Internal core <-> lazy `pkg-extras` wiring for `IfcBlobTexture` PNG/JPEG
 * decoding, kept out of public `.d.ts` files and runtime re-exports.
 */

export const INTERNAL_BRIDGE_EXPORTS = new Set([
  '__ifcLiteSetBlobRasterDecoder',
  '__ifcLiteDecodeBlobRaster',
]);

export const BLOB_RASTER_BRIDGE_JS = `let __blobRasterMissingWarned = false;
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
  if (!mod || typeof mod.__ifcLiteDecodeBlobRaster !== 'function') {
    if (!__blobRasterMissingWarned) {
      __blobRasterMissingWarned = true;
      console.warn('[ifc-lite] Embedded IfcBlobTexture decoder is not initialized; continuing without texture.');
    }
    return undefined;
  }
  return mod.__ifcLiteDecodeBlobRaster(bytes);
}`;

function stripExportedFunctionDts(dts, name) {
  const topRe = new RegExp(
    `(?:^[ \\t]*\\/\\*\\*(?:(?!\\*\\/)[\\s\\S])*\\*\\/[ \\t]*\\r?\\n)?^export\\s+(?:declare\\s+)?function\\s+${name}\\b[^;]*;[ \\t]*(?:\\r?\\n){1,2}`,
    'gm',
  );
  const initOutputRe = new RegExp(`^[ \\t]*readonly\\s+${name}\\s*:[^;]*;[ \\t]*\\r?\\n?`, 'gm');
  return dts.replace(topRe, '').replace(initOutputRe, '');
}

export function stripInternalCoreDts(coreDts) {
  return stripExportedFunctionDts(coreDts, '__ifcLiteSetBlobRasterDecoder');
}

export function stripInternalExtrasDts(extrasDts) {
  return stripExportedFunctionDts(extrasDts, '__ifcLiteDecodeBlobRaster');
}

/**
 * Make `__ifcLiteSetBlobRasterDecoder` module-private in `pkg/ifc-lite.js` and
 * invoke it from `__wbg_finalize_init` so both `init()` and `initSync()` (plus
 * shared-module workers and trap recovery) register the bridge automatically.
 */
export function wireCoreBlobRasterBridge(coreJs) {
  if (!coreJs.includes('__ifcLiteSetBlobRasterDecoder')) return coreJs;
  const exportFn = /^export function __ifcLiteSetBlobRasterDecoder\(/gm;
  if ([...coreJs.matchAll(exportFn)].length !== 1) {
    throw new Error(
      'Unexpected __ifcLiteSetBlobRasterDecoder export shape in pkg/ifc-lite.js; update stitch-blob-raster.mjs.',
    );
  }
  const finalizeTail = /^([ \t]*)wasm\.__wbindgen_start\(\);\r?\n\1return wasm;\r?\n\}/gm;
  if ([...coreJs.matchAll(finalizeTail)].length !== 1) {
    throw new Error(
      'Unexpected wasm-bindgen __wbg_finalize_init shape in pkg/ifc-lite.js; update stitch-blob-raster.mjs.',
    );
  }
  return coreJs
    .replace(exportFn, 'function __ifcLiteSetBlobRasterDecoder(')
    .replace(
      finalizeTail,
      (_, indent) =>
        `${indent}wasm.__wbindgen_start();\n${indent}__ifcLiteSetBlobRasterDecoder(__decodeBlobRasterBridge);\n${indent}return wasm;\n}`,
    );
}
