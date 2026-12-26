/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a LandXML load left out, as data (#14777). Part of it is found in a worker,
 * so this file has no imports: a catalogue would travel into that bundle.
 * `landXmlWarningText` says it in the language of the user.
 */

export type LandXmlPipeProblem = 'dimensions' | 'noDiameter' | 'noEllipse' | 'noRectangle' | 'egg' | 'inverts' | 'route' | 'length';

export type LandXmlWarning =
  /** The words of the parser, which has no catalogue. */
  | string
  | { readonly kind: 'degenerateFaces' | 'wideFaces'; readonly count: number; readonly surface: string }
  | { readonly kind: 'noFaces'; readonly surface: string }
  | { readonly kind: 'outsideFrame'; readonly count: number; readonly km: number }
  | { readonly kind: 'pipeLimit'; readonly limit: number }
  /** `source` quotes the parser. */
  | { readonly kind: 'pipe'; readonly name: string; readonly id: string; readonly problem: LandXmlPipeProblem | { readonly source: string } }
  | { readonly kind: 'pipeRefused'; readonly code: string; readonly path: string; readonly id: string; readonly reason: string };

/** What the triangles of one surface lost. */
export function surfaceWarnings(surface: string, degenerate: number, wide: number, empty: boolean): LandXmlWarning[] {
  const warnings: LandXmlWarning[] = [];
  if (degenerate > 0) warnings.push({ kind: 'degenerateFaces', count: degenerate, surface });
  if (wide > 0) warnings.push({ kind: 'wideFaces', count: wide, surface });
  if (empty) warnings.push({ kind: 'noFaces', surface });
  return warnings;
}
