/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { parseViewpointContent } from './reader-viewpoint-content.js';

function camera(x: string): string {
  return `<VisualizationInfo Guid="00000000-0000-0000-0000-000000000001">
    <PerspectiveCamera>
      <CameraViewPoint><X>${x}</X><Y>2</Y><Z>3</Z></CameraViewPoint>
      <CameraDirection><X>0</X><Y>1</Y><Z>0</Z></CameraDirection>
      <CameraUpVector><X>0</X><Y>0</Y><Z>1</Z></CameraUpVector>
      <FieldOfView>60</FieldOfView>
    </PerspectiveCamera>
  </VisualizationInfo>`;
}

// `parseFloat` stops at the first character it does not understand, so a
// decimal comma or trailing text used to become a different, finite
// coordinate and place the camera somewhere else.
describe('a BCF coordinate must be a whole decimal number (#12127)', () => {
  it.each(['1,5', '12abc', '1.5.2', '0x10', ''])('drops a camera whose X is %j', (raw) => {
    expect(parseViewpointContent(camera(raw), '2.1')?.perspectiveCamera).toBeUndefined();
  });

  it.each([['1.5', 1.5], [' -2e1 ', -20], ['.5', 0.5], ['+3', 3]])('keeps X %j', (raw, want) => {
    expect(parseViewpointContent(camera(raw), '2.1')?.perspectiveCamera?.cameraViewPoint.x).toBe(want);
  });
});
