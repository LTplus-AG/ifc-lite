/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useTranslation } from '@/i18n';

/** EPSG's own names for these ("GHA height", "Vienna height") do not tell a user which one a project has. */
const HEIGHT_NAMES: Readonly<Record<string, 'siteContext.height.trieste' | 'siteContext.height.vienna' | 'siteContext.height.evrfAustria'>> = {
  'EPSG:5778': 'siteContext.height.trieste', 'EPSG:8881': 'siteContext.height.vienna', 'EPSG:9274': 'siteContext.height.evrfAustria',
};

/** The name of a height system where its code says too little, otherwise the code. */
export function useHeightLabel(): (crs: string) => string {
  const { t } = useTranslation();
  return crs => HEIGHT_NAMES[crs] ? t(HEIGHT_NAMES[crs]) : crs;
}
