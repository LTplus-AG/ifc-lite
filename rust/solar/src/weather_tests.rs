// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{weather, DAYS, HEADERS, HOURS};
use serde_json::json;

fn fixture(line_break: &str, bad_minute: bool, leap: bool) -> String {
    let mut lines = vec!["\u{feff}location,Zurich,,,,,47.37,8.54,+1e0,408".to_owned()];
    lines.extend(HEADERS[1..7].iter().map(ToString::to_string));
    lines.push("DATA PERIODS,1,1,Data,Sunday,01 / 01,12 / 31".into());
    for (month, days) in DAYS.into_iter().enumerate() {
        for day in 1..=days + usize::from(leap && month == 1) {
            for hour in 1..=24 {
                let mut fields = vec!["0".to_owned(); 35];
                fields[0] = (1990 + month).to_string();
                fields[1] = (1 + month).to_string();
                fields[2] = day.to_string();
                fields[3] = hour.to_string();
                fields[4] = if bad_minute && lines.len() == 9 {
                    "0"
                } else {
                    "60"
                }
                .into();
                fields[6] = "-.5".into();
                fields[13] = (month * 24 + hour).to_string();
                fields[14] = "2e2".into();
                fields[15] = "50.".into();
                fields[21] = "3.5".into();
                lines.push(fields.join(","));
            }
        }
    }
    lines.join(line_break) + line_break
}

#[test]
fn parses_complete_tmy_with_mixed_source_years_and_crlf() {
    let result = weather(&json!({
        "text": fixture("\r\n", false, false), "site": {"latitude": 47.37, "longitude": 8.54}
    }))
    .unwrap();
    assert_eq!(result["station"], "Zurich");
    assert_eq!(result["offset"], 1.0);
    assert_eq!(result["distanceKm"], 0.0);
    for field in ["dni", "dhi", "ghi", "temperature", "wind"] {
        assert_eq!(result[field].as_array().unwrap().len(), HOURS);
    }
    assert_eq!(result["ghi"][HOURS - 1], 288.0);
    assert_eq!(result["dni"][0], 200.0);
    assert_eq!(result["dhi"][0], 50.0);
    assert_eq!(result["temperature"][0], -0.5);
    assert_eq!(result["wind"][0], 3.5);
}

#[test]
fn reports_inconsistent_minutes_and_out_of_range_station() {
    let mut input = json!({
        "text": fixture("\r", true, false), "site": {"latitude": 47.37, "longitude": 8.54}
    });
    assert_eq!(
        weather(&input).unwrap_err(),
        "EPW row 10: expected a consistent hourly minute of 0 or 60"
    );
    input["site"]["latitude"] = json!(48.37);
    assert_eq!(
        weather(&input).unwrap_err(),
        "EPW station is 111.2 km from the site (limit 50 km)"
    );
}

#[test]
fn parses_complete_leap_epw_and_rejects_missing_leap_hour_13849() {
    let text = fixture("\n", false, true);
    let mut input = json!({
        "text": text, "site": {"latitude": 47.37, "longitude": 8.54}
    });
    let result = weather(&input).unwrap();
    assert_eq!(result["ghi"].as_array().unwrap().len(), 8784);
    assert_eq!(result["ghi"][59 * 24], 25.0);
    assert_eq!(result["ghi"][60 * 24], 49.0);

    let mut lines: Vec<_> = text.lines().collect();
    lines.remove(HEADERS.len() + 59 * 24 + 1);
    input["text"] = json!(lines.join("\n"));
    assert!(weather(&input).unwrap_err().contains("hour (expected 2)"));
}

#[test]
fn quoted_station_name_13849() {
    let text = fixture("\n", false, false).replacen("Zurich", r#""Washington, D.C.""#, 1);
    let result = weather(&json!({
        "text": text, "site": {"latitude": 47.37, "longitude": 8.54}
    })).unwrap();
    assert_eq!(result["station"], "Washington, D.C.");
    assert_eq!(result["distanceKm"], 0.0);
}

#[test]
fn quoted_period_name_13849() {
    let text = fixture("\n", false, false).replace(",Data,Sunday", r#","Annual, actual",Sunday"#);
    let mut input = json!({"text": text, "site": {"latitude": 47.37, "longitude": 8.54}});
    assert_eq!(weather(&input).unwrap()["dni"].as_array().unwrap().len(), HOURS);
    input["text"] = json!(text.replace("actual\"", "actual"));
    assert!(weather(&input).unwrap_err().contains("row 8: unterminated"));
}
