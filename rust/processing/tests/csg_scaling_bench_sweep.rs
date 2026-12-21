// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `csg_scaling_bench` sweep arithmetic (#14048).

#[path = "../examples/csg_scaling_bench/sweep.rs"]
mod sweep;

use sweep::{iterations, speedup, DEFAULT_ITERS};

/// `CSG_BENCH_ITERS=0` timed nothing and reported `u128::MAX` microseconds.
#[test]
fn iterations_must_be_positive() {
    assert_eq!(iterations(None), Ok(DEFAULT_ITERS));
    assert_eq!(iterations(Some("3")), Ok(3));
    assert!(iterations(Some("0")).is_err());
    assert!(iterations(Some("four")).is_err());
}

#[test]
fn speedup_never_divides_by_zero() {
    assert_eq!(speedup(Some(800), 200), Some(4.0));
    assert_eq!(speedup(Some(800), 0), None);
    assert_eq!(speedup(None, 200), None);
}
