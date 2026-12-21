// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Automated P7 operational drills: staged promotion, bad-source quarantine,
//! revoked-terms non-restorable rollback, per-tenant quotas, inflight guard,
//! redacted metrics, and massing GLB catalog admission.

use super::elevation_catalog::ElevationCatalog;
use super::ops::{
    promote_catalog, revoke_catalog, rollback_catalog, stage_catalog, ContextMetrics,
    InflightGuard, TenantQuota,
};
use super::preparation::CompleteCatalog;
use ifc_lite_context::massing::{encode_massing_glb, extrude_footprint_massing, MassingFeatureInput, MassingHeight};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

struct ScratchDir(PathBuf);
impl ScratchDir {
    fn new(tag: &str) -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!("ifc-lite-drill-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self) -> &std::path::Path { &self.0 }
}
impl Drop for ScratchDir {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
}

#[test]
fn p7_drill_staged_promotion_rollback_and_revoked_terms_refusal() {
    let dir = ScratchDir::new("ops");
    let ops_dir = dir.path().join("ops");
    let c1_path = dir.path().join("c1.json");
    let c2_path = dir.path().join("c2.json");

    let mut cat1 = ElevationCatalog::committed();
    cat1.revision = "rev-1".into();
    cat1.digest.clear();
    let cat1 = cat1.admit().unwrap();
    std::fs::write(&c1_path, serde_json::to_vec(&cat1).unwrap()).unwrap();

    let mut cat2 = cat1.clone();
    cat2.revision = "rev-2".into();
    cat2.tiles.truncate(1);
    cat2.digest.clear();
    let cat2 = cat2.admit().unwrap();
    std::fs::write(&c2_path, serde_json::to_vec(&cat2).unwrap()).unwrap();

    // Stage and promote v1, then v2.
    let e1 = stage_catalog(&ops_dir, &c1_path).unwrap();
    let p1 = promote_catalog(&ops_dir, &e1.digest).unwrap();
    assert_eq!(p1.active.as_ref().unwrap().digest, e1.digest);

    let e2 = stage_catalog(&ops_dir, &c2_path).unwrap();
    let p2 = promote_catalog(&ops_dir, &e2.digest).unwrap();
    assert_eq!(p2.active.as_ref().unwrap().digest, e2.digest);
    assert_eq!(p2.history.len(), 1);

    // Revoke v1 (e.g. revoked terms): rollback MUST refuse to restore v1!
    revoke_catalog(&ops_dir, &e1.digest, "terms revoked").unwrap();
    assert!(promote_catalog(&ops_dir, &e1.digest).is_err());
    assert!(rollback_catalog(&ops_dir).is_err());

    // Stage v3 on top of v2, then quarantine v3 and roll back safely to v2.
    let mut cat3 = cat2.clone();
    cat3.revision = "rev-3".into();
    cat3.tiles[0].last_modified = "2026-12-09T00:00:00Z".into();
    cat3.digest.clear();
    let cat3 = cat3.admit().unwrap();
    let c3_path = dir.path().join("c3.json");
    std::fs::write(&c3_path, serde_json::to_vec(&cat3).unwrap()).unwrap();
    let e3 = stage_catalog(&ops_dir, &c3_path).unwrap();
    promote_catalog(&ops_dir, &e3.digest).unwrap();

    revoke_catalog(&ops_dir, &e3.digest, "bad datum quarantine").unwrap();
    let (rolled, path) = rollback_catalog(&ops_dir).unwrap();
    assert_eq!(rolled.active.as_ref().unwrap().digest, e2.digest);
    assert_eq!(ElevationCatalog::load(&path).unwrap().digest, e2.digest);
}

#[test]
fn p7_drill_tenant_quota_and_redacted_metrics() {
    let quota = TenantQuota::new(2, 1024, Duration::from_secs(60));
    let secret_token = "Bearer super-secret-tenant-token-999";
    let key = TenantQuota::tenant_key(Some(secret_token));
    assert!(quota.admit(key, 512).is_ok());
    assert!(quota.admit(key, 512).is_ok());
    assert!(quota.admit(key, 1).is_err());

    let other_key = TenantQuota::tenant_key(Some("tenant-b"));
    assert!(quota.admit(other_key, 256).is_ok());

    let metrics = ContextMetrics::default();
    metrics.elevation_ok.fetch_add(3, Ordering::Relaxed);
    metrics.elevation_rate_limited.fetch_add(1, Ordering::Relaxed);
    metrics.footprint_cache_hits.fetch_add(2, Ordering::Relaxed);
    let text = metrics.metrics_text(Some("copernicus-v1"), Some("sha256:abcd1234"));
    assert!(text.contains("ifc_context_requests_total{service=\"elevation\",outcome=\"ok\"} 3"));
    assert!(text.contains("ifc_context_requests_total{service=\"elevation\",outcome=\"rate_limited\"} 1"));
    assert!(text.contains("ifc_context_catalog_info{revision=\"copernicus-v1\",digest=\"sha256:abcd1234\"} 1"));
    assert!(!text.contains(secret_token));
}

#[test]
fn p7_drill_tenant_quota_flood_does_not_lock_out_legitimate_tenant() {
    let quota = TenantQuota::new(4, 1024 * 1024, Duration::from_secs(60));
    let legit_key = TenantQuota::tenant_key(Some("Bearer legit-tenant-key"));
    assert!(quota.admit(legit_key, 1024).is_ok());

    // Flood with 4,500 distinct bogus keys (> 4096 table capacity).
    for i in 0..4500u32 {
        let bogus = TenantQuota::tenant_key(Some(&format!("Bearer bogus-flood-{i}")));
        assert!(quota.admit(bogus, 64).is_ok());
    }
    assert!(quota.bucket_count() <= 4096);

    // Legitimate tenant MUST still be admitted (evicting the oldest bogus bucket instead of DoSing).
    assert!(quota.admit(legit_key, 1024).is_ok());
    assert!(quota.bucket_count() <= 4096);
}

#[test]
fn p7_drill_inflight_guard_decrements_on_drop() {
    let gauge = AtomicU64::new(0);
    {
        let _g1 = InflightGuard::enter(&gauge);
        assert_eq!(gauge.load(Ordering::Relaxed), 1);
        {
            let _g2 = InflightGuard::enter(&gauge);
            assert_eq!(gauge.load(Ordering::Relaxed), 2);
        }
        assert_eq!(gauge.load(Ordering::Relaxed), 1);
    }
    assert_eq!(gauge.load(Ordering::Relaxed), 0);
}

#[test]
fn p1_massing_glb_passes_complete_catalog_validation() {
    let ring = vec![[0.0, 0.0], [12.0, 0.0], [12.0, 8.0], [0.0, 8.0], [0.0, 0.0]];
    let mesh = extrude_footprint_massing(&MassingFeatureInput {
        id: "overture-1".into(),
        rings: vec![ring],
        height: MassingHeight::SourceAttribute { height_m: 14.0, min_height_m: 0.0 },
        base_elevation_m: 0.0,
        foundation_depth_m: 0.0,
        source_wkb_hex: "0103000000".into(),
        attributes: json!({"source_height": 14.0}),
    }).unwrap();
    let glb = encode_massing_glb(&[mesh], json!({"artifact_kind": "context-massing-glb-v1"})).unwrap();
    let digest = hex::encode(Sha256::digest(&glb));
    let catalog = CompleteCatalog::validate(vec![("footprints.glb".into(), digest, glb)], 1024 * 1024).unwrap();
    assert_eq!(catalog.artifacts.len(), 1);
    assert_eq!(catalog.artifacts[0].name, "footprints.glb");
}

#[test]
fn p7_drill_ops_lock_serializes_promote_against_concurrent_revocation() {
    let dir = ScratchDir::new("ops-lock");
    let ops_dir = dir.path().join("ops");
    let c1_path = dir.path().join("c1.json");
    let mut cat = ElevationCatalog::committed();
    cat.revision = "rev-lock".into();
    cat.digest.clear();
    let cat = cat.admit().unwrap();
    std::fs::write(&c1_path, serde_json::to_vec(&cat).unwrap()).unwrap();
    let staged = stage_catalog(&ops_dir, &c1_path).unwrap();

    // Hold the catalog directory ops lock as if another CLI process is revoking the digest.
    let lock_path = ops_dir.join(".ops.lock");
    let lock_file = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(&lock_path).unwrap();
    lock_file.lock().unwrap();

    let (tx, rx) = std::sync::mpsc::channel();
    let ops_dir_clone = ops_dir.clone();
    let digest_clone = staged.digest.clone();
    let waiter = std::thread::spawn(move || {
        let _ = tx.send(());
        promote_catalog(&ops_dir_clone, &digest_clone)
    });
    rx.recv().unwrap();
    // Write a revocation into active.json while holding the exclusive lock, then release it.
    let revoked_ptr = super::ops::CatalogPointer {
        schema_version: 1,
        active: None,
        history: Vec::new(),
        revoked: vec![super::ops::CatalogRevocation { digest: staged.digest.clone(), reason: "concurrent revoke".into() }],
    };
    std::fs::write(ops_dir.join("active.json"), serde_json::to_vec_pretty(&revoked_ptr).unwrap()).unwrap();
    drop(lock_file);

    // Once unblocked, promote_catalog MUST observe the post-lock revocation and refuse to reactivate it.
    let outcome = waiter.join().unwrap();
    assert!(outcome.is_err(), "promote_catalog must see revocation committed before lock release");
    let final_ptr = super::ops::load_pointer(&ops_dir).unwrap();
    assert!(final_ptr.active.is_none());
    assert!(final_ptr.revoked.iter().any(|r| r.digest == staged.digest));
}
