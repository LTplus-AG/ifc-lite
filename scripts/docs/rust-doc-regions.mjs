/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The generate-docs-sections.mjs regions stamped from files under `rust/`:
 * the Python wheel's README and the processing crate's worked example. Each
 * takes the path of its source file and returns the region body. The paths
 * stay spelled in generate-docs-sections.mjs, the gate's own source, which
 * is what the CI path-coverage census (scripts/check-ci-path-coverage.mjs)
 * reads; it records them as `rust/**`.
 */

import { readFileSync } from 'node:fs';

/**
 * python-api: the whole `rust/python/README.md` body (everything after its
 * own `# ifclite-geom` title), stamped into `docs/api/python.md` so the docs
 * site, the GitHub README and the PyPI project page — which renders the same
 * README — cannot drift apart (#4899). Only the relative `./examples/...`
 * links are rewritten, since this page is not sitting next to
 * `rust/python/examples` the way the README is.
 */
export function genPythonApi(readmePath) {
  const readme = readFileSync(readmePath, 'utf-8');
  const lines = readme.split('\n');
  const firstHeading = lines.findIndex((line) => line.startsWith('# '));
  if (firstHeading === -1) {
    throw new Error(`${readmePath} has no top-level \`# \` heading to strip`);
  }
  let body = lines.slice(firstHeading + 1).join('\n').trim();

  const EXAMPLES_DIR =
    'https://github.com/LTplus-AG/ifc-lite/tree/main/rust/python/examples';
  const EXAMPLES_FILE =
    'https://github.com/LTplus-AG/ifc-lite/blob/main/rust/python/examples';
  body = body.replace(/\]\(\.\/examples\/([^)]+)\)/g, `](${EXAMPLES_FILE}/$1)`);
  body = body.replace(/\]\(\.\/examples\)/g, `](${EXAMPLES_DIR})`);

  return body;
}

/**
 * rust-worked-example: the doctest in `rust/processing/src/worked_example.md`,
 * which `rust/processing/src/lib.rs` includes as crate docs, so
 * `cargo test --doc` compiles and runs the example the page shows, with
 * rustdoc's hidden lines left out as rustdoc renders it.
 */
export function genRustWorkedExample(source) {
  const lines = readFileSync(source, 'utf-8').split(/\r?\n/);
  // A bare fence only: rustdoc compiles and runs it as Rust, where an info
  // string can make it skip (`ignore`), expect failure, or not be Rust.
  const open = lines.indexOf('```');
  const close = lines.indexOf('```', open + 1);
  if (open === -1 || close === -1) throw new Error(`${source} has no bare \`\`\` fenced example`);
  // Rustdoc's rule: a line whose trimmed text is `#` or starts `# ` is
  // hidden; a leading `##` is the escape for a shown `#`.
  const visible = lines
    .slice(open + 1, close)
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed !== '#' && !trimmed.startsWith('# ');
    })
    .map((line) => line.replace(/^(\s*)##/, '$1#'));
  return ['```rust', ...visible, '```'].join('\n');
}
