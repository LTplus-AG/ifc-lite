/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, press, render, waitFor } from '@/test/render.js';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from './dropdown-menu.js';

afterEach(cleanup);

const row = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === name);
const pause = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });

async function openSubmenu() {
  render(
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Other row</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
          <DropdownMenuSubContent><DropdownMenuItem>Target</DropdownMenuItem></DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  await waitFor(() => row('More') !== undefined, 'the menu opens');
  await act(async () => { row('More')!.click(); });
  await waitFor(() => row('Target') !== undefined, 'the submenu opens');
  await act(async () => { row('Target')!.focus(); });
}

/** What Radix does once the pointer has crossed another row for too long: the focus goes there. */
const crossOtherRow = () => act(async () => { row('Other row')!.focus(); });

it('a submenu stays when the pointer arrives in it after crossing another row', async () => {
  await openSubmenu();
  await crossOtherRow();
  await pause(100);
  assert.ok(row('Target'), 'still open on the way');
  await act(async () => { row('Target')!.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true })); });
  await pause(600);
  assert.ok(row('Target'), 'open after the pointer has arrived');
});

it('a submenu closes when the pointer stays on another row', async () => {
  await openSubmenu();
  await crossOtherRow();
  await waitFor(() => row('Target') === undefined, 'the submenu closes');
});

it('a submenu left and entered again with the arrow keys stays open', async () => {
  await openSubmenu();
  await act(async () => { press(row('Target')!, 'ArrowLeft'); });
  assert.equal(document.activeElement, row('More'));
  await act(async () => { press(row('More')!, 'ArrowRight'); });
  await pause(600);
  assert.ok(row('Target')?.contains(document.activeElement), 'the keyboard is still in the submenu');
});
