/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { BottomPanelId } from '@/lib/panels/bottom-panels';
import { cleanup, click, render } from '@/test/render.js';
import { BottomStripHeader } from './BottomStripHeader.js';

afterEach(cleanup);

it('offers exactly one Close per open panel, and it closes that panel', () => {
  const closed: BottomPanelId[] = [];
  const ui = render(
    <TooltipProvider>
      <BottomStripHeader
        tabs={['gantt', 'lists']} activePanel="lists" isMaximized={false}
        onSelectTab={() => {}} onCloseTab={(id) => closed.push(id)} onToggleMaximize={() => {}}
      />
    </TooltipProvider>,
  );
  const closers = [...ui.querySelectorAll<HTMLButtonElement>('button[aria-label^="Close "]')];
  assert.deepEqual(closers.map((button) => button.getAttribute('aria-label')), ['Close Schedule (Gantt)', 'Close Lists']);
  closers.forEach((button) => click(button));
  assert.deepEqual(closed, ['gantt', 'lists']);
});
