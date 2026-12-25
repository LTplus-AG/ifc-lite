/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Suspended services: air, sprinklers, power and light, on the same routes in every storey, above the transfer beam of OG2. */
import { CLEAR, CORE, LEVELS, ROOF, ROOF_ELEVATION } from './grid.ts';
import type { Level } from './grid.ts';
import { lathe, spiralDuct } from './fasteners.ts';
import type { ElementSpec, Model } from './model.ts';
import { bar, box, rim, rod } from './shapes.ts';
import type { Solid } from './shapes.ts';
import type { Vec3 } from './step.ts';
import { STYLES } from './styles.ts';
import type { Style } from './styles.ts';

const SUPPLY = 'Supply air|VENTILATION';
const RETURN = 'Return air|EXHAUST';
const FIRE = 'Sprinklers|FIREPROTECTION';
const POWER = 'Power and data|ELECTRICAL';
const LIGHT = 'Lighting|LIGHTING';
const AIR_CODE = 'D 7|Ventilation installations';
const FIRE_CODE = 'D 4|Fire protection installations';
const POWER_CODE = 'D 1|Electrical installations';

/** Heights above the storey: air under the soffit, pipes and trays right below it, clear of the beam at 2.8. */
const AIR = 2.95;
const PIPE = 2.788;
const ROD: Style = STYLES.galvanised;

class Route {
  private readonly counts = new Map<string, number>();

  constructor(private readonly model: Model, private readonly level: Level) {}

