/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReactNode } from 'react';

/**
 * One scroll container for the Properties panel (#14517), below `header`. In a
 * panel too short to keep the header in view, the header scrolls too: see the
 * `properties-scroll-*` rules in `index.css`.
 */
export function PropertiesScrollLayout({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <div className="properties-scroll-frame">
      <div className="properties-scroll-panel flex flex-col bg-background scrollbar-thin">
        {header}
        <div className="properties-scroll-body scrollbar-thin">{children}</div>
      </div>
    </div>
  );
}
