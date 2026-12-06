/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Camera } from '@meimu/mutracer';

/** A perspective camera with the viewport's normalized-device-coordinate lens shift. */
export class PhotorealCamera extends Camera {
  shiftX = 0;
  shiftY = 0;

  override getProjectionMatrix(targetAspect?: number): ReturnType<Camera['getProjectionMatrix']> {
    const projection = super.getProjectionMatrix(targetAspect);
    if (this.projection === 'perspective') {
      // clip.xy += shift * clip.w, where clip.w = -z_view.
      projection[8] -= this.shiftX;
      projection[9] -= this.shiftY;
    }
    return projection;
  }

  override clone(): PhotorealCamera {
    // MuTracer renders a camera snapshot obtained through Camera.clone().
    const copy = new PhotorealCamera({ projection: 'perspective' }).copy(this);
    copy.shiftX = this.shiftX;
    copy.shiftY = this.shiftY;
    return copy;
  }
}
