/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Everything that lives on the graphics card. It goes with the card, and is made anew when the card comes back. */
import type { WebGLRenderer } from 'three';
import { Composer } from './composer.js';
import type { Quality } from './contract.js';
import { Pipeline } from './pipeline.js';
import { Plates } from './plates.js';
import { Streamer } from './streamer.js';

interface Making {
  quality: Quality;
  files: Quality;
  /** Nothing moves over the picture at rest. */
  calm: boolean;
  invalidate(): void;
  onLost(stop: number): void;
  /** The shaders every picture needs did not get ready. */
  onStuck(error: unknown): void;
}

export class Parts {
  readonly pipeline: Pipeline;
  readonly streamer: Streamer;
  readonly plates: Plates;
  readonly composer: Composer;
  /** What the first journey and the first drawing need, one step at a time. */
  readonly steps: Generator<void>;

  constructor(renderer: WebGLRenderer, { quality, files, calm, invalidate, onLost, onStuck }: Making) {
    this.pipeline = new Pipeline(renderer, quality, invalidate, calm, onStuck);
    this.streamer = new Streamer(renderer, this.pipeline.levelTarget, files, invalidate, onLost);
    this.plates = new Plates(quality, invalidate, (texture) => this.pipeline.holds(texture));
    this.composer = new Composer(this.streamer, this.plates, this.pipeline);
    this.steps = this.pipeline.prepare();
  }

  /** Whatever could not be had is worth another try. */
  forgive(): void {
    this.streamer.forgive();
    this.plates.forgive();
  }

  dispose(): void {
    this.streamer.dispose();
    this.plates.dispose();
    this.pipeline.dispose();
  }
}
