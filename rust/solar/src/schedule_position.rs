// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{Site, DAY, MINUTE};

const DEG: f64 = std::f64::consts::PI / 180.0;
const RAD: f64 = 180.0 / std::f64::consts::PI;

// NOAA solar calculation, matching packages/solar/src/solar-position.ts.
fn solar_geometry(instant: f64) -> (f64, f64) {
    let julian_day = instant / DAY + 2_440_587.5;
    let t = (julian_day - 2_451_545.0) / 36_525.0;
    let mean_long = normalize(280.46646 + t * (36_000.769_83 + t * 0.0003032), 360.0);
    let mean_anom = 357.52911 + t * (35_999.050_29 - 0.0001537 * t);
    let eccent = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
    let center = (mean_anom * DEG).sin() * (1.914602 - t * (0.004817 + 0.000014 * t))
        + (2.0 * mean_anom * DEG).sin() * (0.019993 - 0.000101 * t)
        + (3.0 * mean_anom * DEG).sin() * 0.000289;
    let omega = (125.04 - 1934.136 * t) * DEG;
    let app_long = mean_long + center - 0.00569 - 0.00478 * omega.sin();
    let mean_obliquity =
        23.0 + (26.0 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60.0) / 60.0;
    let obliquity = mean_obliquity + 0.00256 * omega.cos();
    let declination = ((obliquity * DEG).sin() * (app_long * DEG).sin()).asin() * RAD;
    let y = (obliquity / 2.0 * DEG).tan().powi(2);
    let equation_of_time = 4.0
        * RAD
        * (y * (2.0 * mean_long * DEG).sin() - 2.0 * eccent * (mean_anom * DEG).sin()
            + 4.0 * eccent * y * (mean_anom * DEG).sin() * (2.0 * mean_long * DEG).cos()
            - 0.5 * y * y * (4.0 * mean_long * DEG).sin()
            - 1.25 * eccent * eccent * (2.0 * mean_anom * DEG).sin());
    (declination, equation_of_time)
}

pub(super) fn sunlight(instant: f64, site: &Site) -> Option<[f64; 3]> {
    let (altitude, east, north) = coordinates(instant, site);
    if altitude <= 0.0 {
        return None;
    }
    let azimuth = if east.abs() < 1e-9 && north.abs() < 1e-9 {
        0.0
    } else {
        normalize(east.atan2(north) * RAD, 360.0) * DEG
    };
    let altitude = altitude * DEG;
    let east = altitude.cos() * azimuth.sin();
    let north = altitude.cos() * azimuth.cos();
    Some([
        east * site.east[0] + north * site.north[0],
        altitude.sin(),
        east * site.east[2] + north * site.north[2],
    ])
}

pub(super) fn coordinates(instant: f64, site: &Site) -> (f64, f64, f64) {
    // JavaScript Date truncates fractional milliseconds.
    let instant = instant.trunc();
    let (declination, equation_of_time) = solar_geometry(instant);
    let utc_minutes = instant.rem_euclid(DAY) / MINUTE;
    let solar_minutes = normalize(
        utc_minutes + equation_of_time + 4.0 * site.longitude,
        1440.0,
    );
    let hour_angle = (solar_minutes / 4.0 - 180.0) * DEG;
    let latitude = site.latitude * DEG;
    let declination = declination * DEG;
    let cos_zenith =
        latitude.sin() * declination.sin() + latitude.cos() * declination.cos() * hour_angle.cos();
    let altitude = 90.0 - cos_zenith.clamp(-1.0, 1.0).acos() * RAD;
    let east = -declination.cos() * hour_angle.sin();
    let north =
        latitude.cos() * declination.sin() - latitude.sin() * declination.cos() * hour_angle.cos();
    (altitude, east, north)
}

fn normalize(value: f64, modulus: f64) -> f64 {
    ((value % modulus) + modulus) % modulus
}
