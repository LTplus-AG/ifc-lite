// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[path = "schedule_position.rs"]
mod position;

const MINUTE: f64 = 60_000.0;
const HOUR: f64 = 60.0 * MINUTE;
const DAY: f64 = 24.0 * HOUR;
// The viewer sends one span per civil day of at most one calendar year
// (366, plus a DST-split date). Two years of headroom bounds the samples
// (each span may expand to 2,880) without refusing any real study (#14048 S5C5).
const MAX_DAYS: usize = 2 * 366;

#[derive(Deserialize)]
struct Site {
    latitude: f64,
    longitude: f64,
    east: [f64; 3],
    north: [f64; 3],
}

#[derive(Deserialize)]
struct Weather {
    latitude: Option<f64>,
    longitude: Option<f64>,
    offset: f64,
    dni: Vec<Value>,
    dhi: Vec<Value>,
    ghi: Vec<Value>,
    temperature: Vec<Value>,
    wind: Vec<Value>,
}

#[derive(Deserialize)]
struct Input {
    site: Site,
    year: f64,
    month: f64,
    minutes: f64,
    weather: Option<Weather>,
    days: Vec<[f64; 2]>,
}

#[derive(Serialize)]
struct DaylightSample {
    direction: [f64; 3],
    hours: f64,
}

#[derive(Serialize)]
struct EnergySample {
    direction: Option<[f64; 3]>,
    hours: f64,
    dni: f64,
    dhi: f64,
    ghi: f64,
    temperature: f64,
    wind: f64,
}

#[derive(Serialize)]
struct Schedule {
    daylight: Vec<DaylightSample>,
    #[serde(skip_serializing_if = "Option::is_none")]
    energy: Option<Vec<EnergySample>>,
}

pub fn schedule(input: &Value) -> Result<Value, String> {
    let input = Input::deserialize(input).map_err(|error| error.to_string())?;
    if input.year.fract() != 0.0
        || !(100.0..=9998.0).contains(&input.year)
        || input.month.fract() != 0.0
        || !(0.0..=12.0).contains(&input.month)
    {
        return Err("Invalid solar study year or month".into());
    }
    if !(1.0..=60.0).contains(&input.minutes) || input.minutes.fract() != 0.0 {
        return Err("Invalid solar study sample minutes".into());
    }
    if input.site.latitude.abs() > 90.0 || input.site.longitude.abs() > 180.0 {
        return Err("Invalid solar study site coordinates".into());
    }
    if input.days.len() > MAX_DAYS {
        return Err(format!("Solar study has more than {MAX_DAYS} civil days"));
    }

    let mut daylight = Vec::new();
    for [start, end] in input.days {
        // JavaScript Date supports UTC instants within 100 million days of the epoch.
        if start > end
            || end - start > 2.0 * DAY
            || start.abs().max(end.abs()) > 100_000_000.0 * DAY
        {
            return Err("Invalid solar study civil day bounds".into());
        }
        let mut from = start;
        while from < end {
            let to = end.min(from + input.minutes * MINUTE);
            if let Some(direction) = position::sunlight((from + to) / 2.0, &input.site) {
                daylight.push(DaylightSample {
                    direction,
                    hours: (to - from) / HOUR,
                });
            }
            from = to;
        }
    }
    let energy = input
        .weather
        .as_ref()
        .map(|weather| {
            energy_schedule(
                &input.site,
                input.year as u32,
                input.month as usize,
                input.minutes,
                weather,
            )
        })
        .transpose()?;
    serde_json::to_value(Schedule { daylight, energy }).map_err(|error| error.to_string())
}

fn energy_schedule(
    site: &Site,
    year: u32,
    month: usize,
    minutes: f64,
    weather: &Weather,
) -> Result<Vec<EnergySample>, String> {
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let length = weather.dni.len();
    if (length != 8760 && length != 8784)
        || [
            &weather.dhi,
            &weather.ghi,
            &weather.temperature,
            &weather.wind,
        ]
        .iter()
        .any(|values| values.len() != length)
        || weather.offset.abs() > 14.0
    {
        return Err("Invalid hourly EPW coverage or standard offset".into());
    }
    let (first, last) = if month == 0 {
        (0, days.iter().sum::<usize>() * 24)
    } else {
        let first = days[..month - 1].iter().sum::<usize>() * 24;
        (first, first + days[month - 1] * 24)
    };
    let year_start = (days_before_year(year) - days_before_year(1970)) as f64 * DAY;
    let missing_leap_day = leap && length == 8760;
    let extra_leap_day = !leap && length == 8784;
    let leap_day = (31 + 28) * 24;
    let mut samples = Vec::new();
    for hour in first..last {
        // Repeat Feb 28 weather for a missing Feb 29, with actual Feb 29 sun positions.
        let row = if missing_leap_day && hour >= leap_day {
            hour - 24
        } else if extra_leap_day && hour >= leap_day {
            hour + 24
        } else {
            hour
        };
        let [dni, dhi, ghi, temperature, wind] = [
            &weather.dni,
            &weather.dhi,
            &weather.ghi,
            &weather.temperature,
            &weather.wind,
        ]
        .map(|values| values[row].as_f64().unwrap_or(f64::NAN));
        let values = [dni, dhi, ghi, temperature, wind];
        if values.iter().any(|value| !value.is_finite())
            || [dni, dhi, ghi, wind].iter().any(|&value| value < 0.0)
        {
            return Err(format!("Invalid EPW values at hour {}", row + 1));
        }
        if dni == 0.0 && dhi == 0.0 && ghi == 0.0 {
            continue;
        }

        let utc_start = year_start + hour as f64 * HOUR - weather.offset * HOUR;
        let begin = samples.len();
        let sunlit_hours = push_hour(&mut samples, site, utc_start, minutes, values);
        // A nearby station can see dawn before the site (or dusk after it).
        // Keep diffuse and global radiation, without inventing a site beam.
        if dni > 0.0 && sunlit_hours == 0.0 {
            // The original row was already checked on Feb 28. Its synthetic
            // repeat can fall outside Feb 29 daylight.
            if missing_leap_day && (leap_day..leap_day + 24).contains(&hour) {
                continue;
            }
            if station_sees_sun(site, weather, utc_start) {
                continue;
            }
            return Err(format!(
                "Positive DNI during a fully dark hour at the study site (EPW hour {})",
                row + 1
            ));
        }
        if sunlit_hours > 0.0 {
            for sample in &mut samples[begin..] {
                if sample.direction.is_some() {
                    sample.dni = dni / sunlit_hours;
                }
            }
        }
    }
    Ok(samples)
}

