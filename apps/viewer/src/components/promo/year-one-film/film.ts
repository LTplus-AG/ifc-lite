/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export const FILM_START = Date.parse('2026-12-12T00:00:00Z');
// TODO(remove-by: 2027-03-01, owner): retire the campaign after its last UTC day (#13336).
export const FILM_END = Date.parse('2027-02-28T23:59:59.999Z');

export const FILM = {
  duration: '2:59',
  av1: 'https://mk4ubrbsy6myymvq.public.blob.vercel-storage.com/year-one/ifclite-year-one-v2-web-1080p-av1-I9ThfGN7sharlpInUpdEQ2CEDxZzNG.mp4',
  h264: 'https://mk4ubrbsy6myymvq.public.blob.vercel-storage.com/year-one/ifclite-year-one-v2-web-720p-8dZL9fAaoxlMNTgECRDyK1NnqoE19c.mp4',
  master: 'https://mk4ubrbsy6myymvq.public.blob.vercel-storage.com/year-one/ifclite-year-one-v2-4k-Q8Jo9zpdk0EeeQIlmHXdunCeFyTuss.mp4',
  // Resolved against the deployment base so a sub-path deploy (/viewer/) finds it.
  captions: `${import.meta.env.BASE_URL ?? '/'}year-one.en.vtt`,
} as const;
