/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Witness tests for the main colour pass state the geometry draws share (#13378):
 * redundant pipeline binds, the external layer's one opaque splice, and the
 * splat frame's held transparent group (#8564).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DeferredPassRecorder } from './gaussian/gaussian-pass-recorder.js';
import { MainPassState, emptyFrameDrawCounters, type ExternalOpaqueSplice } from './renderer-geometry-pass.js';

type PassLog = string[];

function fakePass(name: string, log: PassLog): GPURenderPassEncoder {
    return { label: name, setPipeline: (p: GPURenderPipeline) => { log.push(`${name}.setPipeline(${p.label})`); } } as unknown as GPURenderPassEncoder;
}

const pipe = (label: string): GPURenderPipeline => ({ label }) as GPURenderPipeline;

function fakeGlass(log: PassLog, defers: boolean): DeferredPassRecorder {
    const pass = fakePass('glass', log);
    return {
        pass,
        begin: (transparent: boolean) => { log.push(`glass.begin(${transparent})`); return defers && transparent; },
    } as unknown as DeferredPassRecorder;
}

describe('MainPassState', () => {
    it('binds the frame pipeline once and skips redundant binds', () => {
        const log: PassLog = [];
        const opaque = pipe('opaque');
        const state = new MainPassState(fakePass('main', log), opaque, null, null);
        state.bind(opaque);
        const transparent = pipe('transparent');
        state.bind(transparent);
        state.bind(transparent);
        state.rebind();
        assert.deepEqual(log, ['main.setPipeline(opaque)', 'main.setPipeline(transparent)', 'main.setPipeline(transparent)']);
    });

    it('splices the external opaque stage once, at the first transparent group, into a new pass', () => {
        const log: PassLog = [];
        const calls: Array<{ pass: string; bound: string; depth: number | undefined }> = [];
        const spliced = fakePass('after-splice', log);
        const splice: ExternalOpaqueSplice = (pass, bound, depth) => { calls.push({ pass: pass.label, bound: bound.label, depth }); return spliced; };
        const state = new MainPassState(fakePass('main', log), pipe('opaque'), null, splice);
        state.holdGlass(false, 0.5);
        assert.equal(calls.length, 0, 'an opaque-only group never splices');
        state.bind(pipe('glass-pipe'));
        state.holdGlass(true, 0.25);
        state.holdGlass(true, 0.75);
        assert.deepEqual(calls, [{ pass: 'main', bound: 'glass-pipe', depth: 0.25 }]);
        assert.equal(state.extOpaqueDone, true);
        assert.equal(state.extSplitNdcZ, 0.25);
        assert.equal(state.pass, spliced);
        assert.equal(state.mainPass, spliced);
    });

    it('holds a splat frame\'s transparent group in the recorder and keeps the real pass as mainPass', () => {
        const log: PassLog = [];
        const main = fakePass('main', log);
        const glass = fakeGlass(log, true);
        const state = new MainPassState(main, pipe('opaque'), glass, null);
        state.bind(pipe('transparent'));
        state.holdGlass(true);
        state.holdGlass(true);
        assert.equal(state.pass, glass.pass);
        assert.equal(state.mainPass, main);
        assert.deepEqual(log.slice(2), ['glass.begin(true)', 'glass.setPipeline(transparent)']);
    });

    it('holds the group on the spliced pass when a splat frame also splices the external layer', () => {
        const log: PassLog = [];
        const original = fakePass('main', log);
        const resumed = fakePass('resumed', log);
        const glass = fakeGlass(log, true);
        const state = new MainPassState(original, pipe('opaque'), glass, () => resumed);
        state.holdGlass(true, 0.5);
        assert.equal(state.mainPass, resumed, 'the pass the splice resumed, never the ended original');
        assert.equal(state.pass, glass.pass);
    });

    it('stays on the main pass when the recorder does not defer the group', () => {
        const log: PassLog = [];
        const main = fakePass('main', log);
        const state = new MainPassState(main, pipe('opaque'), fakeGlass(log, false), null);
        state.holdGlass(false);
        assert.equal(state.pass, main);
        assert.equal(state.mainPass, main);
    });

    it('starts every frame counter at zero', () => {
        const counters = emptyFrameDrawCounters();
        assert.ok(Object.values(counters).every((value) => value === 0));
        assert.equal(Object.keys(counters).length, 10);
    });
});
