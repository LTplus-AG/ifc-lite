/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Five IFC2X3 record types of schedules and orders lose data in a later
 * version, first of all the dates of tasks (IfcScheduleTimeControl). The export
 * must say what is missing. Rust twin: `schema_unrepresented_tests.rs`.
 */
import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { StepExporter } from './step-exporter.js';
import { MergedExporter } from './merged-exporter.js';

const time = (id: number) => `#${id}=IFCSCHEDULETIMECONTROL('0GUID000000000000000${id}',$,$,$,$,$,$,$,#12,$,$,$,#12,345600.,$,$,$,$,.F.,$,$,$,$);`;
const FILE = `ISO-10303-21;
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
${time(25)}
${time(28)}
#26=IFCRELASSIGNSTASKS('0GUID00000000000000026',$,$,$,(#21),$,#22,#25);
#27=IFCRELASSIGNSTASKS('0GUID00000000000000027',$,$,$,(#21),$,#22,#28);
#30=IFCMOVE('0GUID00000000000000030',$,'Move',$,$,'T2',$,$,.F.,$,#40,#40,('Lamp'));
#31=IFCORDERACTION('0GUID00000000000000031',$,'Order',$,$,'T3',$,$,.F.,$,'A1');
#32=IFCTIMESERIESSCHEDULE('0GUID00000000000000032',$,'Series',$,$,$,.ANNUAL.,#41);
#33=IFCPROJECTORDERRECORD('0GUID00000000000000033',$,'Record',$,$,(#43),.WORK.);
#40=IFCBUILDING('0GUID00000000000000040',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#41=IFCREGULARTIMESERIES('S',$,#12,#12,.CONTINUOUS.,.MEASURED.,$,$,1.,(#42));
#42=IFCTIMESERIESVALUE((IFCREAL(1.)));
#43=IFCRELASSIGNSTOPROJECTORDER('0GUID00000000000000043',$,$,$,(#40),$,#44);
#44=IFCPROJECTORDER('0GUID00000000000000044',$,'Order',$,$,'ID',.WORKORDER.,$);
ENDSEC;
END-ISO-10303-21;
`;
const LOSSES = [
  '2 IfcScheduleTimeControl record(s) were not converted: the dates, durations and progress of their tasks are missing from the exported file.',
  '1 IfcMove record(s) were written as IfcTask: the places they move from and to and their punch lists are missing from the exported file.',
  '1 IfcOrderAction record(s) were written as IfcTask: their action IDs are missing from the exported file.',
  '1 IfcTimeSeriesSchedule record(s) were not converted: their dates, their type and the link to their time series are missing from the exported file.',
  '1 IfcProjectOrderRecord record(s) were not converted: their type and the list of their orders are missing from the exported file.',
];
const about = (warnings: string[]) => warnings.filter((w) => w.includes('missing from the exported file'));
const parse = () => new IfcParser().parseColumnar(new TextEncoder().encode(FILE).buffer as ArrayBuffer);

describe('IFC2X3 schedule and order records in a later version', () => {
  for (const [schema, warnings] of [['IFC4', LOSSES], ['IFC4X3', LOSSES], ['IFC2X3', []], ['IFC5', []]] as const) {
    it(`${warnings.length ? 'names the loss' : 'says nothing'} in an export to ${schema}`, async () => {
      const result = await new StepExporter(await parse()).exportAsync({ schema });
      expect(about(result.stats.warnings)).toEqual(warnings);
      expect(result.stats.warnings.slice(0, warnings.length), 'before the messages about single records').toEqual(warnings);
    });

    it(`${warnings.length ? 'names the loss' : 'says nothing'} in a merged export to ${schema}`, async () => {
      const result = await new MergedExporter([{ id: 'a', name: 'a', dataStore: await parse() }]).exportAsync({ schema, projectStrategy: 'keep-first' });
      expect(about(result.stats.warnings ?? [])).toEqual(warnings);
    });
  }
});
