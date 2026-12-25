# @ifc-lite/solar

Solar position, sunrise/sunset and 3D sun-path geometry for IFC-Lite.

Pure, dependency-free math. Given a site latitude/longitude and an instant it
computes where the sun is, and generates the sampled curves that make up a 3D
**sun-path dome** — the day arc, the hourly analemmas, and the static
graticule (altitude rings, azimuth spokes, compass labels).

Outputs are renderer-agnostic: plain angles plus **ENU unit vectors**
(east / north / up), matching the IFC + Cesium georeferencing convention used
by the viewer, so a renderer only multiplies by a dome radius and adds the
site origin.

## Installation

```bash
npm install @ifc-lite/solar
```

## Usage

```ts
import { sunPosition, sunTimes, dayPath, analemmaPaths, domeGraticule } from '@ifc-lite/solar';

// Where is the sun right now at this site?
const { azimuth, altitude } = sunPosition(new Date(), 51.4769, -0.0005);

// Sunrise / sunset / solar noon for the day.
const { sunrise, sunset, solarNoon } = sunTimes(new Date(), 51.4769, -0.0005);

// Geometry for a 3D dome.
const arc        = dayPath(new Date(), 51.4769, -0.0005);   // today's path
const analemmas  = analemmaPaths(2024, 51.4769, -0.0005);   // hourly figure-eights
const graticule  = domeGraticule();                          // rings + spokes + 8 compass labels
```

- `sunTimes` returns `sunrise` / `sunset` as `null` on days the sun never
  rises or never sets, with `alwaysUp` / `alwaysDown` flags. The UTC date names
  the solar day: its noon is 12:00 local mean solar time on that date. At the start
  and end of the midnight sun only one of the two can be `null`.
- `dayPath` samples the UTC calendar day of `date` every `stepMinutes`
  (default 10); `analemmaPaths` walks the year every `dayStep` days
  (default 5). By default `dayPath` drops below-horizon samples and
  `analemmaPaths` drops hours that never rise above the horizon; pass
  `aboveHorizonOnly: false` to keep them. Each sample carries `time`, an ENU
  `dir` and `aboveHorizon`.
- `domeGraticule({ altitudeStep, azimuthStep, resolution })` defaults to
  rings every 15°, spokes every 30° and 5° arc resolution, plus the horizon ring.
- `azimuthAltitudeToEnu`, `solarGeometry`, `sunPositionFromGeometry` and
  `toJulianDay` expose the building blocks.

## Accuracy

Uses the equations of the
[NOAA solar calculation spreadsheets](https://gml.noaa.gov/grad/solcalc/calcdetails.html),
based on Meeus. NOAA calls the approximations very good for the years 1800 to 2100
and states an accuracy for sunrise and sunset: 1 minute up to 72° latitude, 10 minutes
beyond. It states none for azimuth and altitude. Tests compare the results with
values NOAA publishes.

Altitude is geometric, without atmospheric refraction. Sunrise and sunset include
it: they are the moments when the centre of the sun is 0.833° below the horizon.

## Conventions

- **Azimuth**: degrees clockwise from true north (N = 0°, E = 90°, S = 180°, W = 270°).
- **Altitude**: degrees above the horizon (negative below).
- **Time**: a JavaScript `Date`, interpreted as the absolute UTC instant
  (`getTime()`), so callers never reason about the host timezone.

## Docs

See the [ifc-lite docs](https://ifclite.dev/docs/) and the
[API Reference](https://ifclite.dev/docs/api/typescript/).

## License

MPL-2.0
