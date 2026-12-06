/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An edited property or quantity set is written again, and the copy keeps what
 * the set said about itself: the `Description` of an IfcPropertySet and the
 * `Description` and `MethodOfMeasurement` of an IfcElementQuantity. Editing one
 * value used to turn `IFCELEMENTQUANTITY(…,'Qto_WallBaseQuantities',$,'BaseQuantities',…)`
 * into `(…,$,$,…)`, so the file no longer said how its quantities were measured.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const WALL = 8;
const OTHER_WALL = 9;

const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('f.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);
#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall A',$,$,$,$,$,$);
#9=IFCWALL('0OSuGGYUFyIf0LtE29OSuI',$,'Wall B',$,$,$,$,$,$);
#30=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('a'),$);
#31=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1M1',$,'Pset_Described','Gr\\X2\\00F6\\X0\\\\X2\\00DF\\X0\\e, with ''quote''',(#30));
#32=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M2',$,$,$,(#8),#31);
#33=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('b'),$);
#34=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1M3',$,'Pset_Plain',$,(#33));
#35=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M4',$,$,$,(#8),#34);
#36=IFCPROPERTYSINGLEVALUE('S',$,IFCLABEL('s'),$);
#37=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1M5',$,'Pset_Shared','Shared description',(#36));
#38=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M6',$,$,$,(#8,#9),#37);
#40=IFCQUANTITYLENGTH('Length',$,$,2.,$);
#41=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1M7',$,'Qto_WallBaseQuantities','Quantity text','BaseQuantities',(#40));
#42=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1M8',$,$,$,(#8),#41);
ENDSEC;
END-ISO-10303-21;`;

const TWINS = SOURCE.replace('ENDSEC;\nEND-ISO', `#50=IFCPROPERTYSINGLEVALUE('T1',$,IFCLABEL('t'),$);
#51=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1N1',$,'Pset_Twin','First',(#50));
#52=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1N2',$,$,$,(#8),#51);
#53=IFCPROPERTYSINGLEVALUE('T2',$,IFCLABEL('u'),$);
#54=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1N3',$,'Pset_Twin','Second',(#53));
#55=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1N4',$,$,$,(#8),#54);
#56=IFCQUANTITYLENGTH('Width',$,$,1.,$);
#57=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1N5',$,'Qto_Twin','First','M1',(#56));
#58=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1N6',$,$,$,(#8),#57);
#59=IFCQUANTITYLENGTH('Depth',$,$,1.,$);
#60=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1N7',$,'Qto_Twin','Second','M2',(#59));
#61=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1N8',$,$,$,(#8),#60);
ENDSEC;
END-ISO`);

const AGREEING = SOURCE.replace('ENDSEC;\nEND-ISO', `#70=IFCPROPERTYSINGLEVALUE('T1',$,IFCLABEL('t'),$);
#71=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1P1',$,'Pset_Same','Same text',(#70));
#72=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1P2',$,$,$,(#8),#71);
#73=IFCPROPERTYSINGLEVALUE('T2',$,IFCLABEL('u'),$);
#74=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1P3',$,'Pset_Same','Same text',(#73));
#75=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1P4',$,$,$,(#8),#74);
#76=IFCQUANTITYLENGTH('Width',$,$,1.,$);
#77=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1P5',$,'Qto_Same','Same text','Same method',(#76));
#78=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1P6',$,$,$,(#8),#77);
#79=IFCQUANTITYLENGTH('Depth',$,$,1.,$);
#80=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1P7',$,'Qto_Same','Same text','Same method',(#79));
#81=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1P8',$,$,$,(#8),#80);
ENDSEC;
END-ISO`);

async function exportEdited(edit: (view: MutablePropertyView) => void, source = SOURCE): Promise<string> {
  const store: IfcDataStore = await new IfcParser().parseColumnar(
    new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id: number) => extractPropertiesOnDemand(store, id));
  edit(view);
  const { content } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
  return new TextDecoder().decode(content);
}

const record = (text: string, type: string, name: string): string => {
  const line = text.split('\n').find((l) => l.toUpperCase().includes(`${type}(`) && l.includes(`'${name}'`));
  if (!line) throw new Error(`no ${type} named ${name} in the export`);
  return line;
};

describe('an edited set keeps its Description and MethodOfMeasurement', () => {
  it('property set: the source Description survives an edited member, escapes intact', async () => {
    const text = await exportEdited((v) => v.setProperty(WALL, 'Pset_Described', 'A', 'changed', PropertyValueType.Label));
    expect(text).toContain("IFCLABEL('changed')");
    expect(record(text, 'IFCPROPERTYSET', 'Pset_Described')).toContain("'Pset_Described','Gr\\X2\\00F6\\X0\\\\X2\\00DF\\X0\\e, with ''quote''',(");
  });

  it('quantity set: Description and MethodOfMeasurement survive an edited quantity', async () => {
    const text = await exportEdited((v) => v.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Length', 4.5, QuantityType.Length));
    expect(text).toContain('4.5');
    expect(record(text, 'IFCELEMENTQUANTITY', 'Qto_WallBaseQuantities')).toContain("'Qto_WallBaseQuantities','Quantity text','BaseQuantities',(");
  });

  it('a shared set copied on write for one element keeps its Description', async () => {
    const text = await exportEdited((v) => v.setProperty(OTHER_WALL, 'Pset_Shared', 'S', 'mine', PropertyValueType.Label));
    expect(text.split('\n').filter((l) => l.includes("'Pset_Shared','Shared description',("))).toHaveLength(2);
  });

  it('controls: a set with no Description stays without one, an unedited set is untouched, a created set has none', async () => {
    const text = await exportEdited((v) => {
      v.setProperty(WALL, 'Pset_Plain', 'B', 'x', PropertyValueType.Label);
      v.createPropertySet(WALL, 'Pset_Created', [{ name: 'N', value: 'n', type: PropertyValueType.Label }]);
    });
    expect(record(text, 'IFCPROPERTYSET', 'Pset_Plain')).toContain("'Pset_Plain',$,(");
    expect(record(text, 'IFCPROPERTYSET', 'Pset_Created')).toContain("'Pset_Created',$,(");
    expect(record(text, 'IFCPROPERTYSET', 'Pset_Described')).toContain("#31=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1M1'");
    expect(record(text, 'IFCELEMENTQUANTITY', 'Qto_WallBaseQuantities')).toContain("'Quantity text','BaseQuantities'");
  });

  it('two source sets of one name say different things, so the regenerated set claims neither', async () => {
    const text = await exportEdited((v) => {
      v.setProperty(WALL, 'Pset_Twin', 'T1', 'x', PropertyValueType.Label);
      v.setQuantity(WALL, 'Qto_Twin', 'Width', 3, QuantityType.Length);
    }, TWINS);
    expect(record(text, 'IFCPROPERTYSET', 'Pset_Twin')).toContain("'Pset_Twin',$,(");
    expect(record(text, 'IFCELEMENTQUANTITY', 'Qto_Twin')).toContain("'Qto_Twin',$,$,(");
  });

  it('two source quantity sets with the same Description but different MethodOfMeasurement claim neither (#12512)', async () => {
    const methodConflict = SOURCE.replace('ENDSEC;\nEND-ISO', `#82=IFCQUANTITYLENGTH('Width',$,$,1.,$);
#83=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1R1',$,'Qto_MethodDiff','Same desc','MethodA',(#82));
#84=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1R2',$,$,$,(#8),#83);
#85=IFCQUANTITYLENGTH('Depth',$,$,1.,$);
#86=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1R3',$,'Qto_MethodDiff','Same desc','MethodB',(#85));
#87=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1R4',$,$,$,(#8),#86);
ENDSEC;
END-ISO`);
    const text = await exportEdited((v) => {
      v.setQuantity(WALL, 'Qto_MethodDiff', 'Width', 3, QuantityType.Length);
    }, methodConflict);
    expect(record(text, 'IFCELEMENTQUANTITY', 'Qto_MethodDiff')).toContain("'Qto_MethodDiff',$,$,(");
  });

  it('two source sets of one name that say the same thing keep it on the regenerated set', async () => {
    const text = await exportEdited((v) => {
      v.setProperty(WALL, 'Pset_Same', 'T1', 'x', PropertyValueType.Label);
      v.setQuantity(WALL, 'Qto_Same', 'Width', 3, QuantityType.Length);
    }, AGREEING);
    expect(record(text, 'IFCPROPERTYSET', 'Pset_Same')).toContain("'Pset_Same','Same text',(");
    expect(record(text, 'IFCELEMENTQUANTITY', 'Qto_Same')).toContain("'Qto_Same','Same text','Same method',(");
  });

  it('a Description the session cleared or rewrote on the set is the one kept, not the source\'s', async () => {
    const cleared = await exportEdited((v) => {
      v.setAttribute(31, 'Description', '');
      v.setProperty(WALL, 'Pset_Described', 'A', 'changed', PropertyValueType.Label);
    });
    expect(record(cleared, 'IFCPROPERTYSET', 'Pset_Described')).toContain("'Pset_Described','',(");
    const rewritten = await exportEdited((v) => {
      v.setAttribute(31, 'Description', 'Rewritten');
      v.setProperty(WALL, 'Pset_Described', 'A', 'changed', PropertyValueType.Label);
    });
    expect(record(rewritten, 'IFCPROPERTYSET', 'Pset_Described')).toContain("'Pset_Described','Rewritten',(");
    const method = await exportEdited((v) => {
      v.setAttribute(41, 'MethodOfMeasurement', 'Measured');
      v.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Length', 4.5, QuantityType.Length);
    });
    expect(record(method, 'IFCELEMENTQUANTITY', 'Qto_WallBaseQuantities')).toContain("'Quantity text','Measured',(");
  });

  it('a Description or MethodOfMeasurement edited by position is the one kept too (#12512)', async () => {
    const text = await exportEdited((v) => {
      v.setPositionalAttribute(31, 3, 'By index');
      v.setProperty(WALL, 'Pset_Described', 'A', 'changed', PropertyValueType.Label);
      v.setPositionalAttribute(41, 4, 'Indexed');
      v.setQuantity(WALL, 'Qto_WallBaseQuantities', 'Length', 4.5, QuantityType.Length);
    });
    expect(record(text, 'IFCPROPERTYSET', 'Pset_Described')).toContain("'Pset_Described','By index',(");
    expect(record(text, 'IFCELEMENTQUANTITY', 'Qto_WallBaseQuantities')).toContain("'Quantity text','Indexed',(");
    const cleared = await exportEdited((v) => {
      v.setPositionalAttribute(31, 3, null);
      v.setProperty(WALL, 'Pset_Described', 'A', 'changed', PropertyValueType.Label);
    });
    expect(record(cleared, 'IFCPROPERTYSET', 'Pset_Described')).toContain("'Pset_Described',$,(");
  });

  it('a property set or quantity set with an empty-string name keeps its Description and MethodOfMeasurement (#12512)', async () => {
    const emptyNamed = SOURCE.replace('ENDSEC;\nEND-ISO', `#90=IFCPROPERTYSINGLEVALUE('E',$,IFCLABEL('old'),$);
#91=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1Q1',$,'','Empty-name pset desc',(#90));
#92=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1Q2',$,$,$,(#8),#91);
#93=IFCQUANTITYLENGTH('Span',$,$,1.,$);
#94=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1Q3',$,'','Empty-name qset desc','Empty-name method',(#93));
#95=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1Q4',$,$,$,(#8),#94);
ENDSEC;
END-ISO`);
    const text = await exportEdited((v) => {
      v.setProperty(WALL, '', 'E', 'new', PropertyValueType.Label);
      v.setQuantity(WALL, '', 'Span', 2.5, QuantityType.Length);
    }, emptyNamed);
    const lines = text.split('\n');
    const memberOf = (setLine: string): string => {
      const ref = /\((#\d+)\)\);\s*$/.exec(setLine)?.[1];
      if (!ref) throw new Error(`no member ref in ${setLine}`);
      const member = lines.find((l) => l.startsWith(`${ref}=`));
      if (!member) throw new Error(`missing member ${ref}`);
      return member;
    };
    const psets = lines.filter((l) => l.includes('IFCPROPERTYSET(') && l.includes(",'',"));
    expect(psets).toHaveLength(1);
    expect(psets[0]).not.toMatch(/^#91=/);
    expect(psets[0]).toContain(",'','Empty-name pset desc',(");
    expect(memberOf(psets[0])).toContain("IFCPROPERTYSINGLEVALUE('E',$,IFCLABEL('new'),$)");
    const qsets = lines.filter((l) => l.includes('IFCELEMENTQUANTITY(') && l.includes(",'',"));
    expect(qsets).toHaveLength(1);
    expect(qsets[0]).not.toMatch(/^#94=/);
    expect(qsets[0]).toContain(",'','Empty-name qset desc','Empty-name method',(");
    expect(memberOf(qsets[0])).toContain("IFCQUANTITYLENGTH('Span',$,$,2.5,$)");
  });

  it('a type-owned property set with an empty-string name replaces and deletes cleanly without dangling refs (#12512)', async () => {
    const WALL_TYPE = 100;
    const withType = SOURCE.replace('ENDSEC;\nEND-ISO', `#101=IFCPROPERTYSINGLEVALUE('T',$,IFCLABEL('old'),$);
#102=IFCPROPERTYSET('0x8Q_7Can5hOwBoiPhy1S1',$,'','Type empty-name desc',(#101));
#100=IFCWALLTYPE('0x8Q_7Can5hOwBoiPhy1S2',$,'WallType',$,$,(#102),$,$,$,.STANDARD.);
ENDSEC;
END-ISO`);
    const replaced = await exportEdited((v) => {
      v.setProperty(WALL_TYPE, '', 'T', 'updated', PropertyValueType.Label);
    }, withType);
    const replacedLines = replaced.split('\n');
    const psets = replacedLines.filter((l) => l.includes('IFCPROPERTYSET(') && l.includes(",'',"));
    expect(psets).toHaveLength(1);
    const newSetId = /^#(\d+)=/.exec(psets[0])?.[1];
    expect(newSetId).toBeDefined();
    expect(newSetId).not.toBe('102');
    expect(replacedLines.some((l) => l.startsWith('#102='))).toBe(false);
    expect(psets[0]).toContain(",'','Type empty-name desc',(");
    const typeLine = replacedLines.find((l) => l.startsWith('#100=IFCWALLTYPE('));
    expect(typeLine).toContain(`(#${newSetId})`);
    expect(typeLine).not.toContain('#102');
    const memberRef = /\((#\d+)\)\);\s*$/.exec(psets[0])?.[1];
    expect(replacedLines.find((l) => l.startsWith(`${memberRef}=`))).toContain("IFCPROPERTYSINGLEVALUE('T',$,IFCLABEL('updated'),$)");

    const deleted = await exportEdited((v) => {
      v.deletePropertySet(WALL_TYPE, '');
    }, withType);
    const deletedLines = deleted.split('\n');
    expect(deletedLines.some((l) => l.startsWith('#102='))).toBe(false);
    const deletedTypeLine = deletedLines.find((l) => l.startsWith('#100=IFCWALLTYPE('));
    expect(deletedTypeLine).not.toContain('#102');
    expect(deletedTypeLine).toContain("'WallType',$,$,$,$,$,$,.STANDARD.");
  });

  it('editing a scalar in an empty-named occurrence quantity set preserves untouched IfcPhysicalComplexQuantity siblings (#12512)', async () => {
    const withComplex = SOURCE.replace('ENDSEC;\nEND-ISO', `#93=IFCQUANTITYLENGTH('Span',$,$,1.,$);
#97=IFCQUANTITYLENGTH('Sub',$,$,0.5,$);
#96=IFCPHYSICALCOMPLEXQUANTITY('Assembly',$,(#93,#97),'Complex',$,$);
#94=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1T1',$,'','Complex qset desc','Complex method',(#93,#96));
#95=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1T2',$,$,$,(#8),#94);
ENDSEC;
END-ISO`);
    const text = await exportEdited((v) => {
      v.setQuantity(WALL, '', 'Span', 2.5, QuantityType.Length);
    }, withComplex);
    const lines = text.split('\n');
    const qsets = lines.filter((l) => l.includes('IFCELEMENTQUANTITY(') && l.includes(",'',"));
    expect(qsets).toHaveLength(1);
    expect(qsets[0]).not.toMatch(/^#94=/);
    expect(lines.some((l) => l.startsWith('#94='))).toBe(false);
    expect(qsets[0]).toContain(",'','Complex qset desc','Complex method',(");
    const refs = /\((#\d+(?:,#\d+)*)\)\);\s*$/.exec(qsets[0])?.[1].split(',') ?? [];
    expect(refs).toHaveLength(2);
    expect(refs).toContain('#96');
    const scalarRef = refs.find((r) => r !== '#96');
    expect(lines.find((l) => l.startsWith(`${scalarRef}=`))).toContain("IFCQUANTITYLENGTH('Span',$,$,2.5,$)");
    expect(lines.find((l) => l.startsWith('#96='))).toContain("IFCPHYSICALCOMPLEXQUANTITY('Assembly',$,(#93,#97),'Complex',$,$)");
    expect(lines.find((l) => l.startsWith('#93='))).toContain("IFCQUANTITYLENGTH('Span',$,$,1.,$)");
    expect(lines.find((l) => l.startsWith('#97='))).toContain("IFCQUANTITYLENGTH('Sub',$,$,0.5,$)");

    // Editing a scalar with the same name as the complex sibling does not emit duplicate names (`UniqueQuantityNames`).
    const collided = await exportEdited((v) => {
      v.setQuantity(WALL, '', 'Assembly', 9.5, QuantityType.Length);
    }, withComplex);
    const collidedLines = collided.split('\n');
    const collidedSet = collidedLines.find((l) => l.includes('IFCELEMENTQUANTITY(') && l.includes(",'',"))!;
    const collidedRefs = /\((#\d+(?:,#\d+)*)\)\);\s*$/.exec(collidedSet)?.[1].split(',') ?? [];
    expect(collidedRefs).not.toContain('#96');
    const assemblyMembers = collidedRefs
      .map((r) => collidedLines.find((l) => l.startsWith(`${r}=`)) ?? '')
      .filter((l) => l.includes("'Assembly'"));
    expect(assemblyMembers).toHaveLength(1);
    expect(assemblyMembers[0]).toContain("IFCQUANTITYLENGTH('Assembly',$,$,9.5,$)");
  });
});
