/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseDataset, type LcaMaterial } from '../../src/dataset.js';
import { readJson } from '../helpers.js';

// Keep the benchmark's code labels so the same authored cases can also be scored
// against lcadata.ch. These descriptions and all numeric data are synthetic.
const base = parseDataset(readJson('./fixtures/synthetic-matcher.json'));
const rows: readonly [code: string, de: string, fr: string, massPer?: LcaMaterial['massPer']][] = [
  ['01.055', 'Ortbetonpfahl', 'Pieu en béton coulé'],
  ['03.024', 'Gipsfaserplatte', 'Plaque de fibres-gypse'],
  ['06.008', 'Kupferblech', 'Tôle de cuivre'],
  ['06.013', 'Titanzinkblech', 'Tôle de zinc-titane'],
  ['06.014', 'Aluminiumblech', "Tôle d'aluminium"],
  ['07.015', 'Holzwerkstoff Spanplatte', 'Panneau de particules'],
  ['07.017', 'Furniersperrholz', 'Contreplaqué'],
  ['07.018', 'Sperrholzplatte', 'Panneau contreplaqué'],
  ['07.020', 'Brettsperrholz', 'Bois lamellé-croisé'],
  ['07.024', 'Holzfaserplatte', 'Panneau en fibres de bois', { unit: 'kg/m3', value: 300 }],
  ['07.025.01', 'Holzprofil Träger', 'Profil porteur bois', { unit: 'kg/m', value: 10 }],
  ['09.001', 'Dampfbremsfolie', 'Film pare-vapeur'],
  ['09.003', 'Dichtungsbahn bituminös', "Membrane d'étanchéité bitumineuse", { unit: 'kg/m3', value: 1000 }],
  ['09.003.13', 'Elastomerbitumenbahn', 'Membrane en bitume élastomère', { unit: 'kg/m2', value: 5 }],
  ['09.003.14', 'Polymerbitumenbahn', 'Membrane en bitume polymère'],
  ['09.004', 'Dichtungsbahn Gummi (EPDM)', 'Membrane en caoutchouc EPDM'],
  ['09.005', 'Dichtungsbahn Kunststoff', 'Membrane en matière plastique'],
  ['09.010.01', 'Abdichtungsvlies', "Voile d'étanchéité", { unit: 'kg/m2', value: 0.5 }],
  ['10.004', 'Polystyrol expandiert EPS', 'Polystyrène expansé EPS'],
  ['10.005', 'Polystyrol extrudiert XPS', 'Polystyrène extrudé XPS'],
  ['10.006', 'Polyurethan mit Aluminiumkaschierung', 'Polyuréthane avec parement aluminium'],
  ['10.090', 'Polystyrol Massivprofil', 'Profilé en polystyrène massif'],
  ['11.014', 'Linoleum', 'Linoléum'],
];

const { impacts } = base.materials[0];
export const syntheticBenchmark = parseDataset({
  ...base,
  attribution: 'Synthetic benchmark fixture. Factors are invented.',
  materials: [
    ...base.materials,
    ...rows.map(([code, de, fr, massPer]) => ({
      code, uuid: `00000000-0000-4000-9000-${code.replaceAll('.', '').padEnd(12, '0')}`,
      group: { de: 'Testmaterial', fr: 'Matériau de test' },
      name: { de, fr },
      unit: 'kg',
      massPer,
      impacts,
      biogenicCarbon: 0,
    })),
  ],
});
