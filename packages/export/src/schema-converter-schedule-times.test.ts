/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Five IFC2X3 record types of schedules and orders lose data in a later
 * version, first of all the dates of tasks (IfcScheduleTimeControl). The export
 * must name only populated fields that are actually missing (#11326).
 * Rust twin: `schema_schedule_times_tests.rs`.
 */
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const wrap = (data: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);
#10=IFCCALENDARDATE(8,1,2024);
#11=IFCLOCALTIME(8,0,0.,$,$);
#12=IFCDATEANDTIME(#10,#11);
#21=IFCTASK('0GUID00000000000000021',$,'Pour',$,$,'T1',$,$,.F.,$);
#22=IFCWORKSCHEDULE('0GUID00000000000000022',$,'Plan',$,$,'S1',#12,$,$,$,$,#12,$,.PLANNED.,$);
#40=IFCBUILDING('0GUID00000000000000040',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#41=IFCREGULARTIMESERIES('S',$,#12,#12,.CONTINUOUS.,.MEASURED.,$,$,1.,(#42));
#42=IFCTIMESERIESVALUE((IFCREAL(1.)));
#43=IFCRELASSIGNSTOPROJECTORDER('0GUID00000000000000043',$,$,$,(#40),$,#44);
#44=IFCPROJECTORDER('0GUID00000000000000044',$,'Order',$,$,'ID',.WORKORDER.,$);
${data}
ENDSEC;
END-ISO-10303-21;
`;

const FULL = wrap(`
#25=IFCSCHEDULETIMECONTROL('0GUID00000000000000025',$,$,$,$,$,$,$,#12,$,$,$,#12,345600.,$,$,$,$,.F.,$,$,$,0.5);
#28=IFCSCHEDULETIMECONTROL('0GUID00000000000000028',$,$,$,$,$,$,$,#12,$,$,$,#12,345600.,$,$,$,$,.F.,$,$,$,$);
#26=IFCRELASSIGNSTASKS('0GUID00000000000000026',$,$,$,(#21),$,#22,#25);
#27=IFCRELASSIGNSTASKS('0GUID00000000000000027',$,$,$,(#21),$,#22,#28);
#30=IFCMOVE('0GUID00000000000000030',$,'Move',$,$,'T2',$,$,.F.,$,#40,#40,('Lamp'));
#31=IFCORDERACTION('0GUID00000000000000031',$,'Order',$,$,'T3',$,$,.F.,$,'A1');
#32=IFCTIMESERIESSCHEDULE('0GUID00000000000000032',$,'Series',$,$,(#12),.ANNUAL.,#41);
#33=IFCPROJECTORDERRECORD('0GUID00000000000000033',$,'Record',$,$,(#43),.WORK.);
`);

const LOSSES = [
  '2 IfcScheduleTimeControl record(s) were not converted: the dates, durations, criticality and progress of their tasks are missing from the exported file.',
  '1 IfcMove record(s) were written as IfcTask: the places they move from and to and their punch lists are missing from the exported file.',
  '1 IfcOrderAction record(s) were written as IfcTask: their action IDs are missing from the exported file.',
  '1 IfcTimeSeriesSchedule record(s) were not converted: their dates, their type and the link to their time series are missing from the exported file.',
  '1 IfcProjectOrderRecord record(s) were not converted: their type and the list of their orders are missing from the exported file.',
];

const about = (warnings: string[]) => warnings.filter((w) => w.includes('missing from the exported file'));
const parse = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);

describe('IFC2X3 schedule and order records in a later version', () => {
  for (const [schema, warnings] of [['IFC4', LOSSES], ['IFC4X3', LOSSES], ['IFC2X3', []], ['IFC5', []]] as const) {
    it(`${warnings.length ? 'names the loss' : 'says nothing'} in an export to ${schema}`, async () => {
      const result = await new StepExporter(await parse(FULL)).exportAsync({ schema });
      expect(about(result.stats.warnings)).toEqual(warnings);
      expect(result.stats.warnings.slice(0, warnings.length), 'before the messages about single records').toEqual(warnings);
    });

    it(`${warnings.length ? 'names the loss' : 'says nothing'} in a merged export to ${schema}`, async () => {
      const result = await new MergedExporter([{ id: 'a', name: 'a', dataStore: await parse(FULL) }]).exportAsync({ schema, projectStrategy: 'keep-first' });
      expect(about(result.stats.warnings ?? [])).toEqual(warnings);
    });
  }

  it('emits no false loss warnings when all own optional slots are unset', async () => {
    const empty = wrap(`
#25=IFCSCHEDULETIMECONTROL('0GUID00000000000000025',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);
#30=IFCMOVE('0GUID00000000000000030',$,'Move',$,$,'T2',$,$,.F.,$,$,$,$);
#31=IFCORDERACTION('0GUID00000000000000031',$,'Order',$,$,'T3',$,$,.F.,$,$);
#32=IFCTIMESERIESSCHEDULE('0GUID00000000000000032',$,'Series',$,$,$,$,$);
#33=IFCPROJECTORDERRECORD('0GUID00000000000000033',$,'Record',$,$,$,$);
`);
    for (const schema of ['IFC4', 'IFC4X3'] as const) {
      const single = await new StepExporter(await parse(empty)).exportAsync({ schema });
      const merged = await new MergedExporter([{ id: 'a', name: 'a', dataStore: await parse(empty) }]).exportAsync({ schema, projectStrategy: 'keep-first' });
      expect(about(single.stats.warnings)).toEqual([]);
      expect(about(merged.stats.warnings ?? [])).toEqual([]);
    }
  });

  it('names only the populated attribute groups for partly set records (including IsCritical)', async () => {
    const partial = wrap(`
#25=IFCSCHEDULETIMECONTROL('0GUID00000000000000025',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,.T.,$,$,$,$);
#28=IFCSCHEDULETIMECONTROL('0GUID00000000000000028',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);
#30=IFCMOVE('0GUID00000000000000030',$,'Move',$,$,'T2',$,$,.F.,$,#40,#40,$);
#32=IFCTIMESERIESSCHEDULE('0GUID00000000000000032',$,'Series',$,$,$,.ANNUAL.,#41);
#33=IFCPROJECTORDERRECORD('0GUID00000000000000033',$,'Record',$,$,(#43),$);
`);
    const expected = [
      '1 IfcScheduleTimeControl record(s) were not converted: the criticality of their tasks is missing from the exported file.',
      '1 IfcMove record(s) were written as IfcTask: the places they move from and to are missing from the exported file.',
      '1 IfcTimeSeriesSchedule record(s) were not converted: their type and the link to their time series are missing from the exported file.',
      '1 IfcProjectOrderRecord record(s) were not converted: the list of their orders is missing from the exported file.',
    ];
    for (const schema of ['IFC4', 'IFC4X3'] as const) {
      const single = await new StepExporter(await parse(partial)).exportAsync({ schema });
      const merged = await new MergedExporter([{ id: 'a', name: 'a', dataStore: await parse(partial) }]).exportAsync({ schema, projectStrategy: 'keep-first' });
      expect(about(single.stats.warnings)).toEqual(expected);
      expect(about(merged.stats.warnings ?? [])).toEqual(expected);
    }
  });
});