  add(kind: string, spec: Omit<ElementSpec, 'name' | 'storey' | 'discipline'>): void {
    const n = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, n);
    this.model.add({ ...spec, name: `${this.level.name} ${kind} ${n}`, storey: this.level.name, discipline: 'services' });
  }

  private place(from: Vec3, to: Vec3): { at: Vec3; x: Vec3; length: number } {
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const length = Math.hypot(dx, dy);
    return { at: [from[0], from[1], from[2] + this.level.elevation], x: [dx / length, dy / length, 0], length };
  }

  /** Rectangular sheet duct in lengths of 1.5 m with slide-on flanges and hangers. */
  sheet(kind: string, from: Vec3, to: Vec3, w: number, h: number, supply: boolean): void {
    const { at, x, length } = this.place(from, to);
    const pieces = Math.ceil(length / 1.5 - 1e-6);
    const l = length / pieces;
    const style = supply ? STYLES.duct : STYLES.ductReturn;
    for (let i = 0; i < pieces; i++) {
      const [a, b] = [w / 2, h / 2];
      const solids: Solid[] = [box([0, -a, -b], [l, a, b], style)];
      for (const u of [0, l - 0.012]) {
        const f = 0.022;
        solids.push(
          box([u, -a - f, b], [u + 0.012, a + f, b + f], ROD), box([u, -a - f, -b - f], [u + 0.012, a + f, -b], ROD),
          box([u, -a - f, -b], [u + 0.012, -a, b], ROD), box([u, a, -b], [u + 0.012, a + f, b], ROD),
        );
      }
      // Beads pressed into the sheet stiffen it between the flanges.
      for (let k = 1; k < 5; k++) solids.push(box([(l * k) / 5 - 0.004, -a - 0.002, -b - 0.002], [(l * k) / 5 + 0.004, a + 0.002, b + 0.002], style));
      if (l > 0.8) {
        solids.push(box([l / 2 - 0.02, -a - 0.09, -b - 0.041], [l / 2 + 0.02, a + 0.09, -b - 0.002], ROD));
        for (const s of [-1, 1]) solids.push(rod([l / 2, s * (a + 0.06), -b - 0.05], CLEAR - from[2] + b + 0.05, 0.004, ROD));
      }
      this.add(kind, {
        type: 'IfcDuctSegment', predefined: 'RIGIDSEGMENT', objectType: `Rectangular duct ${w * 1000} x ${h * 1000}`,
        at: [at[0] + x[0] * l * i, at[1] + x[1] * l * i, at[2]], x, shape: `duct ${supply} ${w} ${h} ${l.toFixed(3)} ${from[2]}`, solids,
        psets: { Pset_DuctSegmentTypeCommon: {
          Reference: `${supply ? 'ZUL' : 'ABL'} ${w * 1000}x${h * 1000}`, NominalDiameterOrWidth: { value: w, type: 'IfcPositiveLengthMeasure' },
          NominalHeight: { value: h, type: 'IfcPositiveLengthMeasure' }, Length: { value: Number(l.toFixed(3)), type: 'IfcPositiveLengthMeasure' },
        } },
        quantities: { Qto_DuctSegmentBaseQuantities: {
          Length: { value: l, kind: 'IfcQuantityLength' }, GrossCrossSectionArea: { value: w * h, kind: 'IfcQuantityArea' },
          OuterSurfaceArea: { value: 2 * (w + h) * l, kind: 'IfcQuantityArea' },
        } },
        system: supply ? SUPPLY : RETURN, material: 'Steel sheet, galvanised', code: AIR_CODE,
      });
    }
  }

  /** Spiral duct with its lock seam, one saddle, and a round diffuser hanging from its far end. */
  spiral(from: Vec3, to: Vec3, r: number): void {
    const { at, x, length } = this.place(from, to);
    const solids: Solid[] = [spiralDuct(r, length, 0.2, STYLES.duct)];
    for (const u of [0.02, length - 0.06]) solids.push(bar([u, 0, 0], [u + 0.04, 0, 0], { kind: 'circle', r: r + 0.004 }, ROD));
    for (const u of [length * 0.3, length * 0.75]) solids.push(
      bar([u, 0, 0], [u + 0.025, 0, 0], { kind: 'circle', r: r + 0.0035 }, ROD),
      rod([u + 0.0125, 0, r], CLEAR - from[2] - r, 0.004, ROD),
    );
    this.add('Duct branch', {
      type: 'IfcDuctSegment', predefined: 'RIGIDSEGMENT', objectType: `Spiral duct dia. ${r * 2000}`, at, x, shape: `spiral ${r} ${length.toFixed(3)} ${from[2]}`, solids,
      psets: { Pset_DuctSegmentTypeCommon: {
        Reference: `ZUL ${r * 2000}`, NominalDiameterOrWidth: { value: r * 2, type: 'IfcPositiveLengthMeasure' }, Length: { value: Number(length.toFixed(3)), type: 'IfcPositiveLengthMeasure' },
      } },
      quantities: { Qto_DuctSegmentBaseQuantities: {
        Length: { value: length, kind: 'IfcQuantityLength' }, OuterSurfaceArea: { value: 2 * Math.PI * r * length, kind: 'IfcQuantityArea' },
      } },
      system: SUPPLY, material: 'Steel sheet, galvanised', code: AIR_CODE,
    });
    const end: Vec3 = [at[0] + x[0] * (length - r * 1.3), at[1] + x[1] * (length - r * 1.3), at[2] - r];
    this.add('Diffuser', {
      type: 'IfcAirTerminal', predefined: 'DIFFUSER', objectType: 'Round ceiling diffuser dia. 250', at: end, shape: `diffuser ${r}`,
      solids: [lathe([[0, -0.1], [0.05, -0.1], [0.055, -0.095], [0.03, -0.085], [0.03, -0.08], [0.09, -0.088], [0.095, -0.082], [0.07, -0.07], [0.07, -0.066], [0.125, -0.07],
        [0.13, -0.062], [r * 0.85, -0.02], [r * 0.85, 0.02], [0, 0.02]], 24, STYLES.unit)],
      psets: { Pset_AirTerminalTypeCommon: { Reference: 'LD 250', Shape: 'ROUND', FlowPattern: 'RADIAL' } },
      system: SUPPLY, material: 'Steel sheet, coated', code: AIR_CODE,
    });
  }

  pipe(from: Vec3, to: Vec3, r: number, dn: number): void {
    const { at, x, length } = this.place(from, to);
    const solids: Solid[] = [bar([0, 0, 0], [length, 0, 0], { kind: 'circle', r }, STYLES.sprinkler)];
    for (let u = 0.35; u < length; u += 2.1) {
      solids.push(bar([u, 0, 0], [u + 0.02, 0, 0], { kind: 'circle', r: r + 0.003 }, ROD));
      solids.push(rod([u + 0.01, 0, r], CLEAR - from[2] - r, 0.004, ROD));
    }
    // Grooved couplings every 3 m.
    for (let u = 1.5; u < length - 0.1; u += 3) solids.push(bar([u, 0, 0], [u + 0.045, 0, 0], { kind: 'circle', r: r + 0.009 }, STYLES.sprinkler));
    this.add('Sprinkler pipe', {
      type: 'IfcPipeSegment', predefined: 'RIGIDSEGMENT', objectType: `Steel pipe DN ${dn}`, at, x, shape: `pipe ${r} ${length.toFixed(3)} ${from[2]}`, solids,
      psets: { Pset_PipeSegmentTypeCommon: {
        Reference: `SPR DN${dn}`, NominalDiameter: { value: dn / 1000, type: 'IfcPositiveLengthMeasure' }, WorkingPressure: { value: 1200000, type: 'IfcPressureMeasure' },
      } },
      quantities: { Qto_PipeSegmentBaseQuantities: { Length: { value: length, kind: 'IfcQuantityLength' } } },
      system: FIRE, material: 'Steel, painted red', code: FIRE_CODE,
    });
  }

  head(at: Vec3): void {
    const s = STYLES.copper;
    const frame = [-1, 1].map((k): Solid => bar([k * 0.008, 0, -0.018], [k * 0.004, 0, -0.045], { kind: 'rect', x: 0.0025, y: 0.004 }, s, [0, 1, 0]));
    this.add('Sprinkler head', {
      type: 'IfcFireSuppressionTerminal', predefined: 'SPRINKLER', objectType: 'Pendent sprinkler K80, 68 °C', at: [at[0], at[1], at[2] + this.level.elevation], shape: 'sprinkler head',
      solids: [
        lathe([[0, -0.02], [0.011, -0.02], [0.013, -0.016], [0.013, -0.006], [0.01, -0.004], [0.01, 0.03], [0, 0.03]], 12, s), ...frame,
        lathe([[0, -0.0495], [0.012, -0.0485], [0.0125, -0.047], [0.004, -0.045], [0, -0.045]], 16, s),
        lathe([[0, -0.045], [0.0022, -0.043], [0.0022, -0.022], [0, -0.0201]], 8, STYLES.sprinkler),
      ],
      psets: { Pset_FireSuppressionTerminalTypeSprinkler: { SprinklerType: 'PENDENT', ActivationTemperature: { value: 341.15, type: 'IfcThermodynamicTemperatureMeasure' }, CoverageArea: { value: 9, type: 'IfcAreaMeasure' } } },
      system: FIRE, material: 'Brass', code: FIRE_CODE,
    });
  }

  tray(from: Vec3, to: Vec3): void {
    const { at, x, length } = this.place(from, to);
    const pieces = Math.ceil(length / 3 - 1e-6);
    const l = length / pieces;
    const t = STYLES.tray;
    const solids: Solid[] = [box([0.001, -0.1, 0], [l - 0.001, -0.0985, 0.05], t), box([0.001, 0.0985, 0], [l - 0.001, 0.1, 0.05], t)];
    // Perforated floor, drawn as rungs.
    for (let u = 0.02; u < l - 0.07; u += 0.1) solids.push(box([u, -0.0985, 0], [u + 0.07, 0.0985, 0.0015], t));
    solids.push(box([l * 0.4 - 0.02, -0.13, -0.02], [l * 0.4 + 0.02, 0.13, 0], ROD));
    for (const s of [-1, 1]) solids.push(rod([l * 0.4, s * 0.115, -0.03], CLEAR - from[2] + 0.03, 0.004, ROD));
    for (let i = 0; i < pieces; i++) {
      const spot: Vec3 = [at[0] + x[0] * l * i, at[1] + x[1] * l * i, at[2]];
      this.add('Cable tray', {
        type: 'IfcCableCarrierSegment', predefined: 'CABLETRAYSEGMENT', objectType: 'Perforated tray 200 x 50', at: spot, x, shape: `tray ${l.toFixed(3)} ${from[2]}`, solids,
        psets: { Pset_CableCarrierSegmentTypeCableTraySegment: { NominalWidth: { value: 0.2, type: 'IfcPositiveLengthMeasure' }, NominalHeight: { value: 0.05, type: 'IfcPositiveLengthMeasure' }, HasCover: false } },
        quantities: { Qto_CableCarrierSegmentBaseQuantities: { Length: { value: l, kind: 'IfcQuantityLength' } } },
        system: POWER, material: 'Steel, galvanised', code: POWER_CODE,
      });
    }
    const cables: Solid[] = [[-0.075, 0.009], [-0.052, 0.007], [-0.03, 0.0055], [-0.015, 0.0055], [0.03, 0.0125], [0.062, 0.0095]].map(([y, r]) =>
      bar([0, y, 0.002 + r], [length, y, 0.002 + r], { kind: 'circle', r }, STYLES.cable));
    this.add('Cables', {
      type: 'IfcCableSegment', predefined: 'CABLESEGMENT', objectType: 'Cable bundle, six runs', at, x, shape: `cables ${length.toFixed(3)}`, solids: cables,
      quantities: { Qto_CableSegmentBaseQuantities: { Length: { value: length, kind: 'IfcQuantityLength' } } }, system: POWER, material: 'Copper, halogen-free sheath', code: POWER_CODE,
    });
  }

  light(at: Vec3, x: Vec3, length: number): void {
    const solids: Solid[] = [
      box([0, -0.03, 0.012], [length, 0.03, 0.07], STYLES.railing), box([0.004, -0.026, 0], [length - 0.004, 0.026, 0.012], STYLES.lamp),
    ];
    for (const u of [0.15, length - 0.15]) solids.push(rod([u, 0, 0.07], CLEAR - at[2] - 0.07, 0.0012, ROD));
    this.add('Luminaire', {
      type: 'IfcLightFixture', predefined: 'DIRECTIONSOURCE', objectType: 'Linear pendant LED 2700 K', at: [at[0], at[1], at[2] + this.level.elevation], x, shape: `luminaire ${length} ${at[2]}`, solids,
      psets: { Pset_LightFixtureTypeCommon: { Reference: 'LE 01', NumberOfSources: 1, TotalWattage: { value: 38, type: 'IfcPowerMeasure' } } },
      system: LIGHT, material: 'Aluminium, black', code: POWER_CODE,
    });
  }
}

