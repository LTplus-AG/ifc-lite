/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ground height under the 3D world's model, read beside the view instead of in front of it (#14679).
 *
 * A terrain host that is slow or silent takes up to eight seconds to be given up on. The view never
 * waits for that: it takes what is known now, places the model, and fills the height in when it comes.
 */

import type { LatLon } from '@ifc-lite/geo/proj4';
import { queryGroundHeight, type GroundHeight } from './ground-height.js';

export interface GroundReading {
  /** What is known about this place now; null while the first answer is outstanding. */
  known: GroundHeight | null;
  /** The answer still to come. Never rejects. */
  later: Promise<GroundHeight> | null;
  /** The height read a short way off, for the camera floor only: near enough to stand on, not to suggest. */
  nearby: number | null;
}

/** Ground this close (degrees, about two kilometres) may stand in until the exact place is read, or when it gives no height. */
const NEARBY_DEGREES = 0.02;

/** Holds the reading of one place at a time. Asking for another place gives up on the previous one. */
export class GroundHeightReader {
  private place: LatLon | null = null;
  private known: GroundHeight | null = null;
  private later: Promise<GroundHeight> | null = null;
  /** The last height read, and where. */
  private lent: { height: number; place: LatLon } | null = null;
  private request: AbortController | null = null;

  at(place: LatLon): GroundReading {
    const from = this.place;
    if (!from || from.lat !== place.lat || from.lon !== place.lon) {
      const last = from && this.known?.ok ? { height: this.known.height, place: from } : this.lent;
      this.stop();
      this.place = place;
      // Measured from where it was read, so that many short moves do not carry it away.
      const near = last && Math.abs(last.place.lat - place.lat) < NEARBY_DEGREES && Math.abs(last.place.lon - place.lon) < NEARBY_DEGREES;
      this.lent = near ? last : null;
    }
    // A host that did not answer is asked again the next time the view is rebuilt.
    if (!this.later && (!this.known || (!this.known.ok && this.known.reason === 'unavailable'))) this.read(place);
    return { known: this.known, later: this.later, nearby: this.lent?.height ?? null };
  }

  /** A viewer can be replaced just to change the basemap. Keep any height already read. */
  cancelPending(): void {
    this.request?.abort();
    this.request = this.later = null;
  }

  stop(): void {
    this.cancelPending();
    this.known = this.lent = this.place = null;
  }

  private read(place: LatLon): void {
    const request = new AbortController();
    this.request = request;
    this.later = queryGroundHeight(place, request.signal).then((ground) => {
      if (this.request === request) {
        this.known = ground;
        this.later = null;
      }
      return ground;
    });
  }
}
