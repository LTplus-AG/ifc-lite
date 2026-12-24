/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Attribute names and flags by entity, read back from a generated `schema.rs`. */
export function readLayouts(rust: string): Map<string, { names: string[]; flags: number[] }> {
  const between = (start: string, end: string): string => {
    const from = rust.indexOf(start);
    if (from < 0) throw new Error(`no ${start} in the generated schema`);
    return rust.slice(from + start.length, rust.indexOf(end, from));
  };
  const items = (list: string) => list.split(',').map((s) => s.trim()).filter(Boolean);
  const variants = [...between('enum IfcType {', '\n}').matchAll(/^ {4}(\w+),$/gm)].map((m) => m[1]);
  // rustfmt wraps the rows of the public schema, so pair the lists, not lines.
  const lists = [...between('static LAYOUTS:', '\n        ];').split('= [\n')[1].matchAll(/&\[([^\]]*)\]/g)].map((m) => items(m[1]));
  const layouts = Array.from({ length: lists.length / 2 }, (_, i) => ({
    names: lists[2 * i].map((s) => s.slice(1, -1)),
    flags: lists[2 * i + 1].map(Number),
  }));
  const rows = items(between('static LAYOUT_OF:', '];').split('= [')[1]).map(Number);
  if (rows.length !== variants.length) throw new Error(`${rows.length} rows for ${variants.length} variants`);
  return new Map(variants.map((name, tag) => [name, layouts[rows[tag]]]));
}