function storey(model: Model, level: Level): void {
  const route = new Route(model, level);
  const { x1 } = level.inner;
  const reach = x1 - 0.5;
  // Supply main behind the corner room, branches forward over the beam.
  route.sheet('Duct supply', [3.0, 0.6, AIR - 0.02], [reach, 0.6, AIR - 0.02], 0.4, 0.22, true);
  // The return stops at the first branch: both hang at the same height.
  route.sheet('Duct return', [3.0, 1.55, AIR - 0.02], [4.5, 1.55, AIR - 0.02], 0.4, 0.22, false);
  for (const x of [5, 7.6, 10.9]) {
    if (x > x1 - 0.6) continue;
    route.spiral([x, 0.4, AIR + 0.015], [x, -4.15, AIR + 0.015], 0.1);
    route.spiral([x, 0.8, AIR + 0.015], [x, 4.0, AIR + 0.015], 0.1);
  }
  // West side: both mains in the corridor, branches into the studios.
  route.sheet('Duct supply west', [3.0, -1.18, AIR - 0.02], [-9.3, -1.18, AIR - 0.02], 0.35, 0.22, true);
  route.sheet('Duct supply west link', [2.9, 0.3, AIR - 0.02], [2.9, -1.005, AIR - 0.02], 0.2, 0.22, true);
  route.sheet('Duct return west', [2.7, -0.42, AIR - 0.02], [-9.3, -0.42, AIR - 0.02], 0.35, 0.22, false);
  route.sheet('Duct return west link', [2.6, 0.3, AIR - 0.02], [2.6, -0.245, AIR - 0.02], 0.2, 0.22, false);
  for (const x of [-9, -4.6, -1.4, 1.8]) route.spiral([x, -1.35, AIR + 0.015], [x, -4.1, AIR + 0.015], 0.08);
  // Risers in the shaft.
  const riser = (kind: string, y: number, supply: boolean): void => {
    const height = CLEAR + 0.3;
    route.add(kind, {
      type: 'IfcDuctSegment', predefined: 'RIGIDSEGMENT', objectType: 'Riser duct 500 x 600', at: [2.75, y, level.elevation], shape: `riser ${supply}`,
      solids: [box([-0.25, -0.3, 0], [0.25, 0.3, height], supply ? STYLES.duct : STYLES.ductReturn),
        rim([-0.275, -0.325], [0.275, 0.325], [[0, 1.5], [0.025, 1.5], [0.025, 1.53], [0, 1.53]], ROD)],
      psets: { Pset_DuctSegmentTypeCommon: { Reference: supply ? 'ZUL 500x600' : 'ABL 500x600' } }, system: supply ? SUPPLY : RETURN, material: 'Steel sheet, galvanised', code: AIR_CODE,
    });
  };
  riser('Duct riser supply', 0.6, true);
  riser('Duct riser return', 1.55, false);
  // Sprinklers.
  const lines: [Vec3, Vec3, number[], number][] = [
    [[CORE.x1, -2.1, PIPE], [x1 - 0.5, -2.1, PIPE], [4.4, 6.3, 8.0, 11.6], -4.35], [[CORE.x1, 2.9, PIPE], [x1 - 0.5, 2.9, PIPE], [4.4, 6.3, 8.0, 11.6], 4.35],
    [[2.9, -3.0, PIPE], [-11.6, -3.0, PIPE], [1.2, -1.9, -5.6, -9.2, -11.2], -4.35],
  ];
  for (const [from, to, spots, side] of lines) {
    route.pipe(from, to, 0.0212, 32);
    for (const x of spots) {
      if (x > x1 - 0.6) continue;
      route.head([x, from[1], PIPE - 0.05]);
      const z = PIPE + 0.036;
      route.pipe([x, from[1], z], [x, side, z], 0.0135, 20);
      route.head([x, side - Math.sign(side) * 0.03, z - 0.04]);
    }
  }
  route.tray([CORE.x1, -0.42, 2.74], [x1 - 0.4, -0.42, 2.74]);
  route.tray([2.9, -0.86, 2.72], [-11.4, -0.86, 2.72]);
  // Light.
  const rows: [Vec3, Vec3][] = [
    [[-5.7, -3.2, 2.45], [1, 0, 0]], [[-3.4, -3.2, 2.45], [1, 0, 0]], [[-0.9, -3.2, 2.45], [1, 0, 0]], [[-11.2, -2.6, 2.45], [1, 0, 0]], [[-11.2, 2.6, 2.45], [1, 0, 0]],
    [[-6.6, 2.6, 2.45], [1, 0, 0]], [[4.0, 2.4, 2.45], [1, 0, 0]], [[6.9, 2.4, 2.45], [1, 0, 0]], [[9.8, 2.4, 2.45], [1, 0, 0]], [[4.4, -1.25, 2.45], [1, 0, 0]], [[7.8, -1.25, 2.45], [1, 0, 0]],
  ];
  for (const [at, x] of rows) if (at[0] + 1.6 < x1) route.light(at, x, 1.5);
  for (const at of [[-6, -0.66, 2.62], [-2.4, -0.66, 2.62], [0.6, -0.66, 2.62]] as const) route.light(at, [1, 0, 0], 1.2);
}

