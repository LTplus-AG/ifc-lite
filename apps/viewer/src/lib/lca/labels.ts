/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { LcaMaterial } from '@ifc-lite/lca';
import { formatLocaleNumber } from '@/i18n/intlFormat';

/** The factor as the locale writes it, so `parseLocaleNumber` reads it back unchanged. */
export function factorText(locale: string, factor: number): string {
  return formatLocaleNumber(locale, factor, { useGrouping: false, maximumFractionDigits: 20 });
}

/** A material's name in the dataset's French label for French, its German one otherwise. */
export function entryName(material: LcaMaterial, locale: string): string {
  return locale.startsWith('fr') ? material.name.fr : material.name.de;
}
