/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Surface styles. Every colour is different, because the tessellated mesh is matched back to its style by colour. */

export interface Style {
  name: string;
  /** Linear-looking display colour as IFC states it (sRGB, 0..1). */
  rgb: readonly [number, number, number];
  transparency?: number;
  metallic?: number;
  roughness: number;
}

const style = (name: string, hex: string, roughness: number, extra: Partial<Style> = {}): Style => ({
  name, roughness, ...extra,
  rgb: [1, 3, 5].map((i) => Number((parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4))) as [number, number, number],
});

export const STYLES = {
  concrete: style('Concrete fair-faced', '#c9c6bf', 0.72),
  precast: style('Concrete precast', '#dad7cf', 0.6),
  concreteCore: style('Concrete core', '#b8b5ae', 0.78),
  screed: style('Screed ground', '#a9a59c', 0.45),
  paver: style('Paver natural stone', '#b3aea3', 0.75),
  plaster: style('Plaster white', '#efede8', 0.85),
  timber: style('Larch cladding', '#a5784f', 0.62),
  oak: style('Oak oiled', '#b78c5e', 0.5),
  bronze: style('Aluminium anodised bronze', '#5a5148', 0.38, { metallic: 0.8 }),
  aluminium: style('Aluminium mill', '#b9bbbd', 0.35, { metallic: 1 }),
  gasket: style('EPDM gasket', '#171717', 0.7),
  glass: style('Glass clear', '#cfdad8', 0.03, { transparency: 0.82 }),
  spacer: style('Glass edge spacer', '#25272a', 0.5),
  steelPaint: style('Steel painted iron mica', '#535456', 0.45),
  galvanised: style('Steel galvanised', '#adb0b1', 0.45, { metallic: 1 }),
  weld: style('Weld seam painted', '#565859', 0.5),
  railing: style('Steel powder coated', '#2b2c2d', 0.42),
  duct: style('Duct galvanised sheet', '#a7acaf', 0.36, { metallic: 1 }),
  ductReturn: style('Duct return insulated', '#8f9396', 0.5, { metallic: 0.6 }),
  sprinkler: style('Pipe painted red', '#b3161c', 0.4),
  copper: style('Copper pipe', '#b87350', 0.35, { metallic: 1 }),
  tray: style('Cable tray zinc', '#c3c7c8', 0.4, { metallic: 1 }),
  cable: style('Cable sheath', '#1f2022', 0.6),
  pvGlass: style('Photovoltaic glass', '#0f1722', 0.12),
  gravel: style('Roof gravel', '#9d998f', 0.95),
  unit: style('Air unit casing', '#d3d5d4', 0.45),
  membrane: style('Roof membrane', '#6f7071', 0.8),
  soil: style('Substrate', '#4a3c30', 0.95),
  corten: style('Planter weathering steel', '#6d4632', 0.7),
  doorWhite: style('Door leaf lacquered', '#e4e2dc', 0.4),
  linen: style('Linen curtain', '#e6e1d6', 0.9),
  screen: style('Screen fabric sand', '#bfb5a3', 0.85),
  zinc: style('Bolt zinc flake', '#cecfd1', 0.42, { metallic: 1 }),
  lamp: style('Luminaire diffuser', '#faf8f2', 0.3),
} as const satisfies Record<string, Style>;
