/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The data owners' attribution, in the viewport, for as long as any
 * site-context model is visible. swisstopo's terms make the source reference
 * mandatory wherever the data is shown, so this is not a setting: it appears
 * with the first visible context model and goes with the last.
 *
 * It reads the model records, not the fetch, so a site-context GLB dropped on
 * the viewer is attributed exactly like a fetched one, and the imagery's own
 * line appears once it is draped, and the overland flow map's (© FOEN) while
 * that is draped. The roads and trees on the terrain are credited while they are drawn.
 */

import { Fragment, useMemo } from 'react';
import { useTranslation } from '@/i18n';
import { officialImageryByCredit } from '@/lib/terrain-imagery/official-imagery';
import { useViewerStore } from '@/store';
import { visibleSiteContextModels } from '@/store/slices/siteContextSlice';
import type { SiteTerrainRoads, SiteTerrainTrees } from '@/store/slices/siteRoadsSlice';
import { HudItem } from '@/components/viewport-ui/hud/HudItem';

/** The distinct attribution texts of the visible context models, in first-seen order. */
export function siteContextAttributionTexts(
  records: Parameters<typeof visibleSiteContextModels>[0],
  models: Parameters<typeof visibleSiteContextModels>[1],
  roads: SiteTerrainRoads | null = null,
  trees: SiteTerrainTrees | null = null,
): string[] {
  const texts: string[] = [];
  for (const [, info] of visibleSiteContextModels(records, models)) {
    for (const entry of info.attribution) if (!texts.includes(entry.text)) texts.push(entry.text);
    if (info.imagery && !texts.includes(info.imagery.attribution.text)) texts.push(info.imagery.attribution.text);
    if (info.hazard && !texts.includes(info.hazard.attribution.text)) texts.push(info.hazard.attribution.text);
  }
  if (roads?.drawn && models.get(roads.terrainId)?.visible !== false) {
    for (const { text } of roads.attribution) if (!texts.includes(text)) texts.push(text);
  }
  if (trees?.counts?.drawn && models.get(trees.terrainId)?.visible) {
    for (const { text } of trees.attribution) if (!texts.includes(text)) texts.push(text);
  }
  return texts;
}

