/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Plugin } from 'vite';

/**
 * Mark `unplugin-icons` virtual React icon modules and the `@/icons` barrel as
 * side-effect-free with pure `forwardRef` calls so startup bundles only include
 * icons actually rendered on cold boot instead of all 92 ribbon/panel SVGs.
 */
export function pureViewerIcons(): Plugin {
  return {
    name: 'pure-viewer-icons',
    enforce: 'post',
    transform(code: string, id: string) {
      if (id.endsWith('/src/icons/index.ts')) {
        return { code, map: null, moduleSideEffects: false };
      }
      if (!id.includes('~icons/')) return null;
      return {
        code: code.replace(/(?<!\.)\bforwardRef\(/g, '/*@__PURE__*/ forwardRef('),
        map: null,
        moduleSideEffects: false,
      };
    },
  };
}
