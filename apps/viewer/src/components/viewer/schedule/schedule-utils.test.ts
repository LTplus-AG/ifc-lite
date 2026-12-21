/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ScheduleExtraction, ScheduleTaskInfo } from '@ifc-lite/parser';
import {
  serializeScheduleToStep,
  extractScheduleOnDemand,
  StepTokenizer,
  ColumnarParser,
} from '@ifc-lite/parser';
import * as scheduleUtils from './schedule-utils.js';
import {
  flattenTaskTree,
  buildWorkPlanInfo,
  shouldApplyExtractedSchedule,
} from './schedule-utils.js';

function task(
  globalId: string,
  parentGlobalId: string | undefined,
  childGlobalIds: string[],
  controllingScheduleGlobalIds: string[] = [],
): ScheduleTaskInfo {
  return {
    expressId: Number(globalId.replace(/\D/g, '')) || 0,
    globalId,
    name: `Task ${globalId}`,
    parentGlobalId,
    childGlobalIds,
    controllingScheduleGlobalIds,
  } as unknown as ScheduleTaskInfo;
}

describe('shouldApplyExtractedSchedule', () => {
  const extraction = (overrides: Partial<ScheduleExtraction>): ScheduleExtraction => ({
    hasSchedule: true,
    workSchedules: [],
    tasks: [],
    sequences: [],
    workCalendars: [],
    ...overrides,
  });

  it('preserves pending task data across a calendar-only store refresh', () => {
    assert.equal(shouldApplyExtractedSchedule(extraction({
      workCalendars: [{
        expressId: 64,
        globalId: 'calendar',
        name: 'Calendar',
        workingTimes: [],
        exceptionTimes: [],
      }],
    }), true), false);
  });

  it('loads a calendar-only extraction when there is no pending schedule', () => {
    assert.equal(shouldApplyExtractedSchedule(extraction({}), false), true);
  });

  it('lets extracted task data replace a pending schedule', () => {
    assert.equal(shouldApplyExtractedSchedule(extraction({ tasks: [task('1', undefined, [])] }), true), true);
  });
});

