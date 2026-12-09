/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import topLevelAwait from 'vite-plugin-top-level-await';

/**
 * Keep the existing TLA transform for legacy worker bundles. For Render, use
 * native TLA as in the main bundle: wrapping MuTracer's generated bundle turns
 * hoisted math functions into assignments, so an alias can observe undefined.
 */
export function workerTopLevelAwait() {
  const plugin = topLevelAwait();
  const generateBundle = plugin.generateBundle;
  if (typeof generateBundle !== 'function') throw new Error('Unexpected worker TLA plugin hook');
  plugin.generateBundle = function (...args) {
    const [, bundle] = args;
    const renderEntry = Object.values(bundle).some(item => item.type === 'chunk' && item.isEntry
      && item.facadeModuleId?.endsWith('/photoreal-render.worker.ts'));
    if (!renderEntry) return generateBundle.apply(this, args);
  };
  return plugin;
}
