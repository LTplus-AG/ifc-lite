/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { MutablePropertyView, restoreOverlay, snapshotOverlay } from './index.js';
import * as mutations from './index.js';

const HASH = '0'.repeat(64);

describe('journalRewriteCount and forgottenCreatedEntities (#15403)', () => {
  it('journalRewriteCount stays unchanged on pure appends and advances on every non-append rewrite, including drafts', () => {
    const { journalRewriteCount, forgottenCreatedEntities } = mutations;
    const view = new MutablePropertyView(null, 'm');
    expect(journalRewriteCount(view)).toBe(0);

    const a = view.createEntity('IfcWall', ['g1', null, 'A', null, null, '#91']);
    view.setAttribute(a.expressId, 'Name', 'A1');
    view.setAttribute(a.expressId, 'Description', 'D1');
    const b = view.createEntity('IfcCartesianPoint', [[1, 2, 3]]);
    expect(journalRewriteCount(view)).toBe(0);

    // Deleting created entities purges rows -> advances rewrite count even when count and tail ID later match.
    view.deleteEntity(a.expressId);
    const afterDelA = journalRewriteCount(view);
    expect(afterDelA).toBeGreaterThan(0);

    view.deleteEntity(b.expressId);
    const afterDelB = journalRewriteCount(view);
    expect(afterDelB).toBeGreaterThan(afterDelA);

    view.setPositionalAttribute(90, 5, '#51');
    view.setPositionalAttribute(90, 5, '#91');
    expect(journalRewriteCount(view)).toBe(afterDelB);

    view.restoreNewEntity(b);
    const afterRestoreB = journalRewriteCount(view);
    expect(afterRestoreB).toBeGreaterThan(afterDelB);
    expect(view.getMutationCount()).toBe(4);
    expect(view.getMutations(3)[0]?.id).toBe(b.creationId);

    // Atomic draft: pure append keeps draft rewrite count equal to parent; erase/delete inside draft advances it.
    let draftSameOnAppend = false;
    view.runAtomic((draft) => {
      draft.setPositionalAttribute(90, 2, 'ok');
      draftSameOnAppend = journalRewriteCount(draft) === journalRewriteCount(view);
    });
    expect(draftSameOnAppend).toBe(true);
    expect(journalRewriteCount(view)).toBe(afterRestoreB);

    let draftHigherOnErase = false;
    view.runAtomic((draft) => {
      draft.deleteEntity(b.expressId);
      draftHigherOnErase = journalRewriteCount(draft) > journalRewriteCount(view);
    });
    expect(draftHigherOnErase).toBe(true);
    expect(journalRewriteCount(view)).toBeGreaterThan(afterRestoreB);

    // clear() and restoreOverlay() advance the rewrite counter too.
    const snap = snapshotOverlay(view, { sourceContentHash: HASH });
    const beforeClear = journalRewriteCount(view);
    view.clear();
    expect(journalRewriteCount(view)).toBeGreaterThan(beforeClear);

    const beforeRestore = journalRewriteCount(view);
    restoreOverlay(view, snap, { sourceContentHash: HASH, replace: true });
    expect(journalRewriteCount(view)).toBeGreaterThan(beforeRestore);

    // Mock views without cooperative registration return -1 safely without throwing.
    expect(journalRewriteCount({} as MutablePropertyView)).toBe(-1);
    expect(forgottenCreatedEntities({} as MutablePropertyView)).toEqual([]);
  });

  it('forgottenCreatedEntities preserves read-only snapshots of deleted creations across restoreNewEntity and snapshotOverlay/restoreOverlay', () => {
    const { forgottenCreatedEntities } = mutations;
    const view = new MutablePropertyView(null, 'm');
    const wall = view.createEntity('IfcWall', ['g1', null, 'W', null, null, '#51', null, null, '.STANDARD.']);
    view.setPositionalAttribute(wall.expressId, 5, '#52');
    view.setAttribute(wall.expressId, 'Name', 'W2');
    view.setEntityType(wall.expressId, 'IfcSlab', 'FLOOR', 'IfcWall');

    expect(forgottenCreatedEntities(view)).toEqual([]);

    view.deleteEntity(wall.expressId);
    const forgotten = forgottenCreatedEntities(view);
    expect(forgotten).toHaveLength(1);
    expect(forgotten[0]!.expressId).toBe(wall.expressId);
    expect(forgotten[0]!.entity?.type).toBe('IfcWall');
    expect(forgotten[0]!.entity?.attributes[5]).toBe('#51');
    expect(forgotten[0]!.positionalAttrs?.get(5)).toBe('#52');
    expect(forgotten[0]!.attributeMutations).toEqual([{ name: 'Name', value: 'W2' }]);
    expect(forgotten[0]!.typeMutation?.newType).toBe('IfcSlab');
    expect(forgotten[0]!.history.some((m) => m.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && m.newValue === '#52')).toBe(true);

    // Returned snapshot is frozen/detached: mutating caller copy cannot corrupt internal state.
    expect(Object.isFrozen(forgotten[0]!.entity)).toBe(true);
    (forgotten[0]!.positionalAttrs as Map<number, unknown>).set(5, '#999');
    expect(forgottenCreatedEntities(view)[0]!.positionalAttrs?.get(5)).toBe('#52');

    // Persists through snapshotOverlay -> restoreOverlay.
    const snap = snapshotOverlay(view, { sourceContentHash: HASH });
    const view2 = new MutablePropertyView(null, 'm');
    restoreOverlay(view2, snap, { sourceContentHash: HASH, replace: true });
    const restoredForgotten = forgottenCreatedEntities(view2);
    expect(restoredForgotten).toHaveLength(1);
    expect(restoredForgotten[0]!.entity?.attributes[5]).toBe('#51');
    expect(restoredForgotten[0]!.positionalAttrs?.get(5)).toBe('#52');

    // Backwards-compatible with older v1 snapshots that omit `createdEntity`.
    const oldDto = JSON.parse(snap) as { state: { forgotten: Array<{ rows: { createdEntity?: unknown } | null }> } };
    delete oldDto.state.forgotten[0]!.rows!.createdEntity;
    const viewOld = new MutablePropertyView(null, 'm');
    restoreOverlay(viewOld, JSON.stringify(oldDto), { sourceContentHash: HASH, replace: true });
    expect(forgottenCreatedEntities(viewOld)[0]!.entity).toBeUndefined();

    // Rejects a tampered snapshot where createdEntity.expressId mismatches target.
    const badDto = JSON.parse(snap) as { state: { forgotten: Array<{ rows: { createdEntity?: { expressId: number } } | null }> } };
    badDto.state.forgotten[0]!.rows!.createdEntity!.expressId = wall.expressId + 99;
    expect(() => restoreOverlay(new MutablePropertyView(null, 'm'), JSON.stringify(badDto), { sourceContentHash: HASH, replace: true }))
      .toThrow(/Mismatched forgotten entity target/);

    // restoreNewEntity clears it from forgottenCreatedEntities.
    view.restoreNewEntity(wall);
    expect(forgottenCreatedEntities(view)).toEqual([]);
  });

  it('detaches createdEntity at deletion and isolates stored journal rows from caller mutations (#15403)', () => {
    const { forgottenCreatedEntities, journalRewriteCount } = mutations;
    const view = new MutablePropertyView(null, 'm');

    // 1. Mutating original NewEntity reference returned by createEntity after deleteEntity must NOT mutate the stashed snapshot.
    const wall = view.createEntity('IfcWall', ['g1', null, 'W', null, null, '#51', null, null, '.STANDARD.']);
    const savedCopy = structuredClone(wall);
    view.deleteEntity(wall.expressId);
    wall.attributes[5] = '#91';
    wall.type = 'IfcAnnotation';
    const stashed = forgottenCreatedEntities(view);
    expect(stashed).toHaveLength(1);
    expect(stashed[0]!.entity?.type).toBe('IfcWall');
    expect(stashed[0]!.entity?.attributes[5]).toBe('#51');
    expect(savedCopy.attributes[5]).toBe('#51');

    // 2. Deleting a restored entity with zero journal rows still advances journalRewriteCount (including inside runAtomic).
    const synth = { expressId: 500, type: 'IfcWall', attributes: ['g2', null, 'S', null, null, '#51'] as const };
    view.restoreNewEntity({ expressId: synth.expressId, type: synth.type, attributes: [...synth.attributes] });
    const rwBefore = journalRewriteCount(view);
    view.runAtomic((draft) => { draft.deleteEntity(synth.expressId); });
    expect(journalRewriteCount(view)).toBeGreaterThan(rwBefore);

    // 3. Returned setEntityType mutation is detached from the journal; mutating watched fields on a live
    //    view.getMutations() row advances journalRewriteCount so caches rebuild instead of desyncing, and
    //    nested oldValue/newValue objects are frozen on write.
    const retypeMut = view.setEntityType(90, 'IfcSlab', null, 'IfcWall');
    retypeMut.oldValue = '#51';
    retypeMut.newValue = '#51';
    const posMut = view.setPositionalAttribute(90, 2, [['#99']]);
    (posMut.newValue as string[][])[0]!.push('#51');

    const rows = view.getMutations();
    const retypeRow = rows.find((m) => m.id === retypeMut.id)!;
    const posRow = rows.find((m) => m.id === posMut.id)!;
    expect(retypeRow.oldValue).toBe('IfcWall');
    expect(retypeRow.newValue).toBe('IfcSlab');
    expect(posRow.newValue).toEqual([['#99']]);
    expect(() => { (posRow.newValue as string[][])[0]!.push('#51'); }).toThrow(TypeError);

    const rwBeforeMut = journalRewriteCount(view);
    retypeRow.oldValue = '#51';
    expect(journalRewriteCount(view)).toBeGreaterThan(rwBeforeMut);

    const rwBeforeDraft = journalRewriteCount(view);
    let draftBumped = false;
    view.runAtomic((draft) => {
      draft.getMutations().find((m) => m.id === posMut.id)!.oldValue = '#51';
      draftBumped = journalRewriteCount(draft) > rwBeforeDraft;
    });
    expect(draftBumped).toBe(true);
    expect(journalRewriteCount(view)).toBeGreaterThan(rwBeforeDraft);
  });
});
