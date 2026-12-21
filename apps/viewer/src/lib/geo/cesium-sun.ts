/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cesium sun helpers — turn the renderer-agnostic geometry from
 * `@ifc-lite/solar` into real Cesium scene state for a georeferenced sun-path
 * + shadow study:
 *
 *   • SunPathDome      — a self-contained set of polyline/point entities for
 *                        the 3D dome (day arc, hourly analemmas, graticule,
 *                        cardinals, and the live sun marker + beam).
 *
 * All dome geometry is positioned by mapping the solar package's ENU unit
 * vectors through `eastNorthUpToFixedFrame(origin)`, the same ENU→ECEF frame
 * the coordinate bridge uses, so the dome is pinned to the model's true site.
 */

import {
  analemmaPaths,
  domeGraticule,
  azimuthAltitudeToEnu,
  sunPosition,
  type Enu,
} from '@ifc-lite/solar';

type CesiumNs = typeof import('cesium');
type CesiumViewer = {
  dataSources: import('cesium').DataSourceCollection;
  scene: Pick<import('cesium').Scene, 'requestRender'>;
};

interface CesiumViewerLifetime {
  isLive(viewer: CesiumViewer): boolean;
  onRetire(listener: () => void): () => void;
}

export interface SunPathDomeOptions {
  /** Site origin (model georef). */
  origin: { longitude: number; latitude: number; height: number };
  /** Dome radius in metres. */
  radius: number;
  /** Studied instant (positions the live sun marker). */
  date: Date;
  dayBounds: [number, number];
  /** Calendar year in the displayed clock. */
  year: number;
  /** Show the hourly analemma figure-eights. */
  showAnalemmas?: boolean;
}

function daylightSegments(samples: Iterable<{ aboveHorizon: boolean; dir: Enu }>): Enu[][] {
  const segments: Enu[][] = [];
  let segment: Enu[] = [];
  for (const { aboveHorizon, dir } of samples) {
    if (aboveHorizon) segment.push(dir);
    else if (segment.length) {
      segments.push(segment);
      segment = [];
    }
  }
  if (segment.length) segments.push(segment);
  return segments;
}

/** Sample the geometric sun path and split it wherever the sun crosses the horizon. */
export function solarDayArc(latitude: number, longitude: number, [start, end]: [number, number]): Enu[][] {
  function sample(ms: number) {
    const { azimuth, altitude } = sunPosition(new Date(ms), latitude, longitude);
    return { altitude, aboveHorizon: altitude >= 0, dir: azimuthAltitudeToEnu(azimuth, altitude) };
  }

  const samples = [sample(start)];
  function append(previous: number, next: number, after: ReturnType<typeof sample>) {
    const before = samples[samples.length - 1];
    if (before.aboveHorizon !== after.aboveHorizon) {
      let low = previous;
      let high = next;
      while (high - low > 1_000) {
        const mid = Math.floor((low + high) / 2);
        if (sample(mid).aboveHorizon === before.aboveHorizon) low = mid;
        else high = mid;
      }
      samples.push(sample(before.aboveHorizon ? low : high));
    }
    samples.push(after);
  }

  for (let previous = start; previous < end - 1;) {
    const next = Math.min(previous + 10 * 60_000, end - 1);
    const before = samples[samples.length - 1];
    const after = sample(next);
    // At a grazing transit both crossings can fall between samples. The
    // sun moves less than 3 degrees in ten minutes. Search only near the
    // horizon, maximising altitude at night and minimising it in daylight.
    if (before.aboveHorizon === after.aboveHorizon && Math.abs(before.altitude) < 3) {
      let lo = previous;
      let hi = next;
      const sign = before.aboveHorizon ? -1 : 1;
      while (hi - lo > 2) {
        const third = Math.floor((hi - lo) / 3);
        if (sign * sample(lo + third).altitude < sign * sample(hi - third).altitude) lo += third;
        else hi -= third;
      }
      const peak = Math.floor((lo + hi) / 2);
      const extremum = sample(peak);
      if (extremum.aboveHorizon !== before.aboveHorizon) {
        append(previous, peak, extremum);
        previous = peak;
      }
    }
    append(previous, next, after);
    previous = next;
  }
  return daylightSegments(samples);
}

