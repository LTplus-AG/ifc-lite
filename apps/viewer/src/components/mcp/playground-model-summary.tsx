/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, type ReactNode } from 'react';
import { FileText } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatBytes } from './playground-files';
import { effectiveTypeCounts } from '@/lib/agent-tools/effective';
import { playgroundModelHandle } from './playground-tool-host';
import type { LoadedPlaygroundModel } from './playground-dispatcher';

const mono = { fontFamily: '"JetBrains Mono", ui-monospace, monospace' };

/** The sidebar's live view of the same model that chat tools mutate. */
export function ModelSummary({ model, revision }: { model: LoadedPlaygroundModel; revision: number }): ReactNode {
  const { t } = useTranslation();
  const summary = useMemo(() => {
    const counts = [...effectiveTypeCounts(playgroundModelHandle(model))];
    const entityCount = counts.reduce((total, [, count]) => total + count, 0);
    counts.sort((a, b) => b[1] - a[1]);
    return { entityCount, top: counts.slice(0, 8).map(([type, count]) => ({ type, count })) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chat tools edit `model` in place; `revision` is what changes, so the counts are read again
  }, [model, revision]);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-stage-light/10 bg-stage-light/2 p-3">
      <div className="flex items-center gap-2">
        <FileText size={12} className="text-stage-accent" />
        <span className="text-xs text-stage-paper">
          {model.name}
        </span>
      </div>
      <dl className="grid grid-cols-3 gap-2 text-2xs text-stage-paper-muted" style={mono}>
        <div>
          <dt className="text-2xs uppercase tracking-stage-caps-20">{t('mcp.mcpPlayground.schema')}</dt>
          <dd className="text-stage-paper">{model.store.schemaVersion}</dd>
        </div>
        <div>
          <dt className="text-2xs uppercase tracking-stage-caps-20">{t('mcp.mcpPlayground.entities')}</dt>
          <dd className="text-stage-paper">{summary.entityCount.toLocaleString()}</dd>
        </div>
        <div>
          <dt className="text-2xs uppercase tracking-stage-caps-20">{t('mcp.mcpPlayground.file')}</dt>
          <dd className="text-stage-paper">{formatBytes(model.fileSize)}</dd>
        </div>
      </dl>

      <div className="mt-1 border-t border-stage-light/10 pt-2">
        <div className="mb-1 text-2xs uppercase tracking-stage-caps-22 text-stage-paper-muted" style={mono}>
          {t('mcp.mcpPlayground.topEntityTypes')}
        </div>
        <ul className="flex flex-col gap-0.5">
          {summary.top.map((row) => (
            <li key={row.type} className="flex items-baseline justify-between gap-2 text-xs">
              <span className="truncate text-stage-paper-muted" style={mono}>
                {row.type}
              </span>
              <span className="text-stage-paper" style={mono}>{row.count}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
