/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Glob reading for scripts/check-test-glob-coverage.mjs: a vitest config's
 * `include:` array, and the `find -name` patterns in test scripts. Not the
 * picomatch-style globToRegExp in ./ci-path-coverage.mjs, which refuses
 * `{a,b}`. Pure, no imports.
 */

/**
 * Minimal glob -> RegExp, sufficient for the `include:` arrays actually seen
 * in this repo's vitest configs (`'test/**\/*.test.ts'`, `'src/**\/*.test.ts'`).
 * Supports `*`, `**\/`, `?` and `{a,b}` alternation. Deliberately does not
 * support extglob (`?(c|m)`) — vitest's own DEFAULT include string uses that,
 * but the default case is never parsed as a glob (see resolveVitestGlobs in
 * check-test-glob-coverage.mjs).
 */
export function globToRegExp(glob) {
  let re = '';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      let j = i + 2;
      if (glob[j] === '/') j++;
      re += '(?:.*/)?';
      i = j;
    } else if (c === '*') {
      re += '[^/]*';
      i++;
    } else if (c === '?') {
      re += '[^/]';
      i++;
    } else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end === -1) {
        re += '\\{';
        i++;
        continue;
      }
      const options = glob.slice(i + 1, end).split(',');
      re += `(?:${options.map(escapeRegExpLiteral).join('|')})`;
      i = end + 1;
    } else {
      re += escapeRegExpLiteral(c);
      i++;
    }
  }
  return new RegExp(`^${re}$`);
}

function escapeRegExpLiteral(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parses a literal `include: [ 'a', "b", ... ]` array out of a vitest config
 * source. Returns null if no `include:` key is found (meaning: use vitest's
 * recursive default). Deliberately does not evaluate the config as code —
 * every real config in this repo assigns a plain string-literal array.
 */
export function parseViteInclude(source) {
  const m = source.match(/\binclude\s*:\s*\[([^\]]*)\]/);
  if (!m) return null;
  const items = [...m[1].matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map((mm) => mm[2]);
  return items;
}
