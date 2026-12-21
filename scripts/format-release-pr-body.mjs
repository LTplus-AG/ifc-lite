// SPDX-License-Identifier: MPL-2.0

import { globSync, readFileSync } from 'node:fs';
import { isMainEntry } from './lib/is-main-entry.mjs';

export function formatReleasePrBody(body, manifests) {
  const privateHeadings = new Set(
    manifests.filter(pkg => pkg.private).map(pkg => `## ${pkg.name}@${pkg.version}`),
  );
  return body
    .replace(
      'the packages will be published to npm automatically',
      'public packages will be published to npm automatically. Entries marked as private version bumps stay in the workspace',
    )
    .replace(/^## .+$/gm, heading => (
      privateHeadings.has(heading) ? `${heading} (private version bump)` : heading
    ));
}

if (isMainEntry(import.meta.url)) {
  // The writer has no installed dependencies. Read only the workspace manifests.
  const packages = globSync(['packages/*/package.json', 'apps/*/package.json', 'examples/*/package.json'])
    .map(file => JSON.parse(readFileSync(file, 'utf8')));
  const body = readFileSync(0, 'utf8');
  process.stdout.write(formatReleasePrBody(body, packages));
}
