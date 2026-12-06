// SPDX-License-Identifier: MPL-2.0

use ifc_lite_core::schema_family::SchemaFamily;
use proptest::prelude::*;

proptest! {
    #![proptest_config(super::config())]

    // #12080: a supported schema must win over an unrecognized identifier and
    // over a conflicting schema name inside an ordinary header string.
    #[test]
    fn schema_family_comes_from_declared_identifiers(
        (label, expected) in proptest::sample::select(vec![
            ("IFC2X3_TC1", SchemaFamily::Ifc2x3),
            ("IFC4_ADD2", SchemaFamily::Ifc4),
            ("IFC4X3_ADD2", SchemaFamily::Ifc4x3),
            ("IFC4X4_DEV_20250101", SchemaFamily::Ifc4x3),
        ]),
        lowercase in any::<bool>(),
        pad in 0usize..8,
    ) {
        let label = if lowercase { label.to_ascii_lowercase() } else { label.to_string() };
        let space = " ".repeat(pad);
        let file = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('IFC4'), '2;1');\n\
             FILE_SCHEMA(('UNKNOWN','{space}{label}{space}'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;"
        );
        prop_assert_eq!(SchemaFamily::detect(file.as_bytes()), Some(expected));
    }
}
