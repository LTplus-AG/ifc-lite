/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { runPanelAction } from '@/test/panel-header';
import { DUPLICATES_RULE, summarizeClashes } from '@ifc-lite/clash';
import { cancelAssistant, useAssistant } from '@/lib/assistant/conversation';
import { useViewerStore } from '@/store';
import { cleanup, render, waitFor } from '@/test/render';
import { AssistantSourceContext } from '../assistant/assistant-source-context';
import { ClashPanel } from '../ClashPanel';

const originalViewer = useViewerStore.getState();
const originalAssistant = useAssistant.getState();
afterEach(() => {
  cleanup();
  cancelAssistant();
  useAssistant.setState(originalAssistant, true);
  useViewerStore.setState(originalViewer, true);
});

test('#15338 the first Discuss action in Clash opens the duplicate scan evidence', async () => {
  useViewerStore.setState({ clashResult: {
    clashes: [], summary: summarizeClashes([]), rulesRun: [DUPLICATES_RULE],
    settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
  } });
  const ui = render(<AssistantSourceContext panel="clash"><ClashPanel /></AssistantSourceContext>);
  await runPanelAction(ui, 'Discuss with AI');
  await waitFor(() => useAssistant.getState().snapshot !== null, 'the first click opens the assistant');
  assert.equal(useAssistant.getState().snapshot?.source, 'duplicates');
});
