# Solar Analysis

IFClite includes pure, dependency-free solar math for BIM sun studies. The `@ifc-lite/solar` package computes solar position, sunrise and sunset times, and 3D sun-path geometry (day arcs, hourly analemmas, and a dome graticule) from just a date and a site latitude/longitude.

Accuracy is about 0.01 degrees for the years 1900 to 2100, using the NOAA algorithms (truncated Meeus/VSOP).

## Conventions

- **Azimuth** - degrees clockwise from true north, 0 to 360
- **Altitude** - degrees above the horizon (negative when the sun is below it)
- **Dates** - a `Date` is treated as an absolute UTC instant; latitude is north-positive, longitude east-positive, both plain numbers (there is no location object type)
- **Geometry** - all path generators return unit direction vectors in ENU (east, north, up) as `{ e, n, u }`; a renderer scales them by a dome radius and adds the site origin

## Quick Start

### Sun Position

```typescript
import { sunPosition } from '@ifc-lite/solar';

// sunPosition(date: Date, latitude: number, longitude: number): SunPosition
const pos = sunPosition(new Date('2024-06-21T12:00:00Z'), 51.4769, -0.0005);

pos.azimuth;        // degrees clockwise from true north (0-360)
pos.altitude;       // degrees above the horizon
pos.declination;    // solar declination in degrees
pos.equationOfTime; // apparent minus mean solar time, in minutes
```

### Sunrise and Sunset

```typescript
import { sunTimes } from '@ifc-lite/solar';

// sunTimes(date: Date, latitude: number, longitude: number): SunTimes
const times = sunTimes(new Date('2024-06-21T12:00:00Z'), 51.4769, -0.0005);

times.sunrise;    // Date | null (null during polar night)
times.sunset;     // Date | null (null during midnight sun)
times.solarNoon;  // Date, always defined
times.alwaysUp;   // true if the sun never sets that UTC day
times.alwaysDown; // true if it never rises
```

Times are computed for the UTC calendar day containing `date`, with the standard refraction-corrected zenith of 90.833 degrees.

## Worked Example: Sun Position and Sun-Path Geometry

```typescript
import {
  sunPosition,
  dayPath,
  analemmaPaths,
  domeGraticule,
  azimuthAltitudeToEnu,
} from '@ifc-lite/solar';

const lat = 51.4769;   // degrees north
const lon = -0.0005;   // degrees east
const date = new Date('2024-06-21T12:00:00Z');

// 1. Where is the sun right now?
const { azimuth, altitude } = sunPosition(date, lat, lon);

// 2. Turn the angles into a renderable direction
const dir = azimuthAltitudeToEnu(azimuth, altitude); // { e, n, u } unit vector
// worldPos = siteOrigin + dir * domeRadius

// 3. The day arc: an ordered morning-to-evening polyline of SunSample
const arc = dayPath(date, lat, lon, {
  stepMinutes: 10,       // default 10
  aboveHorizonOnly: true // default true: drop below-horizon samples
});
// each sample: { time, azimuth, altitude, dir: { e, n, u }, aboveHorizon, ... }

// 4. Hourly analemmas for a whole year (note: first argument is a YEAR, not a Date)
const analemmas = analemmaPaths(2024, lat, lon, { dayStep: 5 });
// one AnalemmaPath { hour, samples } per clock hour with above-horizon samples

// 5. A static dome reference grid (site and date independent)
const grid = domeGraticule({ altitudeStep: 15, azimuthStep: 30, resolution: 5 });
// grid.altitudeRings: { altitude, ring: Enu[] }[]
// grid.azimuthSpokes: { azimuth, arc: Enu[] }[]
// grid.cardinals:     { label, dir: Enu }[]  (N, NE, E, ...)
```

All geometry functions return plain data (ENU unit vectors), not renderer buffers, so the package works with any 3D engine.

## API Summary

| Export | Description |
|--------|-------------|
| `sunPosition(date, latitude, longitude)` | Azimuth, altitude, declination, equation of time |
| `sunPositionFromGeometry(date, lat, lon, declination, equationOfTime)` | Fast variant for per-day loops that already computed geometry |
| `solarGeometry(date)` | Date-only declination and equation of time |
| `toJulianDay(date)` | Julian day number |
| `sunTimes(date, latitude, longitude)` | Sunrise, sunset, solar noon, polar flags |
| `azimuthAltitudeToEnu(azimuthDeg, altitudeDeg)` | Angles to ENU unit vector |
| `dayPath(date, latitude, longitude, options?)` | Sun arc for one day as `SunSample[]` |
| `analemmaPaths(year, latitude, longitude, options?)` | Hourly figure-eight paths for a year |
| `domeGraticule(options?)` | Altitude rings, azimuth spokes, compass cardinals |

Key types: `SunPosition`, `SunTimes`, `Enu`, `SunSample`, `DayPathOptions`, `AnalemmaPath`, `AnalemmaOptions`, `Graticule`, `GraticuleOptions`.

## Study shadows in the viewer

Open **View → Sun study** or search for **Sun study** in the command palette. The same controls are available in **Environment**. For a roof study, frame the roof once and keep the camera fixed as you compare dates.

1. Check the coordinates and clock. The viewer uses the projected model anchor first. Without one, it can use the anchor model’s `IfcSite.RefLatitude`, `IfcSite.RefLongitude` and `IfcGeometricRepresentationContext.TrueNorth`. If north is missing, check the assumed model +Y direction. You can enter a study location and the clockwise angle from +Y toward +X, or pick a point on the map when external maps are enabled. These settings leave the IFC file unchanged.
2. Set the date and time to the minute or scrub the timeline. **Today** keeps the displayed time. **Now** jumps to the current instant. The seasonal shortcuts use approximate dates (20 March, 21 June, 22 September and 21 December). Sunrise, solar noon and sunset jump to calculated events for the displayed day.
3. Enable **Shadows**. On a projected model, turn on **OSM Buildings** to include neighbouring buildings in the Cesium world view. **Dome** draws the daily arc, hourly paths across the year, and a live sun marker. A manual study location alone cannot align surrounding geometry.
4. Play **Day** to sweep the selected date or **Year** to compare dates at the selected clock time. Daylight-only playback skips darkness and may move the clock to sunrise. Editing a time pauses playback. Close the panel to keep using the compact controls, or turn the study off to restore normal lighting.

### Choose a clock

- **Site time** uses an offline geographic time-zone lookup and the browser’s daylight-saving rules. Check the displayed zone near borders. To override it, enter an IANA name such as `Europe/Zurich` and apply it. Clear the override and apply again to use automatic lookup. The clock shows UTC if no zone is available.
- **Solar time** uses local mean solar time, derived from longitude at four minutes per degree and rounded to a minute. Solar noon can differ from 12:00.
- **UTC** shows the absolute instant without a local offset.

Changing clocks preserves the instant. The timeline covers the entire displayed day, including short and long days. A typed time in a spring-forward gap is rejected. During a repeated hour, typing selects the first occurrence and the slider can reach both. The readout identifies polar day and night when sunrise and sunset are absent.

For example, compare 09:00, solar noon and 15:00 on 21 June and 21 December with the same roof view. Check the world layer has loaded before interpreting an unshaded roof. OSM coverage, heights, terrain alignment and shadow-map resolution all affect the result. Use this visual comparison for design review. Estimating photovoltaic yield also requires irradiance, weather and system data.

See the [package README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/solar) for the full API reference.
