/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, useState } from 'react';
import { DISCLOSURE_GROUP, DisclosureSummary } from '@/components/ui/disclosure';
import { Input } from '@/components/ui/input';
import { Radio } from '@/components/ui/radio';
import { localised, type Values } from '@/lib/param-panel/definition';
import { labelOf, rowName, sizesText, type PanelText } from '@/lib/param-panel/panel-text';
import { findRows, matchingRow, rowFit, type InputTable, type TableRow } from '@/lib/param-panel/rows';
import type { PanelSession, PanelState } from '@/lib/param-panel/session';
import type { ParametricType } from '@ifc-lite/ifcx';

const LISTED = 50;
/** A shorter list is read faster than searched. */
const SEARCHED = 8;

/** Chooses a catalog row by its article number, its name or its sizes. */
export function RowChooser({ table, session, state, types, text, onChoose }: {
  table: InputTable; session: PanelSession; state: PanelState; types: readonly ParametricType[]; text: PanelText;
  onChoose(values: Values): void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const { t, locale } = text;
  const title = localised(table.label, locale) ?? t('paramPanel.rows.title');
  if (table.missing) {
    return (
      <div className="px-3 py-1.5 text-xs">
        <p className="text-muted-foreground">{title}</p>
        <p className="text-status-warn">{t('paramPanel.rows.missing')}</p>
      </div>
    );
  }
  const miss = state.misses.has(table.name);
  // Text that is no value hides which row it is, and choosing the row again has to be possible.
  const current = table.inputs.some((input) => state.unreadable.has(input.id)) ? undefined : matchingRow(table, state.values);
  const found = findRows(table, query, locale, (row) => sizesText(table, row, text));

  function rowEntry(row: TableRow) {
    const fit = rowFit(table, row, state.values, (input) => session.lock(input) !== undefined, types, session.occurrence.type);
    const reason = fit.fits ? undefined : fit.type
      ? t('paramPanel.rows.belongsTo', { name: fit.type })
      : t('paramPanel.rows.otherValues', { inputs: fit.inputs.map((input) => labelOf(input, text)).join(', ') });
    const detailId = `${id}-${row.id}`;
    return (
      <li key={row.id}>
        <label className="flex items-start gap-2 py-1">
          <Radio
            name={id} checked={row === current} disabled={!fit.fits} aria-describedby={detailId}
            onChange={() => { if (fit.fits) onChoose(fit.values); }}
          />
          <span className="min-w-0 break-words text-foreground">
            {rowName(row)}{row.name && ` ${localised(row.name, locale)}`}
            {row.discontinued && <span className="text-muted-foreground"> ({t('paramPanel.rows.discontinued')})</span>}
            <span id={detailId} className="block text-2xs text-muted-foreground">
              {sizesText(table, row, text)}{reason && <span className="block">{reason}</span>}
            </span>
          </span>
        </label>
      </li>
    );
  }

  return (
    <div className="px-3 py-1.5 text-xs" data-param-table={table.name}>
      <details className={DISCLOSURE_GROUP}>
        <DisclosureSummary>
          <span className="text-muted-foreground">{title}: </span>
          {current && <span className="text-foreground">{rowName(current)}</span>}
        </DisclosureSummary>
        <fieldset aria-describedby={miss ? `${id}-miss` : undefined}>
          <legend className="sr-only">{title}</legend>
          {table.rows.length > SEARCHED && (
            <Input type="search" className="my-1 h-8 text-xs" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t('paramPanel.rows.search')} placeholder={t('paramPanel.rows.search')} />
          )}
          <ul className="max-h-64 overflow-y-auto">{found.slice(0, LISTED).map(rowEntry)}</ul>
          <p aria-live="polite" className="text-2xs text-muted-foreground empty:hidden">
            {found.length === 0 && t('paramPanel.rows.noMatch')}
            {found.length > LISTED && t('paramPanel.rows.more', { count: found.length - LISTED })}
          </p>
        </fieldset>
      </details>
      <p id={`${id}-miss`} aria-live="polite" className="font-medium text-foreground empty:hidden">{miss && t('paramPanel.rows.none')}</p>
    </div>
  );
}