/** The two ducts that leave the shaft on the roof and turn into the air handling unit. */
function roofDucts(model: Model): void {
  const z = ROOF_ELEVATION;
  for (const [kind, y, w, top, supply] of [['supply', 0.6, 0.6, 0.95, true], ['return', 1.55, 0.6, 1.7, false]] as const) {
    const style = supply ? STYLES.duct : STYLES.ductReturn;
    const to = supply ? 2.4 : 2.38;
    const inner = Math.min(y, 1.25);
    const solids: Solid[] = [box([2.5, y - w / 2, 0], [3.0, y + w / 2, top], style)];
    if (supply) solids.push(box([to, inner - w / 2, top - 0.5], [2.5, inner + w / 2, top], style));
    else solids.push(box([2.5, 1.0, top - 0.5], [3.0, y - w / 2, top], style), box([to, 1.0, top - 0.5], [2.5, 1.55, top], style));
    solids.push(rim([2.475, y - w / 2 - 0.025], [3.025, y + w / 2 + 0.025], [[0, 0.32], [0.025, 0.32], [0.025, 0.35], [0, 0.35]], ROD));
    model.add({
      type: 'IfcDuctFitting', name: `Roof Duct elbow ${kind}`, storey: ROOF, discipline: 'services', predefined: 'BEND', objectType: 'Duct elbow, insulated', at: [0, 0, z], solids,
      psets: { Pset_DuctFittingTypeCommon: { Reference: supply ? 'ZUL 500x600' : 'ABL 500x600' } }, system: supply ? SUPPLY : RETURN, material: 'Steel sheet, galvanised', code: AIR_CODE,
    });
  }
}

export function services(model: Model): void {
  for (const level of LEVELS) storey(model, level);
  roofDucts(model);
}