describe('flattenTaskTree', () => {
  it('flattens an ordinary parent/child chain in depth-first order', () => {
    const root = task('R', undefined, ['A']);
    const a = task('A', 'R', ['B']);
    const b = task('B', 'A', []);
    const data: ScheduleExtraction = { tasks: [root, a, b] } as unknown as ScheduleExtraction;

    const rows = flattenTaskTree(data, new Set(['R', 'A', 'B']));

    assert.deepEqual(rows.map(r => r.task.globalId), ['R', 'A', 'B']);
    assert.deepEqual(rows.map(r => r.depth), [0, 1, 2]);
  });

  // #2864's fix bounded a mapped-item cycle with a depth cap + visited set;
  // this is the same defect class in the Gantt task tree: `childGlobalIds` /
  // `parentGlobalId` are built straight off the file's `IfcRelNests` graph
  // (schedule-extractor.ts's Pass 2) with no cycle check, so a task that
  // nests one of its own ancestors used to recurse `visit()` until the stack
  // overflowed. This is the RED case pre-fix: `A` (root) nests `B`, `B`
  // nests `A` right back.
  it('terminates on a cyclic IfcRelNests chain instead of overflowing the stack', () => {
    const a = task('A', undefined, ['B']);
    const b = task('B', 'A', ['A']);
    const data: ScheduleExtraction = { tasks: [a, b] } as unknown as ScheduleExtraction;

    const rows = flattenTaskTree(data, new Set(['A', 'B']));

    // Each task is placed exactly once, at the depth it was first reached.
    assert.deepEqual(rows.map(r => r.task.globalId).sort(), ['A', 'B']);
    assert.equal(rows.find(r => r.task.globalId === 'A')?.depth, 0);
    assert.equal(rows.find(r => r.task.globalId === 'B')?.depth, 1);
  });

  it('emits a diamond-nested task once, under the first parent reached', () => {
    // R nests both A and B; A and B both nest C. Not a cycle, but the same
    // guard that breaks cycles must not drop or duplicate a legitimately
    // shared descendant.
    const root = task('R', undefined, ['A', 'B']);
    const a = task('A', 'R', ['C']);
    const b = task('B', 'R', ['C']);
    const c = task('C', 'A', []);
    const data: ScheduleExtraction = { tasks: [root, a, b, c] } as unknown as ScheduleExtraction;

    const rows = flattenTaskTree(data, new Set(['R', 'A', 'B', 'C']));

    assert.deepEqual(rows.map(r => r.task.globalId), ['R', 'A', 'C', 'B']);
  });

  it('does not hang when the schedule filter walks a cyclic subtree', () => {
    // A nests B, B nests A back; neither carries the filter's schedule id.
    // `descendantsInSchedule` walks this same cyclic graph to decide
    // visibility, so it needs its own termination guard.
    const a = task('A', undefined, ['B'], []);
    const b = task('B', 'A', ['A'], []);
    const data: ScheduleExtraction = { tasks: [a, b] } as unknown as ScheduleExtraction;

    const rows = flattenTaskTree(data, new Set(['A', 'B']), 'some-other-schedule');

    assert.deepEqual(rows, []);
  });

  it('reveals nested subtasks inheriting their parent IfcWorkSchedule while hiding children explicitly assigned to another schedule', () => {
    const root = task('R', undefined, ['A', 'B', 'C'], ['ws-1']);
    const inherited = task('A', 'R', ['A1'], []);
    const grandChild = task('A1', 'A', [], []);
    const sameSchedule = task('B', 'R', [], ['ws-1']);
    const otherSchedule = task('C', 'R', [], ['ws-2']);
    const data: ScheduleExtraction = {
      tasks: [root, inherited, grandChild, sameSchedule, otherSchedule],
    } as unknown as ScheduleExtraction;

    const rows = flattenTaskTree(data, new Set(['R', 'A']), 'ws-1');
    assert.deepEqual(rows.map(r => r.task.globalId), ['R', 'A', 'A1', 'B']);
    assert.deepEqual(rows.map(r => r.depth), [0, 1, 2, 1]);
  });

  it('keeps collapsed controlled and inherited descendants hidden instead of promoting them to orphan roots', () => {
    const root = task('R', undefined, ['A', 'B', 'C'], ['ws-1']);
    const inherited = task('A', 'R', ['A1'], []);
    const controlledLeaf = task('A1', 'A', [], ['ws-1']);
    const sameSchedule = task('B', 'R', [], ['ws-1']);
    const otherSchedule = task('C', 'R', [], ['ws-2']);
    const data: ScheduleExtraction = {
      tasks: [root, inherited, controlledLeaf, sameSchedule, otherSchedule],
    } as unknown as ScheduleExtraction;

    // Collapsed root: only R renders (with hasChildren: true); controlled B/A1 must not reappear at depth 0.
    const collapsedAll = flattenTaskTree(data, new Set(), 'ws-1');
    assert.deepEqual(collapsedAll.map(r => r.task.globalId), ['R']);
    assert.equal(collapsedAll[0].hasChildren, true);
    assert.equal(collapsedAll[0].expanded, false);

    // Expanding R while keeping A collapsed hides A1 instead of promoting A1 to depth 0.
    const collapsedBranch = flattenTaskTree(data, new Set(['R']), 'ws-1');
    assert.deepEqual(collapsedBranch.map(r => r.task.globalId), ['R', 'A', 'B']);
    assert.deepEqual(collapsedBranch.map(r => r.depth), [0, 1, 1]);
    assert.equal(collapsedBranch[1].hasChildren, true);
    assert.equal(collapsedBranch[1].expanded, false);

    // Unfiltered collapsed tree also keeps children hidden.
    const unfilteredCollapsed = flattenTaskTree(data, new Set());
    assert.deepEqual(unfilteredCollapsed.map(r => r.task.globalId), ['R']);
  });

  it('keeps structural ancestors visible for nested matches without promoting collapsed leaves or leaking siblings', () => {
    const root = task('R', undefined, ['M', 'U'], []);
    const mid = task('M', 'R', ['L', 'Other'], ['ws-2']);
    const leaf = task('L', 'M', ['L1'], ['ws-1']);
    const leafInherited = task('L1', 'L', [], []);
    const otherSub = task('Other', 'M', [], []);
    const unassignedSibling = task('U', 'R', [], []);
    const data: ScheduleExtraction = {
      tasks: [root, mid, leaf, leafInherited, otherSub, unassignedSibling],
    } as unknown as ScheduleExtraction;

    assert.deepEqual(flattenTaskTree(data, new Set(), 'ws-1').map(r => r.task.globalId), ['R']);
    assert.deepEqual(flattenTaskTree(data, new Set(['R']), 'ws-1').map(r => r.task.globalId), ['R', 'M']);
    const expanded = flattenTaskTree(data, new Set(['R', 'M', 'L']), 'ws-1');
    assert.deepEqual(expanded.map(r => r.task.globalId), ['R', 'M', 'L', 'L1']);
    assert.deepEqual(expanded.map(r => r.depth), [0, 1, 2, 3]);
  });

  it('retains true orphan behavior (dangling parent, non-reciprocal parent, rootless cycle) while respecting schedule scope', () => {
    const root = task('R', undefined, [], ['ws-1']);
    const danglingChild = task('O2', 'O1', [], []);
    const danglingParent = task('O1', 'missing-parent', ['O2'], ['ws-1']);
    const nonReciprocal = task('NR', 'R', [], ['ws-1']);
    const otherOrphan = task('O3', 'missing-parent', [], ['ws-2']);
    const cycleA = task('CA', 'CB', ['CB'], ['ws-1']);
    const cycleB = task('CB', 'CA', ['CA'], []);
    // Put O2 before O1 to verify dangling orphan subtrees still root at O1.
    const data: ScheduleExtraction = {
      tasks: [root, danglingChild, danglingParent, nonReciprocal, otherOrphan, cycleA, cycleB],
    } as unknown as ScheduleExtraction;

    const collapsed = flattenTaskTree(data, new Set(), 'ws-1');
    assert.deepEqual(collapsed.map(r => r.task.globalId), ['R', 'O1', 'NR', 'CA']);
    assert.deepEqual(collapsed.map(r => r.depth), [0, 0, 0, 0]);

    const expanded = flattenTaskTree(data, new Set(['O1', 'CA', 'CB']), 'ws-1');
    assert.deepEqual(expanded.map(r => r.task.globalId), ['R', 'O1', 'O2', 'NR', 'CA', 'CB']);
    assert.deepEqual(expanded.map(r => r.depth), [0, 0, 1, 0, 0, 1]);
  });

  it('does not pull an unrelated parent into scope when a shared diamond child inherits from another schedule', () => {
    const r1 = task('R1', undefined, ['S'], ['ws-1']);
    const r2 = task('R2', undefined, ['S'], ['ws-2']);
    const shared = task('S', 'R1', [], []);
    const data: ScheduleExtraction = { tasks: [r1, r2, shared] } as unknown as ScheduleExtraction;

    const rows = flattenTaskTree(data, new Set(['R1', 'R2']), 'ws-1');
    assert.deepEqual(rows.map(r => r.task.globalId), ['R1', 'S']);
  });

  it('avoids repeated per-node descendant walks and keeps depth-capped descendants from becoming orphans', () => {
    const depthCount = 400;
    let childReads = 0;
    const tasks: ScheduleTaskInfo[] = [];
    for (let i = 0; i < depthCount; i++) {
      const gid = `T${i}`;
      const children = i + 1 < depthCount ? [`T${i + 1}`] : [];
      const t = task(gid, i === 0 ? undefined : `T${i - 1}`, children, i === depthCount - 1 ? ['ws-1'] : []);
      Object.defineProperty(t, 'childGlobalIds', {
        enumerable: true,
        get() {
          childReads += 1;
          return children;
        },
      });
      tasks.push(t);
    }
    const data: ScheduleExtraction = { tasks } as unknown as ScheduleExtraction;
    const expanded = new Set(tasks.map(t => t.globalId));

    const rows = flattenTaskTree(data, expanded, 'ws-1');
    // Depth cap is 64 (depths 0..64 = 65 rows); deeper descendants must not be promoted to depth 0.
    assert.equal(rows.length, 65);
    assert.equal(rows[0].task.globalId, 'T0');
    assert.equal(rows[64].task.globalId, 'T64');
    assert.equal(rows[64].depth, 64);
    assert.equal(rows[64].hasChildren, false);
    // Linear walk: a quadratic descendant walk would read childGlobalIds ~80,000+ times.
    assert.ok(childReads < depthCount * 10, `expected linear childGlobalIds reads, got ${childReads}`);
  });

  it('keeps unassigned descendants of a filtered rootless cycle visible regardless of input order while honoring collapsed rows', () => {
    const cb = task('CB', 'CA', ['CA', 'CB1'], []);
    const ca = task('CA', 'CB', ['CB'], ['ws-1']);
    const cb1 = { ...task('CB1', 'CB', [], []), productExpressIds: [99] } as ScheduleTaskInfo;

    for (const order of [[cb, ca, cb1], [ca, cb, cb1], [cb1, cb, ca]]) {
      const data = { tasks: order } as unknown as ScheduleExtraction;
      assert.equal(typeof scheduleUtils.buildScheduleTaskScope, 'function');
      const scope = scheduleUtils.buildScheduleTaskScope(data, 'ws-1');
      assert.deepEqual([...scope.memberGlobalIds].sort(), ['CA', 'CB', 'CB1']);

      const expanded = flattenTaskTree(data, new Set(['CB', 'CA', 'CB1']), 'ws-1');
      assert.deepEqual(expanded.map(r => r.task.globalId), ['CA', 'CB', 'CB1']);
      assert.deepEqual(expanded.map(r => r.depth), [0, 1, 2]);

      const collapsed = flattenTaskTree(data, new Set(), 'ws-1');
      assert.deepEqual(collapsed.map(r => r.task.globalId), ['CA']);
      assert.equal(collapsed[0].hasChildren, true);
      assert.equal(collapsed[0].expanded, false);

      const partial = flattenTaskTree(data, new Set(['CA']), 'ws-1');
      assert.deepEqual(partial.map(r => r.task.globalId), ['CA', 'CB']);
      assert.equal(partial[1].hasChildren, true);
      assert.equal(partial[1].expanded, false);
    }
  });

  it('keeps traversal order-independent across filtered diamonds, rooted cycles, and cycle tails', () => {
    const r1 = task('R1', undefined, ['M'], []);
    const r2 = task('R2', undefined, ['M'], ['ws-1']);
    const m = task('M', 'R1', ['M1', 'E'], []);
    const m1 = task('M1', 'M', [], []);
    const e = task('E', 'M', [], ['ws-1']);
    const diamondAll = new Set(['R1', 'R2', 'M']);
    const d1 = flattenTaskTree({ tasks: [r1, r2, m, m1, e] } as unknown as ScheduleExtraction, diamondAll, 'ws-1');
    const d2 = flattenTaskTree({ tasks: [r2, r1, m, m1, e] } as unknown as ScheduleExtraction, diamondAll, 'ws-1');
    assert.deepEqual(d1.map(r => r.task.globalId).sort(), ['E', 'M', 'M1', 'R1', 'R2']);
    assert.deepEqual(d2.map(r => r.task.globalId).sort(), ['E', 'M', 'M1', 'R1', 'R2']);
    assert.deepEqual(
      flattenTaskTree({ tasks: [r1, r2, m, m1, e] } as unknown as ScheduleExtraction, new Set(), 'ws-1').map(r => r.task.globalId),
      ['R1', 'R2'],
    );

    const root = task('R', undefined, ['CB'], []);
    const cb = task('CB', 'R', ['CA', 'CB1'], []);
    const ca = task('CA', 'CB', ['CB'], ['ws-1']);
    const cb1 = task('CB1', 'CB', [], []);
    const rootedCycle = { tasks: [root, cb, ca, cb1] } as unknown as ScheduleExtraction;
    assert.deepEqual(
      flattenTaskTree(rootedCycle, new Set(['R', 'CB', 'CA']), 'ws-1').map(r => r.task.globalId),
      ['R', 'CB', 'CA', 'CB1'],
    );
    assert.deepEqual(flattenTaskTree(rootedCycle, new Set(), 'ws-1').map(r => r.task.globalId), ['R']);

    const tail = task('A', 'X', []);
    const cx = task('X', 'Y', ['Y', 'A']);
    const cy = task('Y', 'X', ['X']);
    const cycleWithTail = { tasks: [tail, cx, cy] } as unknown as ScheduleExtraction;
    assert.deepEqual(flattenTaskTree(cycleWithTail, new Set()).map(r => r.task.globalId), ['X']);
    assert.deepEqual(flattenTaskTree(cycleWithTail, new Set(['X', 'Y'])).map(r => r.task.globalId), ['X', 'Y', 'A']);
  });

  it('resolves duplicate task globalIds to last-write taskByGlobalId everywhere in scope and flatten', () => {
    const staleInWs1 = task('T', undefined, ['C'], ['ws-1']);
    const latestInWs2 = task('T', undefined, [], ['ws-2']);
    const orphanChild = task('C', 'T', [], []);
    const overrideData = { tasks: [staleInWs1, latestInWs2, orphanChild] } as unknown as ScheduleExtraction;

    assert.equal(typeof scheduleUtils.buildScheduleTaskScope, 'function');
    const scope = scheduleUtils.buildScheduleTaskScope(overrideData, 'ws-1');
    assert.equal(scope.taskByGlobalId.get('T'), latestInWs2);
    assert.equal(scope.memberGlobalIds.size, 0);
    assert.equal(scope.explicitOrAncestorGlobalIds.size, 0);
    assert.equal(scope.isTaskVisible(staleInWs1), false);
    assert.deepEqual(scope.getVisibleChildren(staleInWs1), []);
    assert.deepEqual(flattenTaskTree(overrideData, new Set(['T', 'C']), 'ws-1'), []);

    const root = task('R', undefined, ['T'], ['ws-1']);
    const staleRoot = { ...task('T', undefined, [], ['ws-1']), name: 'Old' } as ScheduleTaskInfo;
    const latestChild = { ...task('T', 'R', [], ['ws-1']), name: 'New' } as ScheduleTaskInfo;
    const reparentData = { tasks: [root, staleRoot, latestChild] } as unknown as ScheduleExtraction;

    assert.deepEqual(flattenTaskTree(reparentData, new Set(), 'ws-1').map(r => r.task.globalId), ['R']);
    const expanded = flattenTaskTree(reparentData, new Set(['R']), 'ws-1');
    assert.deepEqual(expanded.map(r => [r.task.globalId, r.depth, r.task.name]), [['R', 0, 'Task R'], ['T', 1, 'New']]);
  });

  it('handles deep rootless cycles iteratively with bounded depth and no orphan promotion', () => {
    const n = 1500;
    const tasks: ScheduleTaskInfo[] = [];
    for (let i = 0; i < n; i++) {
      const next = `C${(i + 1) % n}`;
      const prev = `C${(i + n - 1) % n}`;
      tasks.push(task(`C${i}`, prev, i === 0 ? [next, 'L'] : [next], i === n - 1 ? ['ws-1'] : []));
    }
    tasks.push(task('L', 'C0', [], []));
    const data = { tasks } as unknown as ScheduleExtraction;

    assert.equal(typeof scheduleUtils.buildScheduleTaskScope, 'function');
    const scope = scheduleUtils.buildScheduleTaskScope(data, 'ws-1');
    assert.equal(scope.memberGlobalIds.has('L'), true);
    const rows = flattenTaskTree(data, new Set(tasks.map(t => t.globalId)), 'ws-1');
    // C1499 (depth 0) -> C0 (depth 1) -> C1..C63 (depths 2..64) + leaf L (depth 2) = 66 rows.
    assert.equal(rows.length, 66);
    assert.equal(rows[0].task.globalId, `C${n - 1}`);
    assert.equal(rows[64].depth, 64);
    assert.equal(rows[64].hasChildren, false);
    assert.deepEqual([rows[65].task.globalId, rows[65].depth], ['L', 2]);
  });
});

