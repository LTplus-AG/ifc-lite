/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The terrain-imagery card of a LandXML model's properties (#5942, mapping
 * spec §15.4): what is draped, from which CRS, at what ground sample distance,
 * and how much of the terrain it covers — and the tile-source form, whose
 * drapes are viewer-only (§15.2 item 7).
 */

import { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { Input } from '@/components/ui/input';
import type { FederatedModel } from '@/store';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { coveredFraction } from '@/lib/terrain-imagery/drape-state';
import type { TileSourceSpec } from '@/lib/terrain-imagery/tile-source';
import { terrainCrsOf } from '@/hooks/ingest/terrainImageryPlan';

const FIELD ='w-full rounded border border-border bg-card px-2 py-1 text-xs font-mono';
const INPUT = 'h-auto bg-card px-2 py-1 text-xs font-mono';

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-3 px-3 py-2">
      <span className="text-xs text-muted-foreground shrink-0">{label}</span>
      <span className="text-xs font-mono text-foreground ml-auto text-right break-all">{value}</span>
    </div>
  );
}

function TileSourceForm({ model }: { model: FederatedModel }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<'xyz' | 'wms'>('xyz');
  const [url, setUrl] = useState('');
  const [zoom, setZoom] = useState('17');
  const [layers, setLayers] = useState('');
  const [resolution, setResolution] = useState('0.5');
  const [busy, setBusy] = useState(false);
  const idPrefix = `terrain-tiles-${model.id}`;

  const drape = async () => {
    const spec: TileSourceSpec = kind === 'xyz'
      ? { kind, urlTemplate: url.trim(), zoom: Number(zoom) }
      : { kind, url: url.trim(), layers: layers.trim(), resolution: Number(resolution) };
    setBusy(true);
    try {
      const [{ drapeTileSource }, { reportDrapeOutcomes }] = await Promise.all([
        import('@/hooks/ingest/terrainImageryTiles'), import('@/hooks/ingest/terrainImageryDrape'),
      ]);
      const result = await drapeTileSource(model, spec);
      if (result.ok) reportDrapeOutcomes(result.value);
      else toast.error(t('terrainImagery.tiles.refused', { reason: result.reason }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-3 py-2 space-y-2">
      <p className="text-xs text-muted-foreground">{t('terrainImagery.tiles.viewerOnly')}</p>
      <div className="flex gap-2">
        <label htmlFor={`${idPrefix}-kind`} className="text-xs text-muted-foreground self-center">{t('terrainImagery.tiles.kind')}</label>
        <select id={`${idPrefix}-kind`} className={FIELD} value={kind} onChange={(event) => setKind(event.target.value as 'xyz' | 'wms')}>
          <option value="xyz">{t('terrainImagery.tiles.kindXyz')}</option>
          <option value="wms">{t('terrainImagery.tiles.kindWms')}</option>
        </select>
      </div>
      <label htmlFor={`${idPrefix}-url`} className="block text-xs text-muted-foreground">
        {kind === 'xyz' ? t('terrainImagery.tiles.template') : t('terrainImagery.tiles.wmsUrl')}
      </label>
      <Input id={`${idPrefix}-url`} className={INPUT} value={url} onChange={(event) => setUrl(event.target.value)}
        placeholder={kind === 'xyz' ? t('terrainImagery.tiles.templatePlaceholder') : t('terrainImagery.tiles.wmsPlaceholder')} />
      {kind === 'xyz' ? (
        <>
          <label htmlFor={`${idPrefix}-zoom`} className="block text-xs text-muted-foreground">{t('terrainImagery.tiles.zoom')}</label>
          <Input id={`${idPrefix}-zoom`} className={INPUT} type="number" min={0} max={24} value={zoom} onChange={(event) => setZoom(event.target.value)} />
        </>
      ) : (
        <>
          <label htmlFor={`${idPrefix}-layers`} className="block text-xs text-muted-foreground">{t('terrainImagery.tiles.layers')}</label>
          <Input id={`${idPrefix}-layers`} className={INPUT} value={layers} onChange={(event) => setLayers(event.target.value)} />
          <label htmlFor={`${idPrefix}-resolution`} className="block text-xs text-muted-foreground">{t('terrainImagery.tiles.resolution')}</label>
          <Input id={`${idPrefix}-resolution`} className={INPUT} type="number" min={0} step="any" value={resolution} onChange={(event) => setResolution(event.target.value)} />
        </>
      )}
      <Button size="sm" variant="outline" disabled={busy || url.trim() === ''} onClick={() => { void drape(); }}>
        {busy ? t('terrainImagery.tiles.fetching') : t('terrainImagery.tiles.drape')}
      </Button>
    </div>
  );
}

export function TerrainImageryCard({ model }: { model: FederatedModel }) {
  const { t, locale } = useTranslation();
  const drape = model.terrainImagery;
  const crs = terrainCrsOf(model.landXmlDocument ?? {});
  const unit = model.landXmlDocument?.units?.linearUnit ?? '';
  return (
    <div className="border-b border-border">
      <div className="p-3 bg-muted flex items-center gap-2">
        <ImageIcon className="h-3.5 w-3.5 text-muted-foreground" />
        <h3 className="font-bold text-xs uppercase tracking-wide text-muted-foreground">{t('terrainImagery.heading')}</h3>
      </div>
      {!crs.ok && <p className="px-3 py-2 text-xs text-warn">{crs.reason}</p>}
      {drape ? (
        <div className="divide-y divide-border">
          <Row label={t('terrainImagery.source')}
            value={drape.source === 'tiles' ? t('terrainImagery.sourceTiles', { name: drape.sourceName }) : drape.sourceName} />
          <Row label={t('terrainImagery.crs')} value={drape.reprojected
            ? t('terrainImagery.crsReprojected', { image: drape.imageCrs, terrain: drape.projection.crs })
            : drape.imageCrs} />
          <Row label={t('terrainImagery.gsd')}
            value={t('terrainImagery.gsdValue', { gsd: formatLocaleNumber(locale, drape.displayedGsd, { maximumFractionDigits: 3 }), unit })} />
          <Row label={t('terrainImagery.covered')} value={t('terrainImagery.coveredValue', {
            percent: formatLocaleNumber(locale, coveredFraction(drape) * 100, { maximumFractionDigits: 1 }),
            covered: formatLocaleNumber(locale, drape.coveredVertices),
            total: formatLocaleNumber(locale, drape.totalVertices),
          })} />
        </div>
      ) : (
        <p className="px-3 py-2 text-xs text-muted-foreground">{t('terrainImagery.none')}</p>
      )}
      {crs.ok && <TileSourceForm model={model} />}
    </div>
  );
}
