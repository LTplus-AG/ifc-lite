/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Rows under an expanded requirement or set check: complete, reachable, and not all mounted at once.
 * Regression tests for #15259 (PR #15286): long lists mount only the visible rows, and the keyboard
 * focus must survive that.
 */

import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
installLayout();

import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { afterEach, describe, it } from 'node:test';
import type { SetResult } from '@ifc-lite/ids';
import type { RequirementGroup } from '@/hooks/ids/idsRequirementGrouping';
import { cleanup, click, render } from '@/test/render.js';
import { AnalysisResultList } from './analysis/AnalysisResultList.js';
import { RequirementGroupRow, SetResultRow } from './IDSResultRows.js';

afterEach(cleanup);

function failures(count: number): RequirementGroup {
  return {
    key: 'r1', requirement: { id: 'r1' } as RequirementGroup['requirement'], facetType: 'property',
    checkedDescription: 'FireRating is given', passedCount: 0, failedCount: count, notApplicableCount: 0, passRate: 0,
    failingEntities: Array.from({ length: count }, (_, i) => ({
      modelId: 'm', expressId: i + 1, entityType: 'IFCWALL', entityName: `Wall ${i + 1}`, globalId: `guid${i + 1}`,
      ...(i % 2 === 0 ? { failureReason: 'The property is missing' } : {}),
    })),
  };
}

function members(count: number): SetResult {
  return {
    kind: 'duplicate', label: 'Unique marks', passed: false, actual: '2', expected: '1',
    members: Array.from({ length: count }, (_, i) => ({ modelId: 'm', expressId: i + 1 })),
  } as SetResult;
}

function openFailures(count: number, onEntityClick: (modelId: string, expressId: number) => void = () => {}) {
  const ui = render(<RequirementGroupRow group={failures(count)} onEntityClick={onEntityClick} />);
  const toggle = ui.querySelector('button')!;
  click(toggle);
  return { ui, toggle, rows: () => [...ui.querySelectorAll('button')].slice(1) };
}