describe('buildWorkPlanInfo', () => {
  it('builds a standalone IfcWorkPlan with the given name and no task links', () => {
    const plan = buildWorkPlanInfo('seed-1', 'Project plan');

    assert.equal(plan.kind, 'WorkPlan');
    assert.equal(plan.name, 'Project plan');
    assert.deepEqual(plan.taskGlobalIds, []);
    assert.equal(typeof plan.globalId, 'string');
    assert.ok(plan.globalId.length > 0);
  });

  it('is deterministic for the same seed and distinct for different seeds', () => {
    const a1 = buildWorkPlanInfo('schedule-gid-A', 'Plan A');
    const a2 = buildWorkPlanInfo('schedule-gid-A', 'Plan A (renamed)');
    const b = buildWorkPlanInfo('schedule-gid-B', 'Plan A');

    // Same seed -> same globalId, independent of the name.
    assert.equal(a1.globalId, a2.globalId);
    // Different seed -> different globalId.
    assert.notEqual(a1.globalId, b.globalId);
  });

  it('groups the given schedule globalIds into childScheduleGlobalIds, deduped', () => {
    const plan = buildWorkPlanInfo('seed-2', 'Project plan', ['ws-a', 'ws-b', 'ws-a']);

    assert.deepEqual(plan.childScheduleGlobalIds, ['ws-a', 'ws-b']);
  });

  it('defaults childScheduleGlobalIds to an empty array, not undefined, when no schedules are given', () => {
    // A plan generated with no schedules must still carry a defined-but-empty
    // array: this function always knows the full answer (it's the sole
    // producer of the plan), so there is no "not checked yet" state to
    // preserve here the way the extractor's unresolved-reference case has.
    const plan = buildWorkPlanInfo('seed-3', 'Empty plan');

    assert.deepEqual(plan.childScheduleGlobalIds, []);
  });
});

