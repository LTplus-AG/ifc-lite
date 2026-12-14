/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #7589: `stripScheduleEntities` walks STEP text for record boundaries, the
 * arguments of a relation and the `#N` references in a record. A PAGE
 * directive's apostrophe operand (`'Para \S\' 5'`) is string text; ending the
 * literal there lost the record framing (header included), the relation's
 * attribute split, and read `#22` inside the text as a schedule reference.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as scheduleStrip from './export-schedule-strip.js';

const { stripScheduleEntities } = scheduleStrip;

const STEP = (header: string, data: string[]): string => [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('test'),'2;1');",
  header,
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);",
  "#22=IFCTASK('real-task',#10,'Real task',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
  "#23=IFCWORKSCHEDULE('real-ws',#10,'Real',$,$,$,$,$,$,$,$,$,$,.PLANNED.);",
  ...data,
  'ENDSEC;',
  'END-ISO-10303-21;',
  '',
].join('\n');

const PLAIN_HEADER = "FILE_NAME('x','',(''),(''),'','','');";
const HEADER = "FILE_NAME('Para \\S\\' 5; DATA; #22','',(''),(''),'','','');";

test('a nest of a schedule task and a wall keeps the wall, whatever the Name literal holds (#7589)', () => {
  const out = stripScheduleEntities(STEP(HEADER, [
    "#30=IFCRELNESTS('g',#10,'Para \\S\\' 5',$,#40,(#22,#31));",
    "#40=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
  ]));
  assert.ok(out.includes("#30=IFCRELNESTS('g',#10,'Para \\S\\' 5',$,#40,(#31));"), out);
  assert.ok(!out.includes('#22='), 'the task record is stripped');
  assert.ok(out.includes("#40=IFCWALL('w',#10,'Wall'"), 'the record after the relation survives');
});

test('`#22` inside a literal is text, not a reference to the schedule task (#7589)', () => {
  const sequence = "#33=IFCRELSEQUENCE('r',#10,'Para \\S\\' #22','Art \\S\\' 7',#41,#42,$,$,.FINISH_START.);";
  const out = stripScheduleEntities(STEP(PLAIN_HEADER, [sequence]));
  assert.ok(out.includes(sequence), 'a relation that only mentions #22 in text is kept');
});

test('record framing survives a `;` after a PAGE operand, in the header and in DATA (#7589)', () => {
  const wall = "#11=IFCWALL('w',#10,'Art \\S\\' 7; #22',$,$,$,$,$,$);";
  const out = stripScheduleEntities(STEP(HEADER, [wall]));
  assert.ok(out.includes(HEADER), 'header kept verbatim');
  assert.ok(out.includes(wall), 'the wall record is kept whole');
  assert.ok(!out.includes('#22=IFCTASK'), 'the task record is still stripped');
  assert.ok(!out.includes('#23=IFCWORKSCHEDULE'), 'the schedule record is still stripped');
});

test('a comma inside a comment is not an attribute boundary: the nest keeps its non-schedule member (#7785)', () => {
  const out = stripScheduleEntities(STEP(PLAIN_HEADER, [
    "#30=IFCRELNESTS('g',#10,/* a, b */'Nest',$,#40,(#22,#31));",
    "#31=IFCWALL('w2',#10,'Wall',$,$,$,$,$,$);",
    "#40=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
  ]));
  assert.match(out, /#30=IFCRELNESTS\([^;]*#40,\(#31\)\);/);
  assert.doesNotMatch(out, /#22/);
});

test('any malformed apostrophe record refuses edited stripping while comments and escaped apostrophes in well-formed records still work (#13370)', () => {
  const refusalFor = (id: number) => new RegExp(
    `Cannot rewrite the schedule: record #${id} \\(IFCRELSEQUENCE\\) has an unescaped apostrophe, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
  );

  for (const [id, line] of [
    [33, "#33=IFCRELSEQUENCE('r',#10,'Note's /* x',$,#22,#42,$,$,.FINISH_START.);"],
    [34, "#34=IFCRELSEQUENCE('r',#10,'Note's /* x',$,#41,#42,$,$,.FINISH_START.);"],
    [33, "#33=IFCRELSEQUENCE('r',#10,'Note's x',$,#22,#42,$,$,.FINISH_START.);"],
    [34, "#34=IFCRELSEQUENCE('r',#10,'Note's x',$,#41,#42,$,$,.FINISH_START.);"],
  ] as const) {
    assert.throws(
      () => stripScheduleEntities(STEP(PLAIN_HEADER, [line])),
      refusalFor(id),
      `malformed #${id} refuses with the single unescaped-apostrophe error`,
    );
  }

  const out = stripScheduleEntities(STEP(PLAIN_HEADER, [
    "#35=IFCRELSEQUENCE('r',#10,/* #22 */'ok',$,#41,#42,$,$,.FINISH_START.);",
    "#36=IFCRELSEQUENCE('r',#10,'Note''s #22',$,#41,#42,$,$,.FINISH_START.);",
  ]));
  assert.doesNotMatch(out, /#22=/, 'task #22 must be stripped');
  assert.doesNotMatch(out, /#23=/, 'workschedule #23 must be stripped');
  assert.match(out, /#35=/, 'sequence mentioning #22 only inside a closed comment must be kept');
  assert.match(out, /#36=/, 'sequence with escaped apostrophe and #22 inside string must be kept');
});

test('hasMalformedApostrophe fails closed and referencesAnyId refuses on unclosed comments and unterminated literals (#13370 code review round 14 finding 5)', () => {
  assert.equal(typeof scheduleStrip.hasMalformedApostrophe, 'function');
  assert.equal(typeof scheduleStrip.referencesAnyId, 'function');

  assert.equal(scheduleStrip.hasMalformedApostrophe("('a', /* unclosed", 0, 17), true);
  assert.equal(scheduleStrip.hasMalformedApostrophe("('a', /* closed past end */)", 0, 18), true);
  assert.equal(scheduleStrip.hasMalformedApostrophe('(1, /* unclosed', 0, 15), true);
  assert.equal(scheduleStrip.hasMalformedApostrophe("('a', /* closed */)", 0, 19), false);

  const ids = new Set(['22']);
  assert.throws(
    () => scheduleStrip.referencesAnyId("('a', /* unclosed", ids),
    /Cannot rewrite the schedule: malformed STEP text has an unclosed comment, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./,
  );
  assert.throws(
    () => scheduleStrip.referencesAnyId("('unterminated", ids),
    /Cannot rewrite the schedule: malformed STEP text has an unterminated string literal, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./,
  );
  assert.equal(scheduleStrip.referencesAnyId("('a', /* #22 */ 'b', #41)", ids), false);
  assert.equal(scheduleStrip.referencesAnyId("('a', #22)", ids), true);
});

test('referencesAnyId omits slice-relative character offset in refusal messages (#13370)', () => {
  assert.equal(typeof scheduleStrip.referencesAnyId, 'function');
  const ids = new Set(['22']);
  assert.throws(
    () => scheduleStrip.referencesAnyId("(#1, #2, /* unclosed", ids),
    /Cannot rewrite the schedule: malformed STEP text has an unclosed comment, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./,
  );
  assert.throws(
    () => scheduleStrip.referencesAnyId("(#1, 'unterminated", ids),
    /Cannot rewrite the schedule: malformed STEP text has an unterminated string literal, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./,
  );
});