describe('failing elements of a requirement', () => {
  it('mounts about as many rows for 5,000 failures as fit the list, not all of them', () => {
    const { rows } = openFailures(5_000);
    assert.ok(rows().length > 0 && rows().length < 50, `${rows().length} rows mounted`);
  });

  for (const count of [1, 10, 50]) {
    it(`shows all of ${count} at full height, in no box of their own`, () => {
      const { ui, rows } = openFailures(count);
      assert.equal(rows().length, count);
      assert.equal(ui.querySelector('[class*="max-h"], [class*="overflow-auto"]'), null);
      assert.equal(rows()[0]!.parentElement!.className, 'pl-6 pr-2 pb-2 space-y-1');
      assert.equal(rows().at(-1)!.textContent, `IFCWALL · Wall ${count} · guid${count}${count % 2 === 1 ? 'The property is missing' : ''}`);
    });
  }

  it('gives a long list the same rows as a short one: a focusable button, its text and its click', () => {
    const picked: string[] = [];
    const short = openFailures(50).rows()[0]!;
    const long = openFailures(51, (modelId, expressId) => picked.push(`${modelId}:${expressId}`)).rows();
    assert.equal(long[0]!.outerHTML, short.outerHTML);
    assert.ok(long.every((row) => row.tagName === 'BUTTON' && row.tabIndex === 0 && !row.disabled));
    click(long[1]!);
    assert.deepEqual(picked, ['m:2']);
  });

  it('closes a long list again', () => {
    const { toggle, rows } = openFailures(500);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    click(toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(rows().length, 0);
  });
});

/** What Tab and Shift+Tab reach: the buttons before and after the focused one in document order. */
function neighbours(ui: HTMLElement): Array<string | undefined> {
  const buttons = [...ui.querySelectorAll('button')];
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  return [buttons[at - 1], buttons[at], buttons[at + 1]].map((b) => /Wall \d+/.exec(b?.textContent ?? '')?.[0]);
}

function scrollBox(ui: HTMLElement, top: number) {
  const box = ui.querySelector<HTMLElement>('.overflow-auto')!;
  act(() => { box.scrollTop = top; box.dispatchEvent(new window.Event('scroll')); });
}

describe('keyboard focus in the failing elements', () => {
  it('stays on its row while the list scrolls away and back, with the rows next to it', () => {
    const { ui, rows } = openFailures(5_000);
    const row = rows()[2]!;
    act(() => row.focus());
    scrollBox(ui, 100_000);
    assert.ok(!rows().some((r) => /Wall 8 /.test(r.textContent!)), 'the list has scrolled');
    assert.ok(rows().length < 50);
    assert.equal(document.activeElement, row);
    assert.deepEqual(neighbours(ui), ['Wall 2', 'Wall 3', 'Wall 4']);
    scrollBox(ui, 0);
    assert.equal(document.activeElement, row);
    assert.deepEqual(neighbours(ui), ['Wall 2', 'Wall 3', 'Wall 4']);
  });

  /** A group whose failures change while it is open, as after a new run. */
  function openChanging(initial: RequirementGroup) {
    let set!: (group: RequirementGroup) => void;
    const Host = () => {
      const [group, setGroup] = useState(initial);
      set = setGroup;
      return <RequirementGroupRow group={group} onEntityClick={() => {}} />;
    };
    const ui = render(<Host />);
    const toggle = ui.querySelector('button')!;
    click(toggle);
    const focusRow = (name: string) => act(() => [...ui.querySelectorAll('button')].find((b) => b.textContent!.includes(`${name} `))!.focus());
    return { ui, toggle, focusRow, change: (group: RequirementGroup) => act(() => set(group)) };
  }

  it('follows its element when earlier rows are removed while it is out of view', () => {
    const { ui, focusRow, change } = openChanging(failures(5_000));
    focusRow('Wall 5');
    scrollBox(ui, 100_000);
    const all = failures(5_000);
    change({ ...all, failingEntities: all.failingEntities.filter((_, i) => i !== 1 && i !== 5) });
    assert.deepEqual(neighbours(ui), ['Wall 4', 'Wall 5', 'Wall 7']);
  });

  const tabTo = (ui: HTMLElement, step: 1 | -1) => {
    const buttons = [...ui.querySelectorAll('button')];
    act(() => buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + step]!.focus());
  };

  it('goes row by row with Tab and Shift+Tab while the list is scrolled away', () => {
    const { ui, focusRow } = openChanging(failures(5_000));
    focusRow('Wall 5');
    scrollBox(ui, 100_000);
    for (const wall of [6, 7, 8]) {
      tabTo(ui, 1);
      assert.deepEqual(neighbours(ui), [`Wall ${wall - 1}`, `Wall ${wall}`, `Wall ${wall + 1}`]);
    }
    for (const wall of [7, 6, 5, 4, 3, 2]) {
      tabTo(ui, -1);
      assert.deepEqual(neighbours(ui), [`Wall ${wall - 1}`, `Wall ${wall}`, `Wall ${wall + 1}`]);
    }
  });

  const firstRow = (ui: HTMLElement) => Number(/Wall (\d+)/.exec(ui.querySelectorAll('button')[1]!.textContent!)![1]);

  it('lets its row go when it leaves the list, so Tab enters at the visible rows', () => {
    const { ui, toggle, focusRow } = openChanging(failures(5_000));
    focusRow('Wall 3');
    act(() => toggle.focus());
    scrollBox(ui, 100_000);
    assert.ok(firstRow(ui) > 1_000, `the first mounted row is Wall ${firstRow(ui)}`);
    assert.equal(document.activeElement, toggle);
  });

  it('lets its row go when the row is removed, also when the element fails again later', async () => {
    const { ui, focusRow, change } = openChanging(failures(5_000));
    focusRow('Wall 3');
    const all = failures(5_000);
    // The browser reports the removal before the next event, so let it do so here too.
    await act(async () => { change({ ...all, failingEntities: all.failingEntities.filter((_, i) => i !== 2) }); });
    change(failures(5_000));
    scrollBox(ui, 100_000);
    assert.ok(firstRow(ui) > 1_000, `the first mounted row is Wall ${firstRow(ui)}`);
  });

  it('does not take a removed row back when the list itself has the focus', async () => {
    const list = (walls: number[]) => (
      <AnalysisResultList tabIndex={0} items={walls} getKey={String} estimateSize={() => 30} renderRow={(n) => <button>Wall {n} </button>} />
    );
    const walls = Array.from({ length: 5_000 }, (_, i) => i + 1);
    let set!: (next: number[]) => void;
    const Host = () => { const [items, setItems] = useState(walls); set = setItems; return list(items); };
    const ui = render(<Host />);
    act(() => ui.querySelectorAll('button')[2]!.focus());
    await act(async () => { set(walls.filter((n) => n !== 3)); });
    act(() => ui.querySelector<HTMLElement>('[tabindex="0"]')!.focus());
    await act(async () => { set([...walls]); });
    scrollBox(ui, 100_000);
    assert.ok(firstRow(ui) > 1_000, `the first mounted row is Wall ${firstRow(ui)}`);
  });

  it('lets a row go whose own focused control disappears, also far outside the visible part', async () => {
    const Row = ({ n }: { n: number }) => {
      const [hidden, setHidden] = useState(false);
      return <div>{!hidden && <button onClick={() => setHidden(true)}>Hide</button>}<button>Wall {n} </button></div>;
    };
    const walls = Array.from({ length: 5_000 }, (_, i) => i + 1);
    const ui = render(<AnalysisResultList items={walls} getKey={String} estimateSize={() => 30} renderRow={(n) => <Row n={n} />} />);
    const hide = ui.querySelectorAll('button')[4]!;
    act(() => hide.focus());
    scrollBox(ui, 100_000);
    assert.ok(hide.isConnected, 'the focused control stays mounted');
    await act(async () => { hide.click(); });
    assert.ok(firstRow(ui) > 1_000, `the first mounted row is Wall ${firstRow(ui)}`);
  });

  it('is kept when the whole window loses the focus and gets it back', () => {
    const { ui, focusRow } = openChanging(failures(5_000));
    focusRow('Wall 3');
    const row = document.activeElement!;
    // A window losing the focus blurs the element but leaves it the active one.
    act(() => {
      row.dispatchEvent(new window.FocusEvent('blur'));
      row.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
    });
    scrollBox(ui, 100_000);
    assert.equal(document.activeElement, row);
    assert.deepEqual(neighbours(ui), ['Wall 2', 'Wall 3', 'Wall 4']);
  });

  for (const [from, to] of [[50, 51], [51, 50]] as const) {
    it(`stays on the same button when an open list goes from ${from} to ${to} rows`, () => {
      const { ui, toggle, focusRow, change } = openChanging(failures(from));
      focusRow(from === 50 ? 'Wall 40' : 'Wall 4');
      const row = document.activeElement;
      change(failures(to));
      assert.equal(document.activeElement, row);
      // The layout for the new length comes when the group is opened again.
      assert.equal(ui.querySelector('.overflow-auto') !== null, from > 50);
      click(toggle); click(toggle);
      assert.equal(ui.querySelector('.overflow-auto') !== null, to > 50);
    });
  }

  it('is not taken from a control outside the list when the failures change', () => {
    const { toggle, focusRow, change } = openChanging(failures(51));
    focusRow('Wall 4');
    act(() => toggle.focus());
    for (const count of [3, 60, 51]) {
      change(failures(count));
      assert.equal(document.activeElement, toggle);
    }
  });
});

