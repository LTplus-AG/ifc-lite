// SPDX-License-Identifier: MPL-2.0
//! Bounded, deterministic properties for historical STEP and geometry defects.
//! Set IFC_PROPERTIES_DEEP=1 to run 2,048 cases per property instead of 48.

use proptest::test_runner::{Config, RngSeed};

#[path = "historical_properties/solid.rs"]
mod solid;
#[path = "historical_properties/step.rs"]
mod step;

fn config() -> Config {
    Config {
        cases: if std::env::var("IFC_PROPERTIES_DEEP").as_deref() == Ok("1") {
            2048
        } else {
            48
        },
        rng_seed: RngSeed::Fixed(0x1fc_10303),
        // Replay is deterministic. Running a historical revert must not write
        // a failure seed into the current branch or bias subsequent reverts.
        failure_persistence: None,
        ..Config::default()
    }
}