// Sample one EPW hour in `minutes` steps, split at horizon crossings. The
// beam is assigned once the hour's sunlit time is known. Returns that time.
fn push_hour(
    samples: &mut Vec<EnergySample>,
    site: &Site,
    utc_start: f64,
    minutes: f64,
    [dni, dhi, ghi, temperature, wind]: [f64; 5],
) -> f64 {
    let mut sunlit_hours = 0.0;
    let mut minute = 0.0;
    while minute < 60.0 {
        let end = 60.0_f64.min(minute + minutes);
        let from = utc_start + minute * MINUTE;
        let to = utc_start + end * MINUTE;
        let (cuts, count) = if dni > 0.0 {
            horizon_cuts(from, to, site, 0.)
        } else {
            ([from, to, to, to], 2)
        };
        for span in cuts[..count].windows(2) {
            let [start, finish] = [span[0], span[1]];
            let hours = (finish - start) / HOUR;
            let direction = if dni > 0.0 {
                position::sunlight((start + finish) / 2.0, site)
            } else {
                None
            };
            if direction.is_some() {
                sunlit_hours += hours;
            }
            samples.push(EnergySample {
                direction,
                hours,
                dni: 0.0,
                dhi,
                ghi,
                temperature,
                wind,
            });
        }
        minute = end;
    }
    sunlit_hours
}

// Whether the weather station (or the site, without station coordinates)
// has the sun above the apparent horizon during this hour.
fn station_sees_sun(site: &Site, weather: &Weather, utc_start: f64) -> bool {
    // Match the 90.833° sunrise zenith in packages/solar. Refraction
    // and the solar disc affect measurement validity, not ray directions.
    const APPARENT_HORIZON: f64 = -0.833;
    let station = match (weather.latitude, weather.longitude) {
        (Some(latitude), Some(longitude)) => Site { latitude, longitude, ..*site },
        _ => Site { ..*site },
    };
    let (cuts, count) = horizon_cuts(utc_start, utc_start + HOUR, &station, APPARENT_HORIZON);
    cuts[..count].windows(2).any(|w| {
        position::coordinates((w[0] + w[1]) / 2., &station).0 > APPARENT_HORIZON
    })
}

// Split a nominal energy step at horizon crossings so each direction represents
// only its sunlit span. Diffuse and reflected energy still use every span.
fn horizon_cuts(from: f64, to: f64, site: &Site, horizon: f64) -> ([f64; 4], usize) {
    let above = |time| position::coordinates(time, site).0 > horizon;
    let middle = (from + to) / 2.0;
    let mut cuts = [from, to, to, to];
    let mut count = 1;
    let mut points =
        [from, middle, to].map(|time| (time, above(time)));
    // Near a polar sunrise or sunset, both crossings can fall on one side
    // of the midpoint. Search for the opposite extreme even for sub-minute gaps.
    let lit = points[0].1;
    if site.latitude.abs() > 65.0 && points.iter().all(|p| p.1 == lit) {
        let mut low = from;
        let mut high = to;
        let score = |t| {
            let altitude = position::coordinates(t, site).0;
            if lit {
                -altitude
            } else {
                altitude
            }
        };
        while high - low > 1.0 {
            let third = (high - low) / 3.0;
            if score(low + third) < score(high - third) {
                low += third;
            } else {
                high -= third;
            }
        }
        let probe = (low + high) / 2.0;
        points[1] = (probe, above(probe));
    }
    for pair in points.windows(2) {
        let [(mut low, lit), (mut high, end_lit)] = [pair[0], pair[1]];
        if lit == end_lit {
            continue;
        }
        while high - low > 1.0 {
            let midpoint = (low + high) / 2.0;
            if above(midpoint) == lit {
                low = midpoint;
            } else {
                high = midpoint;
            }
        }
        let crossing = (low + high) / 2.0;
        if crossing > cuts[count - 1] && crossing < to {
            cuts[count] = crossing;
            count += 1;
        }
    }
    cuts[count] = to;
    (cuts, count + 1)
}

fn days_before_year(year: u32) -> i64 {
    let year = i64::from(year) - 1;
    365 * year + year / 4 - year / 100 + year / 400
}

#[cfg(test)]
#[path = "schedule_tests.rs"]
mod tests;