/** Run the real worker-free parser on a STEP buffer (no wasm involved). */
async function parseStep(stepText: string) {
  const buffer = new TextEncoder().encode(stepText).buffer.slice(0) as ArrayBuffer;
  const source = new Uint8Array(buffer);
  const tokenizer = new StepTokenizer(source);
  const entityRefs: Array<{
    expressId: number;
    type: string;
    byteOffset: number;
    byteLength: number;
    lineNumber: number;
  }> = [];
  for (const ref of tokenizer.scanEntitiesFast()) {
    entityRefs.push({
      expressId: ref.expressId,
      type: ref.type,
      byteOffset: ref.offset,
      byteLength: ref.length,
      lineNumber: ref.line,
    });
  }
  const parser = new ColumnarParser();
  return parser.parseLite(buffer, entityRefs, {});
}

function buildBaseStep(): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test workplan roundtrip'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('proj-gid',#10,'RoundTripProject',$,$,$,$,$,$);",
    "#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

function splice(stepText: string, lines: string[]): string {
  const endSec = stepText.lastIndexOf('ENDSEC;');
  return stepText.slice(0, endSec) + lines.join('\n') + '\n' + stepText.slice(endSec);
}

describe('buildWorkPlanInfo — regenerate round-trip through the real parser', () => {
  it('a plan built WITH a schedule groups it, and the grouping survives parse -> serialize -> reparse', async () => {
    const schedule = {
      expressId: 0,
      globalId: 'ws-generated',
      kind: 'WorkSchedule',
      name: 'Generated Schedule',
      taskGlobalIds: [],
    } as unknown as ScheduleExtraction['workSchedules'][number];
    const plan = buildWorkPlanInfo('ws-generated', 'Project plan', ['ws-generated']);
    const extraction: ScheduleExtraction = {
      hasSchedule: true,
      workSchedules: [schedule, plan],
      tasks: [],
      sequences: [],
    } as unknown as ScheduleExtraction;

    const result = serializeScheduleToStep(extraction, { nextId: 100, ownerHistoryId: 10 });
    // Regenerate path: this must be the STEP text a fresh export produces,
    // not source bytes copied through unchanged.
    assert.ok(result.lines.some(l => l.includes('IFCRELNESTS')));
    assert.equal(result.stats.relNests, 1);

    const final = splice(buildBaseStep(), result.lines);
    const store = await parseStep(final);
    const parsed = extractScheduleOnDemand(store);

    const reparsedPlan = parsed.workSchedules.find(w => w.kind === 'WorkPlan');
    const reparsedSchedule = parsed.workSchedules.find(w => w.kind === 'WorkSchedule');
    assert.ok(reparsedPlan, 'reparsed WorkPlan should exist');
    assert.ok(reparsedSchedule, 'reparsed WorkSchedule should exist');
    // Direction: plan -> schedule, not the reverse.
    assert.deepEqual(reparsedPlan!.childScheduleGlobalIds, ['ws-generated']);
    assert.equal(reparsedSchedule!.parentPlanGlobalId, plan.globalId);
    // Cardinality: exactly one relation, one child.
    assert.equal(reparsedPlan!.childScheduleGlobalIds!.length, 1);
  });

  it('a plan built WITHOUT any schedules produces no spurious IFCRELNESTS relation', async () => {
    const plan = buildWorkPlanInfo('empty-plan-seed', 'Empty plan');
    const extraction: ScheduleExtraction = {
      hasSchedule: true,
      workSchedules: [plan],
      tasks: [],
      sequences: [],
    } as unknown as ScheduleExtraction;

    const result = serializeScheduleToStep(extraction, { nextId: 100, ownerHistoryId: 10 });
    assert.ok(!result.lines.some(l => l.includes('IFCRELNESTS')));
    assert.equal(result.stats.relNests, 0);

    const final = splice(buildBaseStep(), result.lines);
    const store = await parseStep(final);
    const parsed = extractScheduleOnDemand(store);

    const reparsedPlan = parsed.workSchedules.find(w => w.kind === 'WorkPlan');
    assert.ok(reparsedPlan, 'reparsed WorkPlan should exist');
    assert.deepEqual(reparsedPlan!.childScheduleGlobalIds, []);
  });
});