const CC_BY_4 = ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'] as const;
const OGL_3 = ['OGL v3.0', 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'] as const;
/** Data owners by the start of their credit line, the official page it links to, and the licence where it has a page of its own. */
const OWNERS = [
  ['© 3DBAG by tudelft3d and 3DGI', 'https://docs.3dbag.nl/en/copyright/', CC_BY_4],
  ['Bundesamt für Eich- und Vermessungswesen (BEV), Höhen-Grid', 'https://www.bev.gv.at/Services/Produkte/Grundlagenvermessung/Hoehen-Grid.html', CC_BY_4],
  ['Bundesamt für Eich- und Vermessungswesen (BEV)', 'https://www.bev.gv.at/Services/Produkte/Digitales-Gelaendehoehenmodell/ALS-Hoehenraster.html', CC_BY_4],
  ['© Environment Agency copyright and/or database right 2022. All rights reserved. Lidar surface model', 'https://www.data.gov.uk/dataset/92534f24-0b92-4b28-9986-347cf6678b39/lidar-composite-first-return-digital-surface-model-fz-dsm-1m', OGL_3],
  ['© Environment Agency copyright and/or database right 2022.', 'https://www.data.gov.uk/dataset/f0db0249-f17b-4036-9e65-309148c97ce4/national-lidar-programme', OGL_3],
  ['Datenquelle: Stadt Wien – data.wien.gv.at', 'https://digitales.wien.gv.at/ogd-nutzungsbedingungen/', CC_BY_4],
  ['City of New York, Office of Technology and Innovation · Building Footprints', 'https://cityofnewyork.github.io/opendatatsm/publicpolicies.html', null],
] as const;

/**
 * Tell messages how high the credits reach, so that they stay above them: the credits must be
 * readable for as long as the data shows. Measured from the viewport's bottom edge for `Toaster`,
 * and from the window's for `ErrorReportHost`; a panel docked below the viewport is the difference.
 */
function keepMessagesAbove(credits: HTMLParagraphElement): () => void {
  const root = document.documentElement;
  let region: HTMLElement | null = null;
  const update = () => {
    if (!region) {
      region = credits.closest<HTMLElement>('[data-hud-region]');
      if (!region) return; // Not placed yet; its first size reports again.
      // Once only: observing again restarts the observation, which reports again.
      observer.observe(region, { box: 'border-box' });
      // The whole viewport: a docked panel moves the credits without resizing them.
      if (region.parentElement) observer.observe(region.parentElement);
    }
    const { top } = credits.getBoundingClientRect();
    const reach = (bottom: number) => `${Math.ceil(bottom - top)}px`;
    root.style.setProperty('--viewport-credits-height', reach(region.getBoundingClientRect().bottom));
    root.style.setProperty('--window-credits-height', reach(window.innerHeight));
  };
  const observer = new ResizeObserver(update);
  observer.observe(credits);
  return () => {
    observer.disconnect();
    root.style.removeProperty('--viewport-credits-height');
    root.style.removeProperty('--window-credits-height');
  };
}

/** An official image service's own credit line, linked as it asks, and its licence. Any other text as it is. */
function OfficialImageryCredit({ text }: { text: string }) {
  const source = officialImageryByCredit(text);
  if (!source) return text;
  const { licence, termsUrl } = source.attribution;
  const licenceAt = text.indexOf(licence);
  if (licenceAt !== -1) {
    const before = text.slice(0, licenceAt);
    const beforeText = before.trimEnd();
    const beforeSpace = before.slice(beforeText.length);
    const after = text.slice(licenceAt + licence.length);
    const afterText = after.trimStart();
    const afterSpace = after.slice(0, after.length - afterText.length);
    return (
      <>
        {beforeText && <a className="pointer-events-auto underline" href={source.creditUrl} target="_blank" rel="noreferrer">{beforeText}</a>}
        {beforeSpace}
        <a className="pointer-events-auto underline" href={termsUrl} target="_blank" rel="noreferrer">{licence}</a>
        {afterSpace}
        {afterText && <a className="pointer-events-auto underline" href={source.creditUrl} target="_blank" rel="noreferrer">{afterText}</a>}
      </>
    );
  }
  return (
    <>
      <a className="pointer-events-auto underline" href={source.creditUrl} target="_blank" rel="noreferrer">{text}</a>
      {' · '}
      <a className="pointer-events-auto underline" href={termsUrl} target="_blank" rel="noreferrer">{licence}</a>
    </>
  );
}

/** A credit line linked to its owner, and to its licence if that has a page. Any other text as it is. */
function Credit({ text, roadSource, tree }: { text: string; roadSource?: string; tree?: SiteTerrainTrees['attribution'][number] }) {
  // The plan supplies these credits. Preserve the actual source, including the tile host and schema.
  if (tree) {
    const url = tree.datasetId === 'openfreemap' ? 'https://openfreemap.org/' : tree.termsUrl;
    const licenceUrl = tree.licence === CC_BY_4[0] ? CC_BY_4[1] : tree.termsUrl;
    return <>
      <a className="pointer-events-auto underline" href={url} target="_blank" rel="noreferrer">{text}</a>
      {tree.licence && !text.includes(tree.licence) && <> · <a className="pointer-events-auto underline" href={licenceUrl} target="_blank" rel="noreferrer">{tree.licence}</a></>}
    </>;
  }
  if (text.startsWith('出典：国土地理院（地理院タイル・標高タイル DEM10B）')) {
    return <a className="pointer-events-auto underline" href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">{text}</a>;
  }
  const owner = OWNERS.find(([start]) => text.startsWith(start));
  if (roadSource) return <a className="pointer-events-auto underline" href={roadSource} target="_blank" rel="noreferrer">{text}</a>;
  if (owner) return (
    <>
      <a className="pointer-events-auto underline" href={owner[1]} target="_blank" rel="noreferrer">{text}</a>
      {owner[2] && <>{' · '}<a className="pointer-events-auto underline" href={owner[2][1]} target="_blank" rel="noreferrer">{owner[2][0]}</a></>}
    </>
  );
  return <OfficialImageryCredit text={text} />;
}

export function SiteContextAttribution() {
  const { t } = useTranslation();
  const records = useViewerStore((s) => s.siteContextModels);
  const models = useViewerStore((s) => s.models);
  const roads = useViewerStore((s) => (s.siteRoadsVisible ? s.siteTerrainRoads : null));
  const trees = useViewerStore((s) => (s.siteTreesVisible && s.siteTerrainTrees?.counts?.drawn
    && s.models.get(s.siteTerrainTrees.terrainId)?.visible ? s.siteTerrainTrees : null));
  const texts = useMemo(() => siteContextAttributionTexts(records, models, roads, trees), [records, models, roads, trees]);
  if (texts.length === 0) return null;
  // Wraps rather than truncates: attribution is a licence condition, so no source may be cut off
  // behind an ellipsis on a narrow viewport (#10481 review).
  // The last item of the stack the hints are in, so no hint can cover it.
  return (
    <HudItem region="bottom-center" order={100}>
      <p
        ref={keepMessagesAbove}
        aria-label={t('siteContext.attribution.label')}
        data-testid="site-context-attribution"
        className="pointer-events-none whitespace-normal break-words rounded bg-background/70 px-1.5 py-0.5 text-2xs text-foreground/80 backdrop-blur-sm"
      >
        {texts.map((entry, index) => (
          <Fragment key={entry}>
            {index > 0 && ' · '}
            <Credit text={entry} roadSource={roads?.attribution.find(credit => credit.text === entry)?.termsUrl}
              tree={trees?.attribution.find(credit => credit.text === entry)} />
          </Fragment>
        ))}
      </p>
    </HudItem>
  );
}
