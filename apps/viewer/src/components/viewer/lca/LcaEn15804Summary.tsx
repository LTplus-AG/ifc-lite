/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * EN 15804 module summary for ÖKOBAUDAT and openEPD datasets:
 * A1-A3, C3, C4 (summed in total), Module D strictly separate (never added),
 * and stored biogenic carbon in kg CO2-eq (separate from GWP).
 */

import type { LcaResult, ModuleKey } from '@ifc-lite/lca';
import { useTranslation } from '@/i18n/useTranslation';

const INCLUDED_MODULES: readonly ModuleKey[] = ['A1-A3', 'C3', 'C4'];
const GWP_UNIT = 'kg CO2-eq';

interface Props {
  result: LcaResult;
  format: (value: number) => string;
}

export function LcaEn15804Summary({ result, format }: Props) {
  const { t } = useTranslation();
  const mods = result.moduleTotals ?? {};
  const modD = mods.D;
  const bio = result.biogenicCarbon;
  const gwpText = (value: number) => `${format(value)} ${GWP_UNIT}`;

  return (
    <div className="space-y-1.5 rounded border border-border/70 bg-muted/30 p-2 text-xs" data-testid="lca-en15804-modules">
      <div className="font-medium text-muted-foreground">{t('lcaPanel.modules.title')}</div>
      <dl className="space-y-0.5">
        {INCLUDED_MODULES.map((key) => {
          const entry = mods[key];
          return (
            <div key={key} className="flex items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="shrink-0 whitespace-nowrap tabular-nums" data-testid={`lca-module-${key}`}>
                {entry ? gwpText(entry.total) : t('lcaPanel.notAvailable')}
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="border-t border-border/70 pt-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-muted-foreground">{t('lcaPanel.modules.dSeparate')}</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums" data-testid="lca-module-D">
            {modD ? gwpText(modD.total) : t('lcaPanel.notAvailable')}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-muted-foreground">{t('lcaPanel.biogenicCarbon')}</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums" data-testid="lca-biogenic">
            {bio ? `${format(bio.total)} ${bio.unit}` : t('lcaPanel.notAvailable')}
          </span>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t('lcaPanel.modules.unavailableIndicators')}</p>
    </div>
  );
}
