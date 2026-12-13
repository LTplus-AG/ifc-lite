// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// #13347 Simulate missing build products without touching the developer's build.
const out = mkdtempSync(join(tmpdir(), 'product-proof-'));
const result = join(out, 'result.json');
process.argv[2] = out;
try {
  for (const missing of ['product_edit.js', 'ifcx/dist/index.js']) {
    writeFileSync(result, '{"comparisons":48}');
    const failure = new Error('Missing ' + missing);
    const hook = registerHooks({
      resolve(specifier, context, next) {
        if (specifier.endsWith('/' + missing)) throw failure;
        return next(specifier, context);
      },
    });
    try {
      await assert.rejects(import('./prove.mts?' + missing), error => error === failure);
      assert.equal(existsSync(result), false, 'Stale success after missing ' + missing);
    } finally {
      hook.deregister();
    }
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
