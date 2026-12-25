/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Roof: photovoltaic modules on low racks, the air handling unit, the lift overrun. */
import { CORE, LEVELS, ROOF, ROOF_ELEVATION, SOUTH } from './grid.ts';
import type { Element, Model } from './model.ts';
import { bar, box, rim } from './shapes.ts';
import type { Solid } from './shapes.ts';
import { STYLES } from './styles.ts';

const Z = ROOF_ELEVATION;

function module(): Solid[] {
  const [w, l, t, tilt] = [1.722, 1.134, 0.035, (10 * Math.PI) / 180];
  const axis: [number, number, number] = [0, -Math.sin(tilt), Math.cos(tilt)];
  const y = (v: number): number => v * Math.cos(tilt);
  const z = (v: number): number => 0.12 + v * Math.sin(tilt);
  const flat = (u: number, v: number, a: number, b: number, up: number, depth: number, style: Solid['style']): Solid => ({
    kind: 'extrude', profile: { kind: 'rect', x: a, y: b }, depth, axis, x: [1, 0, 0], style,
    at: [u, y(v) - Math.sin(tilt) * up, z(v) + Math.cos(tilt) * up],
  });
  const f = 0.012;
  const solids: Solid[] = [
    flat(w / 2, l / 2, w - 2 * f, l - 2 * f, t - 0.007, 0.005, STYLES.pvGlass),
    flat(w / 2, f / 2, w, f, 0, t, STYLES.aluminium), flat(w / 2, l - f / 2, w, f, 0, t, STYLES.aluminium),
    flat(f / 2, l / 2, f, l - 2 * f, 0, t, STYLES.aluminium), flat(w - f / 2, l / 2, f, l - 2 * f, 0, t, STYLES.aluminium),
  ];
  // Cell grid: 12 by 6 half cells, drawn as thin silver gaps lying on the glass.
  for (let i = 1; i < 12; i++) solids.push(flat((w * i) / 12, l / 2, i === 6 ? 0.008 : 0.0025, l - 0.06, t - 0.0019, 0.0002, STYLES.spacer));
  for (let j = 1; j < 6; j++) solids.push(flat(w / 2, (l * j) / 6, w - 0.06, 0.0025, t - 0.0019, 0.0002, STYLES.spacer));
  for (const u of [0.3, w - 0.3]) solids.push(
    box([u - 0.02, 0, 0], [u + 0.02, l, 0.04], STYLES.aluminium), box([u - 0.02, 0.02, 0.04], [u + 0.02, 0.05, 0.12], STYLES.aluminium),
    box([u - 0.02, l - 0.08, 0.04], [u + 0.02, l - 0.05, z(l - 0.08) - 0.005], STYLES.aluminium),
  );
  return solids;
}

function photovoltaics(model: Model): void {
  const array = model.add({
    type: 'IfcElementAssembly', name: 'Roof PV array', storey: ROOF, discipline: 'services', predefined: 'USERDEFINED',
    objectType: 'Photovoltaic array', solids: [], at: [0, 0, Z], code: 'D 1|Electrical installations',
  });
  const place = (block: string, x0: number, columns: number, rows: number, y0: number): void => {
    for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
      model.add({
        type: 'IfcSolarDevice', name: `Roof PV ${block}${r + 1}.${c + 1}`, storey: ROOF, discipline: 'services', parent: array,
        predefined: 'SOLARPANEL', objectType: 'Glass-glass module 440 Wp', shape: 'pv module', solids: module(),
        at: [x0 + c * 1.742, y0 + r * 1.5, Z + 0.11],
        psets: { Pset_SolarDeviceTypeCommon: { Reference: 'PV 440' } },
        material: 'Monocrystalline silicon, glass-glass', code: 'D 1|Electrical installations',
      });
    }
  };
  place('W', -12.3, 5, 7, -5.6);
  place('E', -3.1, 4, 3, -5.6);
}

