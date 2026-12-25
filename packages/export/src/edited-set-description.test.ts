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

/** Description and MethodOfMeasurement of every quantity set `name`. */
const quantitySets = (text: string, name: string): string[] =>
  [...text.matchAll(new RegExp(`IFCELEMENTQUANTITY\\([^,]*,\\$,'${name}',([^,]*,[^,]*),`, 'g'))].map((match) => match[1]).sort();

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

  it('two source property sets of one name say different things, so the regenerated set claims neither; quantity sets each keep their own (#15056)', async () => {
    const text = await exportEdited((v) => {
      v.setProperty(WALL, 'Pset_Twin', 'T1', 'x', PropertyValueType.Label);
      v.setQuantity(WALL, 'Qto_Twin', 'Width', 3, QuantityType.Length);
    }, TWINS);
    expect(record(text, 'IFCPROPERTYSET', 'Pset_Twin')).toContain("'Pset_Twin',$,(");
    expect(quantitySets(text, 'Qto_Twin')).toEqual(["'First','M1'", "'Second','M2'"]);
  });

  it('two source quantity sets with the same Description but different MethodOfMeasurement keep their own, and claim none when nothing tells them apart (#12512, #15056)', async () => {
    const methodConflict = SOURCE.replace('ENDSEC;\nEND-ISO', `#82=IFCQUANTITYLENGTH('Width',$,$,1.,$);
#83=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1R1',$,'Qto_MethodDiff','Same desc','MethodA',(#82));
#84=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1R2',$,$,$,(#8),#83);
#85=IFCQUANTITYLENGTH('Depth',$,$,1.,$);
#86=IFCELEMENTQUANTITY('0x8Q_7Can5hOwBoiPhy1R3',$,'Qto_MethodDiff','Same desc','MethodB',(#85));
#87=IFCRELDEFINESBYPROPERTIES('0x8Q_7Can5hOwBoiPhy1R4',$,$,$,(#8),#86);
ENDSEC;
END-ISO`);
    const edit = (v: MutablePropertyView) => { v.setQuantity(WALL, 'Qto_MethodDiff', 'Width', 3, QuantityType.Length); };
    expect(quantitySets(await exportEdited(edit, methodConflict), 'Qto_MethodDiff')).toEqual(["'Same desc','MethodA'", "'Same desc','MethodB'"]);
    // A caller's own base without GlobalIds does not say which set is which.
    const unnamed = await exportEdited((v) => {
      const quantity = (name: string) => ({ name: 'Qto_MethodDiff', quantities: [{ name, type: QuantityType.Length, value: 1 }] });
      v.setQuantityExtractor((id) => (id === WALL ? [quantity('Width'), quantity('Depth')] : []));
      edit(v);
    }, methodConflict);
    expect(quantitySets(unnamed, 'Qto_MethodDiff')).toEqual(['$,$', '$,$']);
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
});
