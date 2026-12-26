/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression & equivalence tests for O(N) call-local Set deduplication in
 * `extractScheduleOnDemand` (tasks, nested tasks, work plans/schedules,
 * output products, and work calendars).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { IfcParser, extractScheduleOnDemand, type CostMutationOverlay, type IfcDataStore } from '../src/index.js';

const HEADER = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('sched.ifc','2026-01-01T00:00:00',('test'),('test'),'test','test','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
];
const FOOTER = ['ENDSEC;', 'END-ISO-10303-21;', ''];

async function parseStep(body: string[]): Promise<IfcDataStore> {
  const hasProject = body.some(line => line.includes('IFCPROJECT('));
  const lines = hasProject ? body : ["#900001=IFCPROJECT('proj-default',$,'P',$,$,$,$,$,$);", ...body];
  const text = [...HEADER, ...lines, ...FOOTER].join('\n');
  const bytes = new TextEncoder().encode(text);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new IfcParser().parseColumnar(ab, { disableWorkerScan: true });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('extractScheduleOnDemand O(N) dedup regression', () => {
  it('never scans growing identity lists with Array.prototype.includes', async () => {
    const body: string[] = [
      "#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,$,$);",
      "#2=IFCWORKPLAN('plan-gid',$,'Plan',$,$,'WP1','2026-01-01T00:00:00',$,$,$,$,$,$,.ACTUAL.);",
    ];
    const schedIds: number[] = [];
    for (let i = 0; i < 20; i++) {
      const id = 10 + i;
      schedIds.push(id);
      body.push(`#${id}=IFCWORKSCHEDULE('ws-${i}',$,'WS ${i}',$,$,'S${i}','2026-01-01T00:00:00',$,$,$,$,$,$,.PLANNED.);`);
    }
    const calIds: number[] = [];
    for (let i = 0; i < 15; i++) {
      const id = 40 + i;
      calIds.push(id);
      body.push(`#${id}=IFCWORKCALENDAR('cal-${i}',$,'Cal ${i}',$,$,'C${i}',$,$,.FIRSTSHIFT.);`);
    }
    const taskIds: number[] = [];
    for (let i = 0; i < 50; i++) {
      const id = 100 + i;
      taskIds.push(id);
      body.push(`#${id}=IFCTASK('task-${i}',$,'Task ${i}',$,$,'T${i}',$,$,$,.F.,$,$,.CONSTRUCTION.);`);
    }
    const wallIds: number[] = [];
    for (let i = 0; i < 25; i++) {
      const id = 200 + i;
      wallIds.push(id);
      body.push(`#${id}=IFCWALL('wall-${i}',$,'Wall ${i}',$,$,$,$,$,$);`);
    }

    let nextId = 500;
    // Task nesting (Pass 2) with duplicates
    body.push(`#${nextId++}=IFCRELNESTS('rn-task',$,$,$,#${taskIds[0]},(${[...taskIds.slice(1), taskIds[1]].map(id => `#${id}`).join(',')}));`);
    // WorkPlan -> WorkSchedule via IfcRelNests (Pass 4b) and IfcRelAssignsToControl (Pass 5)
    body.push(`#${nextId++}=IFCRELNESTS('rn-plan',$,$,$,#2,(${schedIds.slice(0, 12).map(id => `#${id}`).join(',')}));`);
    body.push(`#${nextId++}=IFCRELASSIGNSTOCONTROL('rc-plan',$,$,$,(${schedIds.slice(8).map(id => `#${id}`).join(',')}),$,#2);`);
    // WorkSchedule -> Tasks (Pass 5) with duplicate
    body.push(`#${nextId++}=IFCRELASSIGNSTOCONTROL('rc-tasks',$,$,$,(${[...taskIds, taskIds[0]].map(id => `#${id}`).join(',')}),$,#${schedIds[0]});`);
    // Calendars -> Task & Schedule (Pass 5)
    for (const calId of [...calIds, calIds[0]]) {
      body.push(`#${nextId++}=IFCRELASSIGNSTOCONTROL('rc-cal-${nextId}',$,$,$,(#${taskIds[0]},#${schedIds[0]}),$,#${calId});`);
    }
    // Output products -> Task (Pass 3b) with duplicate
    for (const wallId of [...wallIds, wallIds[0]]) {
      body.push(`#${nextId++}=IFCRELASSIGNSTOPRODUCT('rp-out-${nextId}',$,$,$,(#${taskIds[0]}),$,#${wallId});`);
    }

    const store = await parseStep(body);

    const includesCallsByArray = new Map<unknown[], number>();
    const origIncludes = Array.prototype.includes;
    const spy = vi.spyOn(Array.prototype, 'includes').mockImplementation(function (
      this: unknown[],
      ...args: Parameters<typeof origIncludes>
    ) {
      includesCallsByArray.set(this, (includesCallsByArray.get(this) ?? 0) + 1);
      return origIncludes.apply(this, args);
    });

    let result;
    try {
      result = extractScheduleOnDemand(store);
    } finally {
      spy.mockRestore();
    }

    const plan = result.workSchedules.find(s => s.globalId === 'plan-gid')!;
    const mainSchedule = result.workSchedules.find(s => s.globalId === 'ws-0')!;
    const rootTask = result.tasks.find(t => t.globalId === 'task-0')!;

    expect(rootTask.childGlobalIds).toHaveLength(49);
    expect(plan.childScheduleGlobalIds).toHaveLength(20);
    expect(mainSchedule.taskGlobalIds).toHaveLength(50);
    expect(rootTask.outputProductExpressIds).toHaveLength(25);
    expect(rootTask.calendarGlobalIds).toHaveLength(15);
    expect(mainSchedule.calendarGlobalIds).toHaveLength(15);

    // Every deduped identity list must be built without linear Array.prototype.includes scans.
    expect(includesCallsByArray.get(rootTask.childGlobalIds) ?? 0).toBe(0);
    expect(includesCallsByArray.get(plan.childScheduleGlobalIds!) ?? 0).toBe(0);
    expect(includesCallsByArray.get(mainSchedule.taskGlobalIds) ?? 0).toBe(0);
    expect(includesCallsByArray.get(rootTask.outputProductExpressIds!) ?? 0).toBe(0);
    expect(includesCallsByArray.get(rootTask.calendarGlobalIds!) ?? 0).toBe(0);
    expect(includesCallsByArray.get(mainSchedule.calendarGlobalIds!) ?? 0).toBe(0);
  });
});

describe('extractScheduleOnDemand edge cases and slow-reference equivalence', () => {
  it('handles empty, single-item, duplicates, missing refs, cycles, mixed types, and combined Pass 4b + 5', async () => {
    // 1. Empty
    const empty = extractScheduleOnDemand(await parseStep(["#1=IFCWALL('w1',$,'W',$,$,$,$,$,$);"]));
    expect(empty.hasSchedule).toBe(false);

    // 2. Single task / schedule
    const single = extractScheduleOnDemand(await parseStep([
      "#10=IFCTASK('t1',$,'Only',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#20=IFCWORKSCHEDULE('s1',$,'Only WS',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.PLANNED.);",
      "#30=IFCRELASSIGNSTOCONTROL('c1',$,$,$,(#10),$,#20);",
    ]));
    expect(single.workSchedules[0].taskGlobalIds).toEqual(['t1']);
    expect(single.tasks[0].controllingScheduleGlobalIds).toEqual(['s1']);

    // 3. Combined: cycles, self-loop, duplicate GlobalIds, dangling refs, mixed types in one relation,
    //    Pass 4b + Pass 5 overlap, input multiset preserved vs output set deduped.
    const complex = extractScheduleOnDemand(await parseStep([
      "#1=IFCWALL('w-1',$,'W1',$,$,$,$,$,$);",
      "#2=IFCWALL('w-2',$,'W2',$,$,$,$,$,$);",
      "#3=IFCCOSTITEM('cost-1',$,'C1',$,$,$,$,$,$);",
      "#10=IFCTASK('t-a',$,'A',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#11=IFCTASK('t-b',$,'B',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#12=IFCTASK('t-a',$,'A-dup-gid',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#13=IFCTASK($,$,'No-gid-1',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#14=IFCTASK($,$,'No-gid-2',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#20=IFCWORKPLAN('plan-1',$,'Plan 1',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.ACTUAL.);",
      "#21=IFCWORKPLAN('plan-2',$,'Plan 2',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.ACTUAL.);",
      "#22=IFCWORKSCHEDULE('ws-1',$,'WS 1',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.PLANNED.);",
      "#23=IFCWORKSCHEDULE('ws-2',$,'WS 2',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.PLANNED.);",
      "#24=IFCWORKSCHEDULE('ws-3',$,'WS 3',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.PLANNED.);",
      "#30=IFCWORKCALENDAR('cal-1',$,'Cal 1',$,$,$,$,$,.FIRSTSHIFT.);",
      "#31=IFCWORKCALENDAR('cal-2',$,'Cal 2',$,$,$,$,$,.SECONDSHIFT.);",
      // Task nesting with self-loop, cycle, duplicate GlobalIds, empty GlobalIds, dangling ref, non-task ref
      "#40=IFCRELNESTS('n1',$,$,$,#10,(#11,#10,#12,#999,#1,#13,#14,#11));",
      "#41=IFCRELNESTS('n2',$,$,$,#11,(#10));",
      // WorkPlan nesting WorkSchedule via Pass 4b + Pass 5 with overlap, mixed tasks & plans & dangling
      "#42=IFCRELNESTS('n-plan',$,$,$,#20,(#23,#22,#23,#21,#999,#10));",
      "#43=IFCRELASSIGNSTOCONTROL('c-plan',$,$,$,(#22,#24,#10,#12,#13,#14,#21,#999,#3),$,#20);",
      "#44=IFCRELASSIGNSTOCONTROL('c-plan-2',$,$,$,(#22),$,#21);",
      // Input products (NOT deduped) vs output products (deduped)
      "#45=IFCRELASSIGNSTOPROCESS('p-in-1',$,$,$,(#1,#2,#1,#999),$,#10,$);",
      "#46=IFCRELASSIGNSTOPRODUCT('p-out-1',$,$,$,(#10,#3,#999,#10),$,#1);",
      "#47=IFCRELASSIGNSTOPRODUCT('p-out-2',$,$,$,(#10),$,#2);",
      "#48=IFCRELASSIGNSTOPRODUCT('p-out-3',$,$,$,(#10),$,#1);",
      "#49=IFCRELASSIGNSTOPRODUCT('p-out-missing',$,$,$,(#10),$,#999);",
      // Calendars with duplicates in one relation and across two relations
      "#50=IFCRELASSIGNSTOCONTROL('c-cal-1',$,$,$,(#10,#22,#10,#999),$,#30);",
      "#51=IFCRELASSIGNSTOCONTROL('c-cal-2',$,$,$,(#10,#22),$,#31);",
      "#52=IFCRELASSIGNSTOCONTROL('c-cal-3',$,$,$,(#10,#22),$,#30);",
    ]));

    const t10 = complex.tasks.find(t => t.expressId === 10)!;
    const t11 = complex.tasks.find(t => t.expressId === 11)!;
    const t12 = complex.tasks.find(t => t.expressId === 12)!;
    const t13 = complex.tasks.find(t => t.expressId === 13)!;
    const t14 = complex.tasks.find(t => t.expressId === 14)!;
    const plan1 = complex.workSchedules.find(s => s.expressId === 20)!;
    const ws1 = complex.workSchedules.find(s => s.expressId === 22)!;
    const ws2 = complex.workSchedules.find(s => s.expressId === 23)!;
    const ws3 = complex.workSchedules.find(s => s.expressId === 24)!;

    // Order preserved, duplicates dropped (including #12 sharing 't-a' and #14 sharing '')
    expect(t10.childGlobalIds).toEqual(['t-b', 't-a', '']);
    expect(t11.childGlobalIds).toEqual(['t-a']);
    // First parent wins (self-loop set t10.parentGlobalId='t-a' before #41 ran)
    expect(t10.parentGlobalId).toBe('t-a');
    expect(t11.parentGlobalId).toBe('t-a');
    expect(t12.parentGlobalId).toBe('t-a');
    expect(t13.parentGlobalId).toBe('t-a');
    expect(t14.parentGlobalId).toBe('t-a');

    // Pass 4b order [ws-2, ws-1] then Pass 5 adds only ws-3; Pass 4b parentPlanGlobalId wins
    expect(plan1.childScheduleGlobalIds).toEqual(['ws-2', 'ws-1', 'ws-3']);
    expect(ws1.parentPlanGlobalId).toBe('plan-1');
    expect(ws2.parentPlanGlobalId).toBe('plan-1');
    expect(ws3.parentPlanGlobalId).toBe('plan-1');

    // Tasks controlled by plan1: #10 ('t-a') added, #12 ('t-a') deduped, #13 ('') added, #14 ('') deduped
    expect(plan1.taskGlobalIds).toEqual(['t-a', '']);
    expect(t10.controllingScheduleGlobalIds).toEqual(['plan-1']);
    expect(t12.controllingScheduleGlobalIds).toEqual([]);
    expect(t13.controllingScheduleGlobalIds).toEqual(['plan-1']);
    expect(t14.controllingScheduleGlobalIds).toEqual([]);

    // Inputs preserve duplicates; outputs deduplicate while preserving order and skipping missing #999
    expect(t10.productExpressIds).toEqual([1, 2, 1, 999]);
    expect(t10.productGlobalIds).toEqual(['w-1', 'w-2', 'w-1', '']);
    expect(t10.outputProductExpressIds).toEqual([1, 2]);
    expect(t10.outputProductGlobalIds).toEqual(['w-1', 'w-2']);

    // Calendars deduplicated in insertion order
    expect(t10.calendarGlobalIds).toEqual(['cal-1', 'cal-2']);
    expect(ws1.calendarGlobalIds).toEqual(['cal-1', 'cal-2']);
  });

  it('does not leak dedup state across calls when an overlay mutates or deletes entities', async () => {
    const store = await parseStep([
      "#1=IFCWALL('w-1',$,'W1',$,$,$,$,$,$);",
      "#10=IFCTASK('t-1',$,'T1',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#20=IFCWORKSCHEDULE('ws-1',$,'WS1',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.PLANNED.);",
      "#30=IFCRELASSIGNSTOCONTROL('c1',$,$,$,(#10),$,#20);",
      "#31=IFCRELASSIGNSTOPRODUCT('p1',$,$,$,(#10),$,#1);",
    ]);

    const first = extractScheduleOnDemand(store);
    expect(first.workSchedules[0].taskGlobalIds).toEqual(['t-1']);
    expect(first.tasks[0].outputProductExpressIds).toEqual([1]);

    // Overlay tombstones wall #1 and renames task #10's GlobalId in its effective record
    const overlay: CostMutationOverlay = {
      isDeleted: (id) => id === 1,
      retypes: () => new Map(),
      effectiveRecord: (id, sourceText) => ({
        text: id === 10 ? sourceText.replace("'t-1'", "'t-1-edited'") : sourceText,
        notWritten: [],
      }),
    };

    const edited = extractScheduleOnDemand(store, { overlay });
    expect(edited.workSchedules[0].taskGlobalIds).toEqual(['t-1-edited']);
    expect(edited.tasks[0].outputProductExpressIds).toBeUndefined();

    // Subsequent unoverlaid call still reads the untouched store cleanly
    const again = extractScheduleOnDemand(store);
    expect(again).toEqual(first);
  });

  it('matches an independent slow .includes() reference across randomized multi-shape graphs', async () => {
    let seed = 0x5eed1234;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];

    for (let trial = 0; trial < 25; trial++) {
      const nTasks = 6 + Math.floor(rand() * 10);
      const nPlans = 2;
      const nScheds = 4 + Math.floor(rand() * 4);
      const nCals = 3;
      const nWalls = 4;

      const body: string[] = [];
      const taskGids = new Map<number, string>();
      const schedGids = new Map<number, string>();
      const schedKinds = new Map<number, 'WorkPlan' | 'WorkSchedule'>();
      const calGids = new Map<number, string>();
      const wallGids = new Map<number, string>();

      const taskIds: number[] = [];
      for (let i = 0; i < nTasks; i++) {
        const id = 10 + i;
        taskIds.push(id);
        // Deliberately include duplicate GlobalIds and missing ($) GlobalIds
        const gid = i === nTasks - 1 ? '' : i === nTasks - 2 && nTasks > 2 ? 't-0' : `t-${i}`;
        taskGids.set(id, gid);
        body.push(`#${id}=IFCTASK(${gid ? `'${gid}'` : '$'},$,'Task ${i}',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);`);
      }

      const planIds: number[] = [];
      for (let i = 0; i < nPlans; i++) {
        const id = 100 + i;
        planIds.push(id);
        const gid = `p-${i}`;
        schedGids.set(id, gid);
        schedKinds.set(id, 'WorkPlan');
        body.push(`#${id}=IFCWORKPLAN('${gid}',$,'Plan ${i}',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.ACTUAL.);`);
      }

      const schedIds: number[] = [];
      for (let i = 0; i < nScheds; i++) {
        const id = 120 + i;
        schedIds.push(id);
        const gid = i === nScheds - 1 ? 'ws-0' : `ws-${i}`;
        schedGids.set(id, gid);
        schedKinds.set(id, 'WorkSchedule');
        body.push(`#${id}=IFCWORKSCHEDULE('${gid}',$,'WS ${i}',$,$,$,'2026-01-01T00:00:00',$,$,$,$,$,$,.PLANNED.);`);
      }

      const calIds: number[] = [];
      for (let i = 0; i < nCals; i++) {
        const id = 150 + i;
        calIds.push(id);
        const gid = `cal-${i}`;
        calGids.set(id, gid);
        body.push(`#${id}=IFCWORKCALENDAR('${gid}',$,'Cal ${i}',$,$,$,$,$,.FIRSTSHIFT.);`);
      }

      const wallIds: number[] = [];
      for (let i = 0; i < nWalls; i++) {
        const id = 200 + i;
        wallIds.push(id);
        const gid = `wall-${i}`;
        wallGids.set(id, gid);
        body.push(`#${id}=IFCWALL('${gid}',$,'W ${i}',$,$,$,$,$,$);`);
      }

      const allIds = [...taskIds, ...planIds, ...schedIds, ...calIds, ...wallIds, 999];
      let relId = 500;

      const nests: Array<{ parent: number; children: number[] }> = [];
      const controls: Array<{ control: number; objects: number[] }> = [];
      const outputs: Array<{ product: number; objects: number[] }> = [];

      for (let r = 0; r < 14; r++) {
        const parent = pick([...taskIds, ...planIds, ...schedIds, 999]);
        const children = Array.from({ length: 1 + Math.floor(rand() * 8) }, () => pick(allIds));
        nests.push({ parent, children });
        body.push(`#${relId++}=IFCRELNESTS('rn-${r}',$,$,$,#${parent},(${children.map(c => `#${c}`).join(',')}));`);
      }

      for (let r = 0; r < 14; r++) {
        const control = pick([...planIds, ...schedIds, ...calIds, 999]);
        const objects = Array.from({ length: 1 + Math.floor(rand() * 8) }, () => pick(allIds));
        controls.push({ control, objects });
        body.push(`#${relId++}=IFCRELASSIGNSTOCONTROL('rc-${r}',$,$,$,(${objects.map(o => `#${o}`).join(',')}),$,#${control});`);
      }

      for (let r = 0; r < 10; r++) {
        const product = pick([...wallIds, 999]);
        const objects = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => pick(allIds));
        outputs.push({ product, objects });
        body.push(`#${relId++}=IFCRELASSIGNSTOPRODUCT('rp-${r}',$,$,$,(${objects.map(o => `#${o}`).join(',')}),$,#${product});`);
      }

      const actual = extractScheduleOnDemand(await parseStep(body));

      // Independent slow reference using plain .includes() directly on the generated relation records
      const refTaskChildren = new Map<number, string[]>(taskIds.map(id => [id, []]));
      const refTaskParent = new Map<number, string | undefined>();
      const refTaskCtrl = new Map<number, string[]>(taskIds.map(id => [id, []]));
      const refTaskOutIds = new Map<number, number[]>();
      const refTaskOutGids = new Map<number, string[]>();
      const refTaskCals = new Map<number, string[]>();
      const refSchedTasks = new Map<number, string[]>([...schedIds, ...planIds].map(id => [id, []]));
      const refSchedChildren = new Map<number, string[]>([...schedIds, ...planIds].map(id => [id, []]));
      const refSchedParent = new Map<number, string | undefined>();
      const refSchedCals = new Map<number, string[]>();

      for (const { parent, children } of nests) {
        const pGid = taskGids.get(parent);
        if (pGid === undefined) continue;
        const list = refTaskChildren.get(parent)!;
        for (const c of children) {
          const cGid = taskGids.get(c);
          if (cGid === undefined) continue;
          if (!list.includes(cGid)) list.push(cGid);
          if (!refTaskParent.get(c)) refTaskParent.set(c, pGid);
        }
      }
      for (const { product, objects } of outputs) {
        const wGid = wallGids.get(product);
        if (wGid === undefined) continue;
        for (const obj of objects) {
          if (!taskGids.has(obj)) continue;
          let ids = refTaskOutIds.get(obj);
          let gids = refTaskOutGids.get(obj);
          if (!ids) { ids = []; refTaskOutIds.set(obj, ids); }
          if (!gids) { gids = []; refTaskOutGids.set(obj, gids); }
          if (ids.includes(product)) continue;
          ids.push(product);
          gids.push(wGid);
        }
      }
      for (const { parent, children } of nests) {
        if (schedKinds.get(parent) !== 'WorkPlan') continue;
        const pGid = schedGids.get(parent)!;
        const list = refSchedChildren.get(parent)!;
        for (const c of children) {
          if (schedKinds.get(c) !== 'WorkSchedule') continue;
          const cGid = schedGids.get(c)!;
          if (!list.includes(cGid)) list.push(cGid);
          if (!refSchedParent.get(c)) refSchedParent.set(c, pGid);
        }
      }
      for (const { control, objects } of controls) {
        const calGid = calGids.get(control);
        if (calGid !== undefined) {
          for (const obj of objects) {
            if (taskGids.has(obj)) {
              let list = refTaskCals.get(obj);
              if (!list) { list = []; refTaskCals.set(obj, list); }
              if (!list.includes(calGid)) list.push(calGid);
            } else if (schedGids.has(obj)) {
              let list = refSchedCals.get(obj);
              if (!list) { list = []; refSchedCals.set(obj, list); }
              if (!list.includes(calGid)) list.push(calGid);
            }
          }
          continue;
        }
        const sKind = schedKinds.get(control);
        if (!sKind) continue;
        const sGid = schedGids.get(control)!;
        for (const obj of objects) {
          const tGid = taskGids.get(obj);
          if (tGid !== undefined) {
            const list = refSchedTasks.get(control)!;
            if (!list.includes(tGid)) {
              list.push(tGid);
              refTaskCtrl.get(obj)!.push(sGid);
            }
            continue;
          }
          if (sKind !== 'WorkPlan' || schedKinds.get(obj) !== 'WorkSchedule') continue;
          const cGid = schedGids.get(obj)!;
          const siblings = refSchedChildren.get(control)!;
          if (!siblings.includes(cGid)) siblings.push(cGid);
          if (!refSchedParent.get(obj)) refSchedParent.set(obj, sGid);
        }
      }

      for (const task of actual.tasks) {
        expect(task.childGlobalIds, `trial ${trial} task #${task.expressId} children`).toEqual(refTaskChildren.get(task.expressId));
        expect(task.parentGlobalId, `trial ${trial} task #${task.expressId} parent`).toBe(refTaskParent.get(task.expressId));
        expect(task.controllingScheduleGlobalIds, `trial ${trial} task #${task.expressId} ctrl`).toEqual(refTaskCtrl.get(task.expressId));
        expect(task.outputProductExpressIds, `trial ${trial} task #${task.expressId} outIds`).toEqual(refTaskOutIds.get(task.expressId));
        expect(task.outputProductGlobalIds, `trial ${trial} task #${task.expressId} outGids`).toEqual(refTaskOutGids.get(task.expressId));
        expect(task.calendarGlobalIds, `trial ${trial} task #${task.expressId} cals`).toEqual(refTaskCals.get(task.expressId));
      }
      for (const ws of actual.workSchedules) {
        expect(ws.taskGlobalIds, `trial ${trial} ws #${ws.expressId} tasks`).toEqual(refSchedTasks.get(ws.expressId));
        expect(ws.childScheduleGlobalIds, `trial ${trial} ws #${ws.expressId} children`).toEqual(refSchedChildren.get(ws.expressId));
        expect(ws.parentPlanGlobalId, `trial ${trial} ws #${ws.expressId} parent`).toBe(refSchedParent.get(ws.expressId));
        expect(ws.calendarGlobalIds, `trial ${trial} ws #${ws.expressId} cals`).toEqual(refSchedCals.get(ws.expressId));
      }
    }
  });
});