function airUnit(model: Model): void {
  const [x0, x1, y0, y1, h] = [-2.9, 2.4, -0.6, 1.6, 1.85];
  const b = 0.24;
  const solids: Solid[] = [
    box([x0 + 0.1, y0 + 0.05, 0.11], [x1 - 0.1, y0 + 0.17, b], STYLES.galvanised), box([x0 + 0.1, y1 - 0.17, 0.11], [x1 - 0.1, y1 - 0.05, b], STYLES.galvanised),
    box([x0, y0, b], [x1, y1, b + h], STYLES.unit),
    rim([x0 - 0.05, y0 - 0.05], [x1 + 0.05, y1 + 0.05], [[0, b + h - 0.03], [0.3, b + h - 0.03], [0.3, b + h + 0.03], [0, b + h + 0.01]], STYLES.unit),
    box([x0 + 0.25, y0 + 0.25, b + h], [x1 - 0.25, y1 - 0.25, b + h + 0.028], STYLES.unit),
  ];
  // Service doors along the south side: raised leaves, hinges and handles.
  for (let i = 0; i < 5; i++) {
    const x = x0 + 0.06 + i * ((x1 - x0 - 0.06) / 5);
    const w = (x1 - x0 - 0.06) / 5 - 0.06;
    solids.push(box([x, y0 - 0.02, b + 0.07], [x + w, y0, b + h - 0.09], STYLES.unit));
    solids.push(box([x + w - 0.09, y0 - 0.05, b + 0.85], [x + w - 0.06, y0 - 0.02, b + 1.05], STYLES.gasket));
    for (const z of [0.3, h - 0.35]) solids.push(box([x + 0.02, y0 - 0.035, b + z], [x + 0.05, y0 - 0.02, b + z + 0.09], STYLES.galvanised));
  }
  // Intake louvre on the west end.
  solids.push(box([x0 - 0.03, y0 + 0.2, b + 0.2], [x0, y1 - 0.2, b + h - 0.2], STYLES.gasket));
  for (let i = 0; i < 15; i++) {
    const z = b + 0.23 + i * 0.095;
    solids.push(bar([x0 - 0.055, y0 + 0.2, z + 0.03], [x0 - 0.055, y1 - 0.2, z + 0.03], { kind: 'rect', x: 0.006, y: 0.09 }, STYLES.aluminium, [0.6, 0, 0.8]));
  }
  model.add({
    type: 'IfcUnitaryEquipment', name: 'Roof Air handling unit', storey: ROOF, discipline: 'services', predefined: 'AIRHANDLER',
    objectType: 'Air handling unit with heat recovery', tag: 'LUE-01', at: [0, 0, Z], solids,
    psets: {
      Pset_UnitaryEquipmentTypeAirHandler: { Reference: 'LUE-01', AirHandlerFanCoilArrangement: 'DRAWTHROUGH', DualDeck: false },
      Pset_ManufacturerTypeInformation: { ArticleNumber: 'AHU 6400', ProductionYear: '2026' },
    },
    material: 'Sheet steel, coated', code: 'D 7|Ventilation installations',
  });
}

function overrun(model: Model): void {
  const [x0, x1, y0, y1] = [CORE.stair - CORE.wall, CORE.lift, 2.0, CORE.y1];
  model.add({
    type: 'IfcWall', name: 'Roof Lift overrun', storey: ROOF, discipline: 'structure', predefined: 'SOLIDWALL', at: [0, 0, Z],
    objectType: 'In-situ concrete head of the lift shaft',
    solids: [
      box([x0, y0, 0], [x1, y1, 1.15], STYLES.concrete),
      rim([x0 - 0.06, y0 - 0.06], [x1 + 0.06, y1 + 0.06], [[0, 1.13], [0.4, 1.13], [0.4, 1.19], [0, 1.17]], STYLES.aluminium),
      box([x0 + 0.3, y0 + 0.3, 1.15], [x1 - 0.3, y1 - 0.3, 1.185], STYLES.aluminium),
    ],
    psets: { Pset_WallCommon: { Reference: 'WA 200', FireRating: 'REI 60', LoadBearing: true, IsExternal: true } },
    material: 'Concrete C30/37', code: 'C 2|Wall construction',
  });
}

function covering(model: Model): void {
  const { east } = LEVELS[LEVELS.length - 1];
  const p = 0.21;
  model.add({
    type: 'IfcCovering', name: 'Roof Gravel', storey: ROOF, discipline: 'architecture', predefined: 'ROOFING', at: [0, 0, Z],
    objectType: 'Gravel 60 mm on membrane and insulation',
    solids: [box([-13 + p, SOUTH + p, 0.0005], [east - p, -SOUTH - p, 0.11], STYLES.gravel)],
    psets: { Pset_CoveringCommon: { Reference: 'BD 60', IsExternal: true, Finish: 'Round gravel 16/32' } },
    material: 'Gravel 16/32', code: 'F 1|Roof covering',
  });
  model.add({
    type: 'IfcCovering', name: 'Roof Parapet flashing', storey: ROOF, discipline: 'architecture', predefined: 'COPING', at: [0, 0, Z],
    objectType: 'Folded aluminium parapet flashing',
    solids: [rim([-13 + 0.01, SOUTH + 0.01], [east - 0.01, -SOUTH - 0.01],
      [[0, 0.33], [0.0015, 0.33], [0.0015, 0.4005], [0.21, 0.4005], [0.21, 0.35], [0.2115, 0.35], [0.2115, 0.402], [0, 0.41]], STYLES.bronze)],
    psets: { Pset_CoveringCommon: { Reference: 'BD 02', IsExternal: true } },
    material: 'Aluminium EN AW-6060 anodised', code: 'F 1|Roof covering',
  });
}

export function roofscape(model: Model): Element[] {
  const before = model.elements.length;
  covering(model);
  overrun(model);
  airUnit(model);
  photovoltaics(model);
  return model.elements.slice(before);
}
