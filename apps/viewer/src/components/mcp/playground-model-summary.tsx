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

const PAPER = 'var(--stage-paper)';
const PAPER_DIM = 'var(--stage-paper-muted)';
const ACCENT = 'var(--stage-accent)';
const mono = { fontFamily: '"JetBrains Mono", ui-monospace, monospace' };

/** The sidebar's live view of the same model that chat tools mutate. */
export function ModelSummary({ model, revision }: { model: LoadedPlaygroundModel; revision: number }): ReactNode {
  const { t } = useTranslation();
  const summary = useMemo(() => {
    const counts = [...effectiveTypeCounts(playgroundModelHandle(model))];
    const entityCount = counts.reduce((total, [, count]) => total + count, 0);
    counts.sort((a, b) => b[1] - a[1]);
    return { entityCount, top: counts.slice(0, 8).map(([type, count]) => ({ type, count })) };
  }, [model, revision]);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-stage-fg/10 bg-stage-fg/2 p-3">
      <div className="flex items-center gap-2">
        <FileText size={12} style={{ color: ACCENT }} />
        <span className="text-xs" style={{ color: PAPER }}>
          {model.name}
        </span>
      </div>
      <dl className="grid grid-cols-3 gap-2 text-2xs" style={{ ...mono, color: PAPER_DIM }}>
        <div>
          <dt className="text-2xs uppercase tracking-stage-caps-tight">{t('mcp.mcpPlayground.schema')}</dt>
          <dd style={{ color: PAPER }}>{model.store.schemaVersion}</dd>
        </div>
        <div>
          <dt className="text-2xs uppercase tracking-stage-caps-tight">{t('mcp.mcpPlayground.entities')}</dt>
          <dd style={{ color: PAPER }}>{summary.entityCount.toLocaleString()}</dd>
        </div>
        <div>
          <dt className="text-2xs uppercase tracking-stage-caps-tight">{t('mcp.mcpPlayground.file')}</dt>
          <dd style={{ color: PAPER }}>{formatBytes(model.fileSize)}</dd>
        </div>
      </dl>

      <div className="mt-1 border-t border-stage-fg/10 pt-2">
        <div className="mb-1 text-2xs uppercase tracking-stage-caps" style={{ ...mono, color: PAPER_DIM }}>
          {t('mcp.mcpPlayground.topEntityTypes')}
        </div>
        <ul className="flex flex-col gap-0.5">
          {summary.top.map((row) => (
            <li key={row.type} className="flex items-baseline justify-between gap-2 text-xs">
              <span className="truncate" style={{ ...mono, color: PAPER_DIM }}>
                {row.type}
              </span>
              <span style={{ ...mono, color: PAPER }}>{row.count}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
