/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ReactNode } from 'react';

/** Publishes the header's height, which the sticky find box and tabs sit under. */
function trackHeaderHeight(header: HTMLDivElement | null) {
  const panel = header?.parentElement;
  if (!header || !panel) return;
  const publish = () => panel.style.setProperty('--properties-header-height', `${header.getBoundingClientRect().height}px`);
  publish();
  const observer = new ResizeObserver(publish);
  observer.observe(header);
  return () => observer.disconnect();
}

/**
 * One scroll container for the Properties panel (#14517). `header` stays at its
 * top unless the panel is too short for that: see the `properties-scroll-*`
 * rules in `index.css`.
 */
export function PropertiesScrollLayout({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <div className="properties-scroll-frame">
      <div className="properties-scroll-panel bg-background scrollbar-thin">
        <div ref={trackHeaderHeight} className="properties-scroll-header">{header}</div>
        {children}
      </div>
    </div>
  );
}