const DAY_ARC_COLOR = [255, 200, 40] as const; // warm yellow
const ANALEMMA_COLOR = [120, 170, 255] as const; // cool blue
const GRID_COLOR = [255, 255, 255] as const;
const SUN_COLOR = [255, 230, 120] as const;

/**
 * A self-contained collection of Cesium entities forming the 3D sun-path
 * dome. Construct once for a site/date, then call {@link update} as the
 * studied instant changes (only the sun marker + beam move), and
 * {@link destroy} to remove every entity.
 */
export class SunPathDome {
  private readonly Cesium: CesiumNs;
  private readonly viewer: CesiumViewer;
  private readonly dataSources: InstanceType<typeof import('cesium').DataSourceCollection>;
  private readonly dataSource: InstanceType<typeof import('cesium').CustomDataSource>;
  private readonly options: SunPathDomeOptions;
  private readonly enuToEcef: InstanceType<typeof import('cesium').Matrix4>;
  private sunMarker: InstanceType<typeof import('cesium').Entity> | null = null;
  private sunBeam: InstanceType<typeof import('cesium').Entity> | null = null;
  private destroyed = false;
  private unsubscribeRetire: () => void = () => {};

  /** Build the dome's data source + static geometry and add it to the viewer. */
  constructor(
    Cesium: CesiumNs,
    viewer: CesiumViewer,
    options: SunPathDomeOptions,
    private readonly lifetime?: CesiumViewerLifetime,
  ) {
    this.Cesium = Cesium;
    this.viewer = viewer;
    this.dataSources = viewer.dataSources;
    this.options = options;
    this.dataSource = new Cesium.CustomDataSource('ifc-lite-sun-path');

    const originCart = Cesium.Cartesian3.fromDegrees(
      options.origin.longitude,
      options.origin.latitude,
      options.origin.height,
    );
    this.enuToEcef = Cesium.Transforms.eastNorthUpToFixedFrame(originCart);
    this.unsubscribeRetire = lifetime?.onRetire(() => { this.destroy(); }) ?? (() => {});
    if (this.destroyed) return;

    this.buildStatic();
    this.update(options.date);
    // Await attach, THEN request a render: the viewer runs in requestRenderMode,
    // so a render requested before the data source is attached would paint
    // nothing and the dome would stay invisible until the next camera move.
    this.dataSources
      .add(this.dataSource)
      .then(() => {
        // `add` can resolve after its Viewer retired. The collection may still
        // be live (tests and a source-switch overlap), so remove the late
        // source through that collection without ever touching Scene.
        if (this.destroyed || !this.isLive()) {
          this.detachDataSource();
          return;
        }
        viewer.scene.requestRender();
        console.log('[SunPathDome] built', {
          lat: options.origin.latitude,
          lon: options.origin.longitude,
          height: options.origin.height,
          radius: options.radius,
          entities: this.dataSource.entities.values.length,
        });
      })
      .catch((err) => console.warn('[SunPathDome] failed to add data source:', err));
  }

  /** Map a single ENU direction (unit) at the dome radius to an ECEF position. */
  private enuDirToEcef(dir: Enu, radiusScale = 1): InstanceType<typeof import('cesium').Cartesian3> {
    const r = this.options.radius * radiusScale;
    return this.Cesium.Matrix4.multiplyByPoint(
      this.enuToEcef,
      new this.Cesium.Cartesian3(dir.e * r, dir.n * r, dir.u * r),
      new this.Cesium.Cartesian3(),
    );
  }

  /** Add a polyline entity from a list of ENU directions at the dome radius. */
  private polyline(
    dirs: Enu[],
    rgb: readonly [number, number, number],
    width: number,
  ): void {
    if (dirs.length < 2) return;
    const positions = dirs.map((d) => this.enuDirToEcef(d));
    this.dataSource.entities.add({
      polyline: {
        positions,
        width,
        material: this.Cesium.Color.fromBytes(rgb[0], rgb[1], rgb[2], 235),
        // Draw the dome even where it sits behind terrain / 3D tiles or the
        // model, dimmer, so the full sun path stays legible in 3D.
        depthFailMaterial: this.Cesium.Color.fromBytes(rgb[0], rgb[1], rgb[2], 90),
        arcType: this.Cesium.ArcType.NONE,
      },
    });
  }