it('tells the position of a mounted row in a long list, and leaves a short one as it was', () => {
  const { ui } = openFailures(5_000);
  const items = [...ui.querySelectorAll('[role="list"] > [role="listitem"]')];
  assert.deepEqual([items[0]!.getAttribute('aria-posinset'), items[2]!.getAttribute('aria-posinset')], ['1', '3']);
  assert.ok(items.every((item) => item.getAttribute('aria-setsize') === '5000'));
  cleanup();
  assert.equal(openFailures(50).ui.querySelector('[role="list"], [role="listitem"], [aria-setsize]'), null);
});

describe('members of a set check', () => {
  const openMembers = (count: number) => {
    const ui = render(<SetResultRow result={members(count)} onIsolate={() => {}} />);
    click(ui.querySelector('button[aria-expanded]')!);
    return { ui, rows: () => [...ui.querySelectorAll('div.truncate')] };
  };

  it('mounts only visible rows of a long list, in a named box the keyboard can scroll', () => {
    const { ui, rows } = openMembers(5_000);
    assert.ok(rows().length > 0 && rows().length < 50, `${rows().length} rows mounted`);
    assert.equal(rows()[0]!.textContent, 'm:1');
    const box = ui.querySelector<HTMLElement>('[role="group"]')!;
    assert.equal(box.tabIndex, 0);
    assert.equal(box.getAttribute('aria-label'), 'Unique marks');
  });

  it('is no tab stop once an open long list has become empty', () => {
    let set!: (result: SetResult) => void;
    const Host = () => {
      const [result, setResult] = useState(members(51));
      set = setResult;
      return <SetResultRow result={result} onIsolate={() => {}} />;
    };
    const ui = render(<Host />);
    click(ui.querySelector('button[aria-expanded]')!);
    act(() => set(members(0)));
    assert.equal(ui.querySelector('[role="group"], [tabindex]'), null);
  });

  it('shows all of a short list, with no extra tab stop', () => {
    const { ui, rows } = openMembers(50);
    assert.equal(rows().length, 50);
    assert.equal(ui.querySelector('[role="group"], [tabindex], [class*="max-h"]'), null);
  });
});
