// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::round_to_i64;

#[test]
fn round_to_i64_is_the_library_rounding() {
    let mut values = vec![
        0.0,
        0.5,
        1.5,
        2.5,
        1e15 + 0.5,
        4503599627370497.5,
        9e15,
        1e18,
        1e19,
        1e300,
    ];
    for i in 0..20_000 {
        values.push(f64::from(i) * 0.123_456_7);
        values.push(f64::from(i) * 0.25);
    }
    for v in values {
        for x in [v, v.next_up(), v.next_down()] {
            for x in [x, -x] {
                assert_eq!(round_to_i64(x), x.round() as i64, "{x:e}");
            }
        }
    }
    for x in [f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
        assert_eq!(round_to_i64(x), x.round() as i64);
    }
}
