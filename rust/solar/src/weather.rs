// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use serde::Serialize;
use serde_json::Value;

const DAYS: [usize; 12] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const HOURS: usize = 8760;
const HEADERS: [&str; 8] = [
    "LOCATION",
    "DESIGN CONDITIONS",
    "TYPICAL/EXTREME PERIODS",
    "GROUND TEMPERATURES",
    "HOLIDAYS/DAYLIGHT SAVINGS",
    "COMMENTS 1",
    "COMMENTS 2",
    "DATA PERIODS",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Weather {
    station: String,
    latitude: f64,
    longitude: f64,
    offset: f64,
    distance_km: f64,
    dni: Vec<f64>,
    dhi: Vec<f64>,
    ghi: Vec<f64>,
    temperature: Vec<f64>,
    wind: Vec<f64>,
}

pub fn weather(input: &Value) -> Result<Value, String> {
    let site = &input["site"];
    let coordinate = |key: &str, limit: f64| {
        site[key]
            .as_f64()
            .filter(|value| value.abs() <= limit)
            .ok_or("Invalid solar study site coordinates")
    };
    let latitude = coordinate("latitude", 90.0)?;
    let longitude = coordinate("longitude", 180.0)?;
    let text = input["text"].as_str().ok_or("Expected EPW text")?;
    serde_json::to_value(parse_weather(text, latitude, longitude)?)
        .map_err(|error| error.to_string())
}

fn parse_weather(
    text: &str,
    site_latitude: f64,
    site_longitude: f64,
) -> Result<Weather, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text).trim_end();
    let mut lines = text.split_inclusive(['\r', '\n']).peekable();
    let mut records = std::iter::from_fn(|| {
        let line = lines.next()?;
        // A CRLF pair represents one line break.
        if line.ends_with('\r') && lines.peek() == Some(&"\n") {
            lines.next();
        }
        Some(line.trim_end_matches(['\r', '\n']))
    })
    .peekable();

    let mut headers = Vec::with_capacity(HEADERS.len());
    for (index, name) in HEADERS.into_iter().enumerate() {
        let line = records.next().unwrap_or_default();
        let mut quoted = false;
        let fields: Vec<_> = line
            .split(|c| {
                if matches!(name, "LOCATION" | "DATA PERIODS") && c == '"' {
                    quoted = !quoted;
                }
                c == ',' && !quoted
            })
            .map(|field| {
                let field = field.trim();
                field.strip_prefix('"').and_then(|v| v.strip_suffix('"')).unwrap_or(field)
            })
            .collect();
        if quoted {
            return Err(format!("EPW row {}: unterminated quoted field", index + 1));
        }
        if !fields[0].eq_ignore_ascii_case(name) {
            return Err(format!("EPW row {}: expected {name} header", index + 1));
        }
        headers.push(fields);
    }
    let location = &headers[0];
    let station = location
        .get(1) // not-an-attribute
        .copied()
        .filter(|name| !name.is_empty())
        .ok_or("EPW row 1: missing station name")?;
    let latitude = read_number(location, 6, 1, "station latitude", -90.0, 90.0)?;
    let longitude = read_number(location, 7, 1, "station longitude", -180.0, 180.0)?;
    let offset = read_number(location, 8, 1, "standard UTC offset", -12.0, 14.0)?;
    read_number(location, 9, 1, "station elevation", -1000.0, 9999.0)?;
    let period = &headers[7];
    if period.get(1) != Some(&"1") // not-an-attribute
        || period.get(2) != Some(&"1") // not-an-attribute
        || !period
            .get(5) // not-an-attribute
            .and_then(|s| s.split_once('/'))
            .is_some_and(|(a, b)| matches!(a.trim(), "1" | "01") && matches!(b.trim(), "1" | "01"))
        || !period
            .get(6) // not-an-attribute
            .and_then(|s| s.split_once('/'))
            .is_some_and(|(a, b)| a.trim() == "12" && b.trim() == "31")
    {
        return Err(
            "EPW row 8: expected one hourly data period from January 1 to December 31".into(),
        );
    }
    let radians = std::f64::consts::PI / 180.0;
    let haversine = ((site_latitude - latitude) * radians / 2.0).sin().powi(2)
        + (site_latitude * radians).cos()
            * (latitude * radians).cos()
            * ((site_longitude - longitude) * radians / 2.0).sin().powi(2);
    let distance_km = 12742.0 * haversine.min(1.0).sqrt().asin();
    if distance_km > 50.0 {
        return Err(format!(
            "EPW station is {distance_km:.1} km from the site (limit 50 km)"
        ));
    }

    let mut weather = Weather {
        station: station.replace(r#""""#, "\""),
        latitude,
        longitude,
        offset,
        distance_km,
        dni: Vec::with_capacity(HOURS),
        dhi: Vec::with_capacity(HOURS),
        ghi: Vec::with_capacity(HOURS),
        temperature: Vec::with_capacity(HOURS),
        wind: Vec::with_capacity(HOURS),
    };
    read_hours(&mut weather, records)?;
    Ok(weather)
}

