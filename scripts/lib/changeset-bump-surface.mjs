/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The surface diff behind `scripts/check-changeset-bump.mjs`: given the
 * baseline and current `scripts/api-surface.json` snapshots, which exported
 * names each package lost or demoted. Pure; the gate reads both snapshots.
 *
 * WHAT COUNTS AS "THE SURFACE SHRANK"
 *
 * A snapshot entry is `"Name: kind"` (e.g. `"writeBCF: function"`,
 * `"BCFBitmap: interface"`). Two things gate:
 *
 *   REMOVED     a NAME in the baseline that is absent from the current
 *               snapshot, including every name of a surface key that
 *               disappeared whole. A rename lands here too, as the old name's
 *               removal — which is why this gate does not try to pair a removal
 *               with an addition by string similarity. It does not need to: the
 *               removal alone is the breaking half, and a similarity heuristic
 *               would only add a way to be wrong.
 *   DEMOTED     a name whose kind gained the `(type-only)` marker. That marker
 *               is `check-api-surface.mjs`'s own encoding for a value export
 *               turned `export type` — its docblock calls it "a runtime API
 *               removal that TS erases". The name survives; the runtime binding
 *               does not, so it is a shrink.
 *
 * A kind change that is NOT a type-only demotion (`Foo: class` -> `Foo: type`)
 * is REPORTED but does not gate. Whether it breaks a consumer depends on which
 * capability was lost, and this gate has no measured basis for that lattice —
 * inventing one would mean gating on a rule nobody wrote down. The report keeps
 * it visible for a human; the silence is deliberate, not an oversight.
 */

/** `"writeBCF: function"` -> `{ name, kind }`. A name may not contain ": ". */
function splitEntry(entry) {
  const at = entry.indexOf(': ');
  return at === -1
    ? { name: entry, kind: '' }
    : { name: entry.slice(0, at), kind: entry.slice(at + 2) };
}

/**
 * Surface key -> package name. Keys are either `@scope/pkg` or a published
 * subpath of one (`@ifc-lite/clash/bcf`), and a shrink in a subpath is a shrink
 * in the package that publishes it — the changeset names the package, never the
 * subpath.
 */
function packageOf(surfaceKey) {
  const parts = surfaceKey.split('/');
  return surfaceKey.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * Per package: which exported names went away, and which were demoted to
 * type-only. Both are shrinks. Kind changes that are neither are collected
 * separately and only reported.
 */
export function surfaceShrink(baseline, current) {
  const byPackage = new Map();
  const record = (key, field, value) => {
    const pkg = packageOf(key);
    if (!byPackage.has(pkg)) {
      byPackage.set(pkg, { removed: [], demoted: [], kindChanged: [] });
    }
    byPackage.get(pkg)[field].push(value);
  };

  for (const [key, beforeList] of Object.entries(baseline)) {
    const before = new Map(
      (beforeList ?? []).map((e) => {
        const { name, kind } = splitEntry(e);
        return [name, kind];
      }),
    );
    // A surface key absent from `current` is the whole entry point gone — every
    // name in it is removed. Not a refusal: `check-api-surface.mjs` reports the
    // same shape as "export surface no longer published", and it is a shrink.
    const after = new Map(
      (current[key] ?? []).map((e) => {
        const { name, kind } = splitEntry(e);
        return [name, kind];
      }),
    );
    for (const [name, beforeKind] of before) {
      if (!after.has(name)) {
        record(key, 'removed', { key, entry: `${name}: ${beforeKind}` });
        continue;
      }
      const afterKind = after.get(name);
      if (afterKind === beforeKind) continue;
      const wasTypeOnly = beforeKind.includes('(type-only)');
      const isTypeOnly = afterKind.includes('(type-only)');
      if (!wasTypeOnly && isTypeOnly) {
        record(key, 'demoted', { key, name, beforeKind, afterKind });
      } else {
        record(key, 'kindChanged', { key, name, beforeKind, afterKind });
      }
    }
  }
  return byPackage;
}
