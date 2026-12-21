// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::osm::Tags;

pub(super) fn minimum(tags: &Tags) -> f64 {
    metres(tags, "min_height")
        .or_else(|| {
            metres(tags, "building:min_level")
                .map(|n| n * 3.)
                .filter(|n| (-10_000.0..=10_000.0).contains(n))
        })
        .unwrap_or(0.)
}

pub(super) fn metres(tags: &Tags, tag: &str) -> Option<f64> {
    let value = tags.get(tag)?.trim();
    let signed = matches!(tag, "height" | "min_height" | "building:min_level");
    let valid_metres = |value: f64| {
        let minimum = if signed { -10_000.0 } else { 0.0 };
        (minimum..=10_000.0).contains(&value).then_some(value)
    };
    let (number, multiplier) = if let Some((feet, inches)) = value.split_once('\'') {
        let feet: f64 = feet.trim().parse().ok()?;
        let inches = inches.trim().trim_end_matches('"').trim();
        let inches: f64 = if inches.is_empty() {
            0.0
        } else {
            inches.parse().ok()?
        };
        return valid_metres(feet * 0.3048 + (inches * 0.0254).copysign(feet));
    } else if let Some(feet) = value.strip_suffix("ft") {
        (feet, 0.3048)
    } else {
        (value.strip_suffix('m').unwrap_or(value), 1.0)
    };
    valid_metres(number.trim().parse::<f64>().ok()? * multiplier)
}

pub(super) fn height(tags: &Tags, override_height: Option<f64>) -> (f64, bool) {
    if let Some(height) = override_height.or_else(|| metres(tags, "height")) {
        return (height, false);
    }
    let levels = metres(tags, "building:levels").unwrap_or(3.0);
    let base = minimum(tags);
    let estimate = levels * 3.0 + roof_height(tags);
    let top = estimate
        + if estimate > 0. && estimate <= base {
            base
        } else {
            0.
        };
    (top.min(10_000.0), true)
}

pub(super) fn roof_height(tags: &Tags) -> f64 {
    metres(tags, "roof:height")
        .or_else(|| metres(tags, "roof:levels").map(|n| n * 3.0))
        .unwrap_or_else(|| match tags.get("roof:shape").map(String::as_str) {
            Some("gabled" | "skillion") => 2.0,
            _ => 0.0,
        })
}