fn read_hours<'a>(
    weather: &mut Weather,
    mut records: std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<(), String> {
    let mut row = HEADERS.len() + 1;
    let mut minute_convention = None;
    for (month_index, days) in DAYS.into_iter().enumerate() {
        let month = month_index + 1;
        for day in 1..=days + usize::from(month == 2) {
            // Source years in a TMY can vary. The date sequence defines coverage.
            if month == 2
                && day == 29
                && !records.peek().is_some_and(|line| {
                    let mut fields = line.split(',').skip(1);
                    fields
                        .next()
                        .and_then(|field| field.trim().parse::<f64>().ok())
                        == Some(2.0)
                        && fields
                            .next()
                            .and_then(|field| field.trim().parse::<f64>().ok())
                            == Some(29.0)
                })
            {
                break;
            }
            for hour in 1..=24 {
                let fields: Vec<_> = records.next().unwrap_or_default().split(',').collect();
                if fields.len() != 35 {
                    return Err(format!("EPW row {row}: expected 35 fields in a complete hourly year (8760 or 8784 hours)"));
                }
                let year = read_number(&fields, 0, row, "year", 1.0, 9999.0)?;
                if year.fract() != 0.0 {
                    return Err(format!("EPW row {row}: expected an integer year"));
                }
                for (column, name, expected) in
                    [(1, "month", month), (2, "day", day), (3, "hour", hour)]
                {
                    let expected_number = expected as f64;
                    read_number(
                        &fields,
                        column,
                        row,
                        &format!("{name} (expected {expected})"),
                        expected_number,
                        expected_number,
                    )?;
                }
                let minute = read_number(&fields, 4, row, "minute", 0.0, 60.0)?;
                if (minute != 0.0 && minute != 60.0)
                    || minute != *minute_convention.get_or_insert(minute)
                {
                    return Err(format!(
                        "EPW row {row}: expected a consistent hourly minute of 0 or 60"
                    ));
                }
                weather
                    .ghi
                    .push(read_number(&fields, 13, row, "GHI", 0.0, 2000.0)?);
                weather
                    .dni
                    .push(read_number(&fields, 14, row, "DNI", 0.0, 2000.0)?);
                weather
                    .dhi
                    .push(read_number(&fields, 15, row, "DHI", 0.0, 2000.0)?);
                weather.temperature.push(read_number(
                    &fields,
                    6,
                    row,
                    "dry-bulb temperature",
                    -70.0,
                    70.0,
                )?);
                weather
                    .wind
                    .push(read_number(&fields, 21, row, "wind speed", 0.0, 60.0)?);
                row += 1;
            }
        }
    }
    if records.next().is_some() {
        return Err(format!(
            "EPW row {row}: unexpected data after {} hours",
            weather.dni.len()
        ));
    }
    Ok(())
}

fn read_number(
    fields: &[&str],
    column: usize,
    row: usize,
    name: &str,
    minimum: f64,
    maximum: f64,
) -> Result<f64, String> {
    fields
        .get(column)
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|value| (minimum..=maximum).contains(value))
        .ok_or_else(|| format!("EPW row {row}: missing or implausible {name}"))
}

#[cfg(test)]
#[path = "weather_tests.rs"]
mod tests;
