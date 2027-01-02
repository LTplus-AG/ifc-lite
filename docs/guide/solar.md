# Solar Analysis

IFClite includes pure, dependency-free solar math for BIM sun studies. The `@ifc-lite/solar` package computes solar position, sunrise and sunset times, and 3D sun-path geometry (day arcs, hourly analemmas, and a dome graticule) from just a date and a site latitude/longitude.

The equations are those of the [NOAA solar calculation spreadsheets](https://gml.noaa.gov/grad/solcalc/calcdetails.html). NOAA calls the approximations very good for the years 1800 to 2100. For sunrise and sunset it states an accuracy of 1 minute up to 72 degrees latitude and 10 minutes beyond. It states none for azimuth and altitude.

## Conventions

- **Azimuth** - degrees clockwise from true north, 0 to 360
- **Altitude** - degrees above the horizon (negative when the sun is below it), without atmospheric refraction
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

times.sunrise;    // Date | null (null when the sun does not rise that day)
times.sunset;     // Date | null (null when the sun does not set that day)
times.solarNoon;  // Date, always defined
times.alwaysUp;   // true if the sun neither rises nor sets and stays up
times.alwaysDown; // true if it never rises
```

The UTC calendar day of `date` names the solar day: its noon is 12:00 local mean solar time on that date. Far from Greenwich, sunrise or sunset can therefore fall on the UTC day before or after. Each event uses the position of the sun at the event itself, with the standard refraction-corrected zenith of 90.833 degrees. At the start and end of the midnight sun a day can have a sunrise without a sunset, or the reverse.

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
3. Enable **Shadows**. On a projected model, turn on the 3D World with **OSM Buildings** to include the neighbouring buildings within about 500 m. **Dome** draws the daily arc, hourly paths across the year, and a live sun marker. A manual study location alone cannot align surrounding geometry.
4. Play **Day** to sweep the selected date or **Year** to compare dates at the selected clock time. Daylight-only playback skips darkness and may move the clock to sunrise. Editing a time pauses playback. Close the panel to keep using the compact controls, or turn the study off to restore normal lighting.

### Choose a clock

- **Site time** uses an offline geographic time-zone lookup and the browser’s daylight-saving rules. Check the displayed zone near borders. To override it, enter an IANA name such as `Europe/Zurich` and apply it. Clear the override and apply again to use automatic lookup. The clock shows UTC if no zone is available.
- **Solar time** uses local mean solar time, derived from longitude at four minutes per degree and rounded to a minute. Solar noon can differ from 12:00.
- **UTC** shows the absolute instant without a local offset.

Changing clocks preserves the instant. The timeline covers the entire displayed day, including short and long days. A typed time in a spring-forward gap is rejected. During a repeated hour, typing selects the first occurrence and the slider can reach both. The readout identifies polar day and night when sunrise and sunset are absent.

For example, compare 09:00, solar noon and 15:00 on 21 June and 21 December with the same roof view. Check the world layer has loaded before interpreting an unshaded roof. OSM coverage, heights, terrain alignment and shadow-map resolution all affect the result. Use this visual comparison for design review. Estimating photovoltaic yield also requires irradiance, weather and system data.

See the [package README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/solar) for the full API reference.

## Solar analysis in the viewer

Open **Analyze → Solar analysis** with an IFC model loaded, or choose **Analyse exposure** from the Sun study controls.

1. Check the site, north direction and time zone. Confirm any assumed north direction. Select the participating models. Hidden geometry in those models still casts shadows. IFC triangles are opaque. Every new study also requires an OSM building extract and terrain data.
2. Choose automatic roof detection or select elements in the viewer. Set the year, full year or individual month, grid spacing and time interval. Smaller intervals and finer grids increase calculation time.
3. Optionally load a local hourly EnergyPlus weather file (EPW) with 8,760 or 8,784 records from a station within 50 km. Check the station name, distance and standard time offset. Without weather, the study still produces sun and shadow hours.
4. In **Surroundings**, choose **Load surroundings**. Verify the acquisition time and ground position. See the coverage guidance below.
5. Choose **Review surfaces**. Check the areas and deselect unwanted faces, including overlapping finishes. Choose **Calculate**. You can cancel the worker from the panel.
6. In **Results**, change the metric, select a surface and inspect the plan. The table reports area-weighted values. Shadow hours count obstruction of direct sunlight while the sun faces the surface. Night and back-facing hours are excluded. Use **Inspect shadows** for a separate live view.

### Buildings, ground and horizon

The calculation uses a fixed scene in the solar WebAssembly worker. Moving the camera, hiding map layers or changing Cesium tile detail does not change it. For live shadow inspection, Cesium uses its own visible geometry and can look different.

!!! note "Separate from Site Context and headless `--solar-shadow`"
    Viewer Solar analysis loads its own surroundings directly from Overpass and Mapzen Terrarium, independent of the Mapterhorn, Overture, and national terrain/building layers in [Site Context](site-context.md). For headless CI or batch shadow-occlusion checks over explicit meshes, run `ifc-lite site-context --solar-shadow request.json --out report.json` (see [Neighborhood solar and shadow occlusion](site-context.md#neighborhood-solar-and-shadow-occlusion) for an example `request.json`).

- **Load surroundings** sends the site coordinates and building radius to Overpass. Mapzen Terrarium requests to AWS reveal the tile area. No IFC file is sent. Alternatively, select a local OpenStreetMap JSON extract containing coordinates for all ways and relation members. Overpass JSON with `out geom` and OSM map JSON with referenced nodes are supported. Local building files still require terrain tiles. Verify the file covers the chosen radius.
- If a provider fails, retry later or reuse the surroundings of a matching saved study. The calculation cannot proceed with a missing source. An empty OSM extract can mean there are no mapped buildings or that coverage is incomplete.
- The building radius ranges from 100 m to 2 km. The near elevation grid spans a square with half-width 500 m to 5 km. The far grid extends to 10–80 km. The 720-direction horizon chart uses one representative observation height for review. The calculation traces rays from each roof sample against both terrain meshes, with Earth curvature applied to the distant grid. The grid spacing shown in the panel describes sampling. Source data may be coarser.
- Check the north-up map against the actual site. The ground anchor uses the storey nearest zero within the model bounds or the lower bound. **Adjust ground position** sets the viewer-space point corresponding to the sampled terrain elevation at the site. Y is vertical. Verify alignment for offset, federated or manually located models.
- Check building parts, estimated heights and detected duplicates. Height and level tags are used where available. The mesher supports flat, gabled and skillion roofs and approximates other forms as flat. Exclude unwanted buildings or edit heights in metres. The map and calculation use the revised geometry.
- Separate layers show hours blocked by IFC, OSM buildings and terrain. The first obstruction along each ray receives the shadow hours. AC loss by source divides the difference from unshaded reference output in proportion to blocked irradiance. These layers describe a reference module at each sample, so do not sum all grid cells as a system loss.

Building data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). See [Mapzen terrain source credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

### Weather and panel placement

The geometry schedule uses the site's civil clock. Weather follows the station's fixed standard time. If the weather file lacks February 29, a leap-year study estimates that day using February 28 weather and February 29 sun positions. A non-leap study skips February 29 records. Total irradiation includes direct sunlight, isotropic diffuse sky radiation and ground reflection with an albedo of 0.2.

Open **Panels** after a weather-backed calculation. Set the module dimensions, power, target count, edge setback and gap. Optimisation searches both orientations on each eligible face. Use the roof plan to edit placements. Manual edits pin modules during subsequent optimisation. Exclude surfaces where installation is unsuitable.

The AC layer uses a 430 W reference module with a 400 W inverter limit, a temperature coefficient of −0.35%/°C, 10% system loss and 96% inverter efficiency. The layout estimate scales by module rating. Treat the result as a screening estimate. Check real obstructions, structure, access, wiring and equipment separately.

### Save, compare and export

Use **Saved studies** to save the result, layout and camera view in this browser. Reusing a name replaces that entry. The library holds up to 32 entries, subject to browser storage limits. Saved studies retain OSM geometry, elevation grids, a source hash, height edits, exclusions and the horizon. Choose **Reuse saved surroundings** to run another study of that site without new map requests. Reload the EPW to recompute weather-dependent results. Older IFC-only results are labelled in Results. Reload the same source models and placements to restore the overlay. A study whose identity or site cannot be matched remains available as a snapshot.

Choose **Compare** on a saved entry to see matching roof plans on the same colour scale. Use matching periods, grids and time steps. To compare the same layout under new weather, use **Use comparison positions** in the panel editor.

Under **Export**, select PDF or offline HTML for maps and summaries, CSV for cell and surface values, or JSON for a structured report. Model identifiers and site coordinates are optional. Large visual maps may aggregate cells. CSV and JSON preserve cell resolution.
