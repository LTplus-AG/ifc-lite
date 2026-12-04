/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_HOST_CLASH_RULES, parseViewerRuntimeConfig, ViewerConfigError } from './runtime-config';

const rule = {
  id: 'arc-str', name: 'ARC vs STR', a: { slots: ['slot-arc'], selector: '*' }, b: { slots: ['slot-str'], selector: 'IfcBeam|IfcColumn' },
  mode: 'hard', tolerance: 0.01, clearance: null, reportTouch: false, severity: 'critical', enabled: true,
};
const config = (clash: unknown) => ({ version: 1, clash });

function refused(value: unknown, member: string) {
  assert.throws(() => parseViewerRuntimeConfig(value), (error: unknown) => error instanceof ViewerConfigError && error.code === 'invalid' && error.message.includes(member));
}

describe('clash rules a host defines', () => {
  it('keeps the rules as given', () => {
    const self = { ...rule, id: 'arc', b: null, mode: 'clearance', clearance: 0.05, reportTouch: true, enabled: false, severity: 'info' };
    assert.deepEqual(parseViewerRuntimeConfig(config({ name: 'Matrix', rules: [rule, self] })).clash, { name: 'Matrix', rules: [rule, self] });
  });

  it('accepts no rules and a side without slots', () => {
    assert.deepEqual(parseViewerRuntimeConfig(config({ name: 'Matrix', rules: [] })).clash, { name: 'Matrix', rules: [] });
    const empty = { ...rule, a: { slots: [], selector: '*' } };
    assert.deepEqual(parseViewerRuntimeConfig(config({ name: 'M', rules: [empty] })).clash?.rules[0]?.a.slots, []);
  });

  it('accepts every selector form the clash engine reads, as given', () => {
    for (const selector of ['*', 'IfcWall', 'IfcPipe*', '!IfcSpace', 'IfcWall | IfcSlab', '!IfcWall|!IfcSlab', 'IfcFlow*|!IfcFlowTerminal']) {
      const side = { slots: ['x'], selector };
      assert.equal(parseViewerRuntimeConfig(config({ name: 'M', rules: [{ ...rule, a: side }] })).clash?.rules[0]?.a.selector, selector);
    }
  });

  it('keeps a side\'s slots sorted and once each', () => {
    const twice = { ...rule, a: { slots: ['slot-str', 'slot-arc', 'slot-str'], selector: '*' } };
    assert.deepEqual(parseViewerRuntimeConfig(config({ name: 'M', rules: [twice] })).clash?.rules[0]?.a.slots, ['slot-arc', 'slot-str']);
  });

  it('refuses rules it would run as something else', () => {
    refused(config({ rules: [] }), 'clash');
    refused(config({ name: 'M', rules: [rule, rule] }), 'clash.rules[1]');
    refused(config({ name: 'M', rules: [{ ...rule, tolerance: 2 }] }), 'clash.rules[0].tolerance');
    refused(config({ name: 'M', rules: [{ ...rule, tolerance: -0.001 }] }), 'clash.rules[0].tolerance');
    refused(config({ name: 'M', rules: [{ ...rule, mode: 'clearance', clearance: 0 }] }), 'clash.rules[0].clearance');
    // A clearance rule without its gap would run as a hard check; a hard rule's gap would be dropped.
    refused(config({ name: 'M', rules: [{ ...rule, mode: 'clearance', clearance: null }] }), 'clash.rules[0].clearance');
    refused(config({ name: 'M', rules: [{ ...rule, clearance: 0.05 }] }), 'clash.rules[0].clearance');
    // eslint-disable-next-line no-sparse-arrays
    refused(config({ name: 'M', rules: [{ ...rule, a: { slots: [, 'x'], selector: '*' } }] }), 'clash.rules[0].a.slots[0]');
    refused(config({ name: 'M', rules: [{ ...rule, mode: 'soft' }] }), 'clash.rules[0].mode');
    refused(config({ name: 'M', rules: [{ ...rule, severity: 'high' }] }), 'clash.rules[0].severity');
    refused(config({ name: 'M', rules: [{ ...rule, enabled: 'yes' }] }), 'clash.rules[0]');
    refused(config({ name: 'M', rules: [{ ...rule, b: undefined }] }), 'clash.rules[0].b');
    refused(config({ name: 'M', rules: [{ ...rule, a: { slots: ['x\u0000'], selector: '*' } }] }), 'clash.rules[0].a');
    refused(config({ name: 'M', rules: [{ ...rule, a: { slots: ['x'], selector: ' ' } }] }), 'clash.rules[0].a');
    for (const selector of ['IfcWall(', 'IfcWall|', 'Ifc Wall', '!', 'IfcWall|!*Slab'])
      refused(config({ name: 'M', rules: [{ ...rule, a: { slots: ['x'], selector } }] }), 'clash.rules[0].a');
    refused(config({ name: 'M', rules: Array.from({ length: MAX_HOST_CLASH_RULES + 1 }, (_, i) => ({ ...rule, id: `r${i}` })) }), 'clash');
  });
});
