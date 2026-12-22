// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[test]
fn p2_official_listing_primary_pin_matches_committed_raster_identity() {
    // Read-only official S3 ListObjectsV2 sample, 2026-12-09, prefix N46/E007;
    // 16 keys, no raster bytes. AUXFILES and PREVIEW TIFFs are not elevation sources.
    let (pins, next, count) = listing_pins(include_str!("fixtures/copernicus-listing.xml")).unwrap();
    assert!(next.is_none());
    assert_eq!(count, 16);
    assert_eq!(pins.len(), 1);
    let pin = &pins[0];
    let committed = ElevationCatalog::committed();
    let expected = committed.tiles.iter().find(|p| p.id == pin.id).unwrap();
    assert_eq!(pin.etag, expected.etag);
    assert_eq!(pin.byte_length, expected.byte_length);
    assert_eq!(pin.url, expected.url);
    assert_eq!(pin.bounds, expected.bounds);
}

#[test]
fn p2_catalog_identity_is_order_independent_and_rejects_tampering() {
    let catalog = ElevationCatalog::committed();
    let mut reordered = catalog.clone();
    reordered.tiles.reverse();
    assert_eq!(reordered.admit().unwrap().digest, catalog.digest);
    for mutate in 0..6 {
        let mut changed = catalog.clone();
        match mutate {
            0 => changed.tiles[0].url = "https://evil.test/raster".into(),
            1 => changed.tiles[0].bounds[0] = 6.0,
            2 => changed.tiles[0].byte_length += 1,
            3 => changed.tiles.push(changed.tiles[0].clone()),
            4 => changed.tiles[0].etag = "W/\"abc\"".into(),
            _ => changed.schema_version = 2,
        }
        assert!(changed.admit().is_err());
    }
    for id in ["Copernicus_DSM_COG_10_N90_00_E007_00_DEM", "Copernicus_DSM_COG_10_N46_00_E180_00_DEM", "Copernicus_DSM_COG_10_N46_00_E007_00_DEM/../other"] {
        assert!(bounds_for_id(id).is_err());
    }
}

#[test]
fn p2_catalog_etag_admission_matches_browser_contract() {
    let mut oversized = ElevationCatalog::committed(); oversized.digest.clear();
    oversized.tiles[0].etag = format!("\"{}-{}\"", "a".repeat(32), "1".repeat(81));
    assert!(oversized.admit().is_err());
    for etag in ["\"abc-1\"", "W/\"0123456789abcdef0123456789abcdef\"", "\"0123456789abcdef0123456789abcdef-\"", "\"0123456789abcdef0123456789abcdef-2-3\""] {
        let mut catalog = ElevationCatalog::committed(); catalog.digest.clear(); catalog.tiles[0].etag = etag.into();
        assert!(catalog.admit().is_err(),"{etag}");
    }
    for etag in ["\"0123456789abcdef0123456789abcdef\"", "\"0123456789abcdef0123456789abcdef-12\""] {
        let mut catalog = ElevationCatalog::committed(); catalog.digest.clear(); catalog.tiles[0].etag = etag.into();
        assert!(catalog.admit().is_ok(),"{etag}");
    }
}

#[test]
fn p2_atomic_catalog_output_roundtrips_and_failed_admission_keeps_previous() {
    let dir = std::env::temp_dir().join(format!("elevation-catalog-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let output = dir.join("catalog.json");
    let catalog = ElevationCatalog::committed();
    atomic_write(&output, &catalog).unwrap();
    assert_eq!(ElevationCatalog::load(&output).unwrap().digest, catalog.digest);
    let mut bad = catalog.clone(); bad.digest = "sha256:wrong".into();
    assert!(bad.admit().is_err());
    assert_eq!(ElevationCatalog::load(&output).unwrap().digest, catalog.digest);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn p2_listing_rejects_truncated_results_without_continuation() {
    assert!(listing_pins("<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>").is_err());
}
