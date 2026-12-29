/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Selector-reading feedback, shared by every surface that reads raw
 * IfcOpenShell selector text: the Filter tab's Selector field
 * (`SearchModal.filter.selector.tsx`) and a chart's source filter
 * (`ChartEditor.tsx`, #4946). Extracted rather than copied so the wording
 * and the error/warning styling cannot drift between the two — a defect the
 * search-tab-only fix for #4091 would otherwise reintroduce one field over.
 */
import type { SelectorParseError } from '@ifc-lite/query';
import { useTranslation } from '@/i18n';
import { featureRefusal } from '@/lib/feature-refusals';
import { shownRefusal, type Refusal } from '@/lib/refusal';

export interface SelectorFeedback {
  tone: 'error' | 'warning';
  lines: readonly (string | Refusal)[];
}

/** "…at character 7: …" plus the offending tail, so the caret is findable. */
export function describeSelectorParseError(query: string, error: SelectorParseError): Refusal {
  const tail = query.slice(error.offset, error.offset + 24);
  const position = String(error.offset + 1);
  return tail.length > 0 ? featureRefusal('chart.parseAt', { position, text: JSON.stringify(tail), reason: error.message })
    : featureRefusal('chart.parseEnd', { position, reason: error.message });
}

export function SelectorFeedbackList({ feedback }: { feedback: SelectorFeedback }) {
  const { t } = useTranslation();
  const lines = feedback.lines.map((line) => typeof line === 'string' ? line : shownRefusal(line, t));
  return (
    <ul
      role="alert"
      className={`flex flex-col gap-0.5 text-2xs ${
        feedback.tone === 'error' ? 'text-destructive' : 'text-warn'
      }`}
    >
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}
