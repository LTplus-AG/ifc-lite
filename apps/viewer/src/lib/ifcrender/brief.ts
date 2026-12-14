/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Shot } from './capture';
import type { PreparedImage } from './images';

export const lighting = ['viewer', 'sunset', 'overcast', 'night'] as const;
export const sites = ['existing', 'promenade', 'pier', 'interior'] as const;
export type Source = { shot: Shot; frame: PreparedImage; guide?: PreparedImage };
export interface Brief {
  light: typeof lighting[number];
  site: typeof sites[number];
  finish: string;
  instructions: string;
  useMaterials: boolean;
  reference?: PreparedImage;
  referenceRole: 'style' | 'site';
}

export function initialBrief(): Brief {
  return { light: 'viewer', site: 'existing', instructions: '', finish: '', useMaterials: true, referenceRole: 'style' };
}

const setting = {
  existing: 'Keep the visible site, approach and grade. Extend unfinished surroundings naturally.',
  promenade: 'Place the base on a dry waterfront promenade with a continuous approach. Keep water beyond the paving and the skyline distant. Do not invent a pier.',
  pier: 'Place the base on a supported timber pier with a continuous walkway to shore and water below.',
  interior: 'Retain the room boundaries. Show outside surroundings only through existing openings.',
};
const mood = {
  sunset: 'Relight at golden hour with warm side light, long cast shadows and gentle reflected fill.',
  overcast: 'Use soft overcast daylight with diffuse shadows and restrained highlights.',
  night: 'At blue hour use a cool sky, warm interior light and physically plausible reflections.',
};

/** Nothing other than approved cues and pixels crosses the boundary. */
export function compose(source: Source, brief: Brief, parent?: PreparedImage) {
  const { shot, frame, guide } = source;
  const images = [frame];
  const lines = [
    'Create one photorealistic architectural photograph. Image 1 defines the design and exact camera. Keep the crop, margins, viewpoint, projections, silhouette, structure, openings, support positions and spacing. Preserve open gaps.',
    'Use realistic material scale, coherent reflections and contact shadows at existing supports. Preserve elevated floors. No captions or added foreground obstructions.',
  ];
  if (guide) {
    images.push(guide);
    lines.push('Image 2 marks the selected surfaces. Apply finish changes only to the highlighted parts. Remove all selection markings from the photograph.');
  }
  if (brief.reference) {
    images.push(brief.reference);
    lines.push('Image ' + images.length + (brief.referenceRole === 'site'
      ? ' suggests the site. Align its ground and horizon to Image 1. Preserve the original design.'
      : ' suggests colour grading and atmosphere only. Ignore its geometry and framing.'));
  }
  if (parent) {
    images.push(parent);
    lines.push('Image ' + images.length + ' is the previous photograph. Keep its look except for requested edits. Resolve any structural differences in favour of Image 1.');
  }
  if (brief.useMaterials && shot.materials.length) lines.push('Model material cues — ' + shot.materials.join(', ') + '.');
  lines.push(brief.finish.trim() ? 'Finish study — ' + brief.finish.trim() : 'Respect the visible building materials.');
  if (!parent || brief.site !== 'existing') lines.push(setting[brief.site]);
  if (brief.light !== 'viewer') lines.push(mood[brief.light]);
  else if (!parent) lines.push('Follow the source lighting and shadow direction. ' + shot.light);
  if (brief.instructions.trim()) lines.push(brief.instructions.trim());
  return { prompt: lines.join('\n'), images };
}
