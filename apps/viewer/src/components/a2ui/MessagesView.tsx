/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Renders A2UI messages produced outside the chat (script output, agent-bridge
 * pushes). Untrusted until `validateIfcMessages` accepts them; a rejected
 * payload shows why instead of rendering part of it.
 */

import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { validateIfcMessages, type AgentToRendererMessage } from '@ifc-lite/a2ui/agent';
import { useTranslation } from '@/i18n';
import type { FollowUpHandler } from '@/lib/a2ui/actions';
import { A2uiMessageSession } from '@/lib/a2ui/session';
import { Note } from './notes';
import { SegmentsView, useViewerHost } from './SegmentsView';

export interface A2uiMessagesViewProps {
  messages: AgentToRendererMessage[];
  onFollowUp?: FollowUpHandler;
}

/** Auto-applied keys per payload, so a remounted script or dock surface does not recolour the model again. */
const autoAppliedByPayload = new WeakMap<readonly unknown[], Set<string>>();
function autoAppliedFor(messages: readonly unknown[]): Set<string> {
  let keys = autoAppliedByPayload.get(messages);
  if (!keys) autoAppliedByPayload.set(messages, keys = new Set());
  return keys;
}

const noText = (_text: string, _codeStart: number, key: string) => ({ node: <span key={key} />, codeCount: 0 });

export default function A2uiMessagesView({ messages, onFollowUp }: A2uiMessagesViewProps) {
  const { t } = useTranslation();
  const host = useViewerHost();
  const problems = useMemo(() => validateIfcMessages(messages), [messages]);
  // A live replay can apply actions, so build and dispose the processor at subscription time.
  const liveSession = useRef<{ host: typeof host; messages: typeof messages; session: A2uiMessageSession } | null>(null);
  const subscribe = useCallback((_notify: () => void) => {
    if (!host || problems.length > 0) return () => {};
    const replayed = A2uiMessageSession.replay(host, { v: 1, segments: [{ messages }] }, '', true, autoAppliedFor(messages));
    liveSession.current = { host, messages, session: replayed };
    // React reads the snapshot after subscribing, so the replay is in the first paint.
    return () => { liveSession.current = null; replayed.dispose(); };
  }, [host, problems, messages]);
  const session = useSyncExternalStore(subscribe, () => {
    const current = liveSession.current;
    return current && current.host === host && current.messages === messages ? current.session : null;
  }, () => null);
  if (problems.length > 0) {
    return <Note tone="warn"><div className="font-medium">{t('a2ui.error.title')}</div>{problems.join(' ')}</Note>;
  }
  if (!host || !session) return null;
  return <SegmentsView session={session} host={host} onFollowUp={onFollowUp} renderText={noText} />;
}
