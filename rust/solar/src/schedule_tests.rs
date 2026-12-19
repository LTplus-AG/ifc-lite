// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{schedule, HOUR};
use serde_json::{json, Value};

fn site() -> Value {
    json!({
        "latitude": 47.37, "longitude": 8.54,
        "east": [1, 0, 0], "north": [0, 0, -1], "zone": "Europe/Zurich"
    })
}

#[test]
fn daylight_uses_sample_midpoint_and_viewer_directions() {
    let result = schedule(&json!({
        "site": site(), "year": 2024, "month": 3, "minutes": 60,
        "days": [[1710935100000_i64, 1710936900000_i64]]
    }))
    .unwrap();
    let daylight = result["daylight"].as_array().unwrap();
    assert_eq!(daylight.len(), 1);
    assert_eq!(daylight[0]["hours"], 0.5);
    // TypeScript solar-position.ts at 2024-03-20 12:00 UTC.
    let expected = [-0.1169706560921731, 0.6744979219964441, 0.7289515888149537];
    for (actual, expected) in daylight[0]["direction"]
        .as_array()
        .unwrap()
        .iter()
        .zip(expected)
    {
        assert!((actual.as_f64().unwrap() - expected).abs() < 1e-12);
    }
    assert!(result.get("energy").is_none());
}

#[test]
fn daylight_preserves_short_long_and_empty_supplied_days() {
    let start = 1717200000000.0; // June at the north pole has continuous sunlight.
    let result = schedule(&json!({
        "site": {"latitude": 90, "longitude": 0, "east": [1, 0, 0], "north": [0, 0, -1]},
        "year": 2024, "month": 6, "minutes": 60,
        "days": [[start, start + 23.0 * HOUR], [start + 23.0 * HOUR, start + 48.0 * HOUR],
                 [start + 48.0 * HOUR, start + 48.0 * HOUR]]
    }))
    .unwrap();
    let daylight = result["daylight"].as_array().unwrap();
    assert_eq!(daylight.len(), 48);
    assert!(daylight.iter().all(|sample| sample["hours"] == 1.0));
}

#[test]
fn leap_study_aligns_tmy_rows_and_conserves_hourly_beam_at_sunrise() {
    let mut dni = vec![0; 8760];
    let march_first = (31 + 28) * 24;
    // Local standard hour 07:00 at UTC+1 starts at 06:00 UTC.
    dni[march_first + 7] = 300;
    let mut input = json!({
        "site": site(), "year": 2024, "month": 3, "minutes": 15, "days": [],
        "weather": {"offset": 1, "dni": dni, "dhi": vec![0; 8760], "ghi": vec![0; 8760],
                    "temperature": vec![-5; 8760], "wind": vec![2; 8760]}
    });
    let result = schedule(&input).unwrap();
    let energy = result["energy"].as_array().unwrap();
    assert!(energy[0]["direction"].is_null());
    assert_eq!(energy[0]["dni"], 0.0);
    for sample in energy {
        assert_eq!(sample["temperature"], -5.0);
        assert_eq!(sample["wind"], 2.0);
    }
    assert_integral(energy, "dni", 300.0);
    input["month"] = json!(2);
    input["weather"]["dhi"][march_first - 24] = json!(40);
    let february = schedule(&input).unwrap();
    assert_integral(february["energy"].as_array().unwrap(), "dhi", 80.0);
}

fn assert_integral(samples: &[Value], field: &str, expected: f64) {
    let integral: f64 = samples.iter().map(|sample| {
        sample[field].as_f64().unwrap() * sample["hours"].as_f64().unwrap()
    }).sum();
    assert!((integral - expected).abs() < 1e-9, "{integral} != {expected}");
}

#[test]
fn preserves_partial_hour_beam_when_the_midpoint_is_dark_13849() {
    for (site, month, day_index) in [
        (site(), 2, 31),
        (json!({"latitude": 0, "longitude": -10, "east": [1, 0, 0], "north": [0, 0, -1]}), 3, 79),
    ] {
        let length = 8784;
        let row = day_index * 24 + 6;
        let mut input = json!({
            "site": site, "year": 2024, "month": month, "minutes": 60, "days": [],
            "weather": {"offset": 0, "dni": vec![0; length], "dhi": vec![0; length],
                        "ghi": vec![0; length], "temperature": vec![25; length], "wind": vec![0; length]}
        });
        input["weather"]["dni"][row] = json!(400);
        input["weather"]["dhi"][row] = json!(100);
        input["weather"]["ghi"][row] = json!(200);
        let result = schedule(&input).unwrap();
        let samples = result["energy"].as_array().unwrap();
        assert_eq!(samples.len(), 2);
        assert!(samples[0]["direction"].is_null());
        assert!(samples[1]["direction"][1].as_f64().unwrap() > 0.0);
        assert!(samples[0]["hours"].as_f64().unwrap() > 0.5);
        assert_eq!(samples.iter().map(|s| s["hours"].as_f64().unwrap()).sum::<f64>(), 1.0);
        assert_integral(samples, "dni", 400.0);
        assert_integral(samples, "dhi", 100.0);
        assert_integral(samples, "ghi", 200.0);
    }
}

