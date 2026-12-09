// SPDX-License-Identifier: MPL-2.0

use proptest::test_runner::{Config, RngSeed};

pub(super) fn config() -> Config {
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

pub(super) fn step_file(schema: &str, records: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{records}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}