  /** Build the geometry that remains fixed while the study time advances. */
  private buildStatic(): void {
    const { origin, dayBounds, year } = this.options;

    // Graticule — altitude rings + azimuth spokes.
    const grat = domeGraticule({ altitudeStep: 15, azimuthStep: 30 });
    for (const ring of grat.altitudeRings) {
      this.polyline(ring.ring, GRID_COLOR, ring.altitude === 0 ? 2 : 1);
    }
    for (const spoke of grat.azimuthSpokes) {
      this.polyline(spoke.arc, GRID_COLOR, 1);
    }

    // Cardinal / ordinal labels on the horizon.
    for (const c of grat.cardinals) {
      this.dataSource.entities.add({
        position: this.enuDirToEcef(c.dir, 1.05),
        label: {
          text: c.label,
          font: '600 14px sans-serif',
          fillColor: this.Cesium.Color.WHITE,
          outlineColor: this.Cesium.Color.BLACK,
          outlineWidth: 2,
          style: this.Cesium.LabelStyle.FILL_AND_OUTLINE,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    }

    // Hourly analemmas (figure-eights) across the year.
    if (this.options.showAnalemmas ?? true) {
      for (const path of analemmaPaths(year, origin.latitude, origin.longitude, { dayStep: 5 })) {
        for (const segment of daylightSegments(path.samples)) {
          this.polyline(segment, ANALEMMA_COLOR, 1);
        }
      }
    }

    // Day arc for the studied date.
    for (const segment of solarDayArc(origin.latitude, origin.longitude, dayBounds)) {
      this.polyline(segment, DAY_ARC_COLOR, 2);
    }
  }

  /** Reposition the live sun marker + beam for a new instant. */
  update(date: Date): void {
    if (this.destroyed || !this.isLive()) return;
    const { origin } = this.options;
    const pos = sunPosition(date, origin.latitude, origin.longitude);
    const dir = azimuthAltitudeToEnu(pos.azimuth, pos.altitude);
    const show = pos.altitude >= 0;
    const sunEcef = this.enuDirToEcef(dir);
    const originEcef = this.enuDirToEcef({ e: 0, n: 0, u: 0 });

    if (!this.sunMarker) {
      this.sunMarker = this.dataSource.entities.add({
        position: sunEcef,
        point: {
          pixelSize: 16,
          color: this.Cesium.Color.fromBytes(SUN_COLOR[0], SUN_COLOR[1], SUN_COLOR[2], 255),
          outlineColor: this.Cesium.Color.fromBytes(255, 140, 0, 255),
          outlineWidth: 3,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      this.sunBeam = this.dataSource.entities.add({
        polyline: {
          positions: [originEcef, sunEcef],
          width: 2,
          material: this.Cesium.Color.fromBytes(SUN_COLOR[0], SUN_COLOR[1], SUN_COLOR[2], 160),
          depthFailMaterial: this.Cesium.Color.fromBytes(SUN_COLOR[0], SUN_COLOR[1], SUN_COLOR[2], 70),
          arcType: this.Cesium.ArcType.NONE,
        },
      });
    } else {
      this.sunMarker.position = new this.Cesium.ConstantPositionProperty(sunEcef);
      if (this.sunBeam?.polyline) {
        this.sunBeam.polyline.positions = new this.Cesium.ConstantProperty([originEcef, sunEcef]);
      }
    }
    if (this.sunMarker.point) {
      this.sunMarker.point.show = new this.Cesium.ConstantProperty(show);
    }
    if (this.sunBeam?.polyline) {
      this.sunBeam.polyline.show = new this.Cesium.ConstantProperty(show);
    }
    if (this.isLive()) this.viewer.scene.requestRender();
  }

  /** Remove every dome entity and detach the data source from the viewer. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribeRetire();
    this.dataSource.entities.removeAll();
    this.detachDataSource();
  }

  private detachDataSource(): void {
    const sources = this.dataSources;
    // During viewer teardown the collection has already claimed all sources.
    // Calling remove after that is a Cesium DeveloperError, not cleanup.
    if (!sources.isDestroyed()) void sources.remove(this.dataSource, true);
  }

  private isLive(): boolean {
    return this.lifetime?.isLive(this.viewer) ?? true;
  }
}