#[test]
fn leap_weather_preserves_february_and_march_alignment_13849() {
    let mut dhi = vec![0; 8784];
    dhi[59 * 24] = 29;
    dhi[60 * 24] = 31;
    let mut input = json!({
        "site": site(), "year": 2024, "month": 2, "minutes": 60, "days": [],
        "weather": {"offset": 0, "dni": vec![0; 8784], "dhi": dhi, "ghi": vec![0; 8784],
                    "temperature": vec![0; 8784], "wind": vec![0; 8784]}
    });
    assert_eq!(schedule(&input).unwrap()["energy"][0]["dhi"], 29.0);
    input["year"] = json!(2025);
    assert_eq!(schedule(&input).unwrap()["energy"], json!([]));
    input["month"] = json!(3);
    assert_eq!(schedule(&input).unwrap()["energy"][0]["dhi"], 31.0);
    input["year"] = json!(2024);
    assert_eq!(schedule(&input).unwrap()["energy"][0]["dhi"], 31.0);
}

#[test]
fn splits_brief_polar_night_inside_a_sunlit_hour() {
    // #13849: 2024-06-21 00:00 UTC. The midpoint and both endpoints are lit.
    let mut input = site();
    input["latitude"] = json!(66.56);
    input["longitude"] = json!(-3.3);
    let site = serde_json::from_value(input).unwrap();
    let start = 1_718_928_000_000.0;
    let (cuts, count) = super::horizon_cuts(start, start + HOUR, &site, 0.);
    assert_eq!(count, 4);
    assert!(cuts[1] > start && cuts[2] < start + HOUR / 2.0);
    assert!(super::position::sunlight((cuts[1] + cuts[2]) / 2.0, &site).is_none());
}

#[test]
fn rejects_day_long_midpoint_samples() {
    assert!(
        schedule(&json!({"site":site(),"year":2025,"month":3,"minutes":1440,"days":[]})).is_err()
    );
}

#[test]
fn rejects_beam_energy_without_daylight_13849() {
    let mut dni = vec![0; 8784];
    dni[79 * 24] = 300;
    let result = schedule(&json!({
        "site": {"latitude": 0, "longitude": 0, "east": [1,0,0], "north": [0,0,-1]},
        "year": 2024, "month": 3, "minutes": 60, "days": [],
        "weather": {"offset": 0, "dni": dni, "dhi": vec![0; 8784], "ghi": vec![0; 8784],
                    "temperature": vec![25; 8784], "wind": vec![0; 8784]}
    }));
    assert!(result.unwrap_err().contains("fully dark hour"));
}

#[test]
fn station_sunrise_precedes_site_sunrise_13854() {
    let mut dni = vec![0; 8784];
    dni[79 * 24 + 6] = 10;
    let mut input = json!({
        "site": {"latitude": 0, "longitude": -13.35, "east": [1,0,0], "north": [0,0,-1]},
        "year": 2024, "month": 3, "minutes": 60, "days": [],
        "weather": {"latitude":0,"longitude":-12.95,"offset":0,"dni":dni,"dhi":vec![5;8784],
                    "ghi":vec![5;8784],"temperature":vec![25;8784],"wind":vec![0;8784]}
    });
    let result = schedule(&input).unwrap();
    let sample = &result["energy"][19 * 24 + 6];
    assert_eq!(sample["dni"], 0.);
    assert_eq!(sample["dhi"], 5.);
    input["site"]["longitude"] = json!(-14.15);
    input["weather"]["longitude"] = json!(-14.15);
    assert!(schedule(&input).unwrap_err().contains("fully dark"));
}

#[test]
fn repeated_weather_respects_later_leap_day_sunrise_13849() {
    let mut dni = vec![0; 8760];
    let mut dhi = vec![0; 8760];
    dni[58 * 24 + 6] = 10;
    dhi[58 * 24 + 6] = 5;
    let result = schedule(&json!({
        "site": {"latitude": -45, "longitude": -19.88, "east": [1,0,0], "north": [0,0,-1]},
        "year": 2024, "month": 2, "minutes": 60, "days": [],
        "weather": {"offset":0,"dni":dni,"dhi":dhi,"ghi":vec![0;8760],
                    "temperature":vec![25;8760],"wind":vec![0;8760]}
    })).unwrap();
    let energy = result["energy"].as_array().unwrap();
    assert!(energy.iter().any(|s| s["dni"].as_f64().unwrap() > 0.));
    let repeated = energy.last().unwrap();
    assert_eq!(repeated["dni"], 0.);
    assert_eq!(repeated["dhi"], 5.);
}

#[test]
fn measured_beam_near_apparent_sunrise_13849() {
    let mut dni = vec![0; 8784];
    dni[79 * 24 + 5] = 10;
    let mut input = json!({
        "site": {"latitude": 0, "longitude": 1.57, "east": [1,0,0], "north": [0,0,-1]},
        "year": 2024, "month": 3, "minutes": 60, "days": [],
        "weather": {"latitude":0,"longitude":1.57,"offset":0,"dni":dni,"dhi":vec![5;8784],
                    "ghi":vec![5;8784],"temperature":vec![25;8784],"wind":vec![0;8784]}
    });
    for _ in 0..2 {
        let result = schedule(&input).unwrap();
        let sample = &result["energy"][19 * 24 + 5];
        assert_eq!(sample["dni"], 0.);
        assert_eq!(sample["dhi"], 5.);
        input["weather"]["latitude"] = Value::Null;
        input["weather"]["longitude"] = Value::Null;
    }
}

#[test]
fn rejects_more_civil_days_than_two_years_14048_s5c5() {
    // Every span may expand to 2,880 samples, so the span count is capped
    // well above the one calendar year the viewer sends.
    let request = |count: usize| {
        json!({
            "site": site(), "year": 2024, "month": 0, "minutes": 60,
            "days": vec![[0, 0]; count]
        })
    };
    assert!(schedule(&request(732)).is_ok());
    let error = schedule(&request(733)).unwrap_err();
    assert!(error.contains("civil days"), "{error}");
}
