// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Redacted context operational metrics, per-tenant request/egress quotas,
//! and atomic staged catalog promotion, quarantine, revocation and rollback.

use super::elevation_catalog::ElevationCatalog;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

static GLOBAL_METRICS: OnceLock<Arc<ContextMetrics>> = OnceLock::new();
static ACTIVE_CATALOG_META: OnceLock<Mutex<Option<(String, String)>>> = OnceLock::new();

pub fn global_context_metrics() -> Arc<ContextMetrics> {
    Arc::clone(GLOBAL_METRICS.get_or_init(|| Arc::new(ContextMetrics::default())))
}

pub fn set_active_catalog_meta(revision: &str, digest: &str) {
    let lock = ACTIVE_CATALOG_META.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((revision.to_owned(), digest.to_owned()));
    }
}

pub fn global_context_metrics_text() -> String {
    let metrics = global_context_metrics();
    let meta = ACTIVE_CATALOG_META.get().and_then(|l| l.lock().ok()).and_then(|g| g.clone());
    match meta {
        Some((ref r, ref d)) => metrics.metrics_text(Some(r), Some(d)),
        None => metrics.metrics_text(None, None),
    }
}

#[derive(Default)]
pub struct ContextMetrics {
    pub elevation_ok: AtomicU64,
    pub elevation_gap: AtomicU64,
    pub elevation_refused: AtomicU64,
    pub elevation_rate_limited: AtomicU64,
    pub elevation_error: AtomicU64,
    pub elevation_egress_bytes: AtomicU64,
    pub elevation_inflight: AtomicU64,
    pub footprint_ok: AtomicU64,
    pub footprint_gap: AtomicU64,
    pub footprint_refused: AtomicU64,
    pub footprint_rate_limited: AtomicU64,
    pub footprint_error: AtomicU64,
    pub footprint_egress_bytes: AtomicU64,
    pub footprint_cache_hits: AtomicU64,
    pub footprint_cache_misses: AtomicU64,
    pub footprint_scan_bytes: AtomicU64,
    pub footprint_prep_wall_ms: AtomicU64,
    pub footprint_inflight: AtomicU64,
}

impl ContextMetrics {
    /// Prometheus text exposition with zero PII, coordinates, model names or credentials.
    pub fn metrics_text(&self, catalog_revision: Option<&str>, catalog_digest: Option<&str>) -> String {
        let mut out = format!(
            "# TYPE ifc_context_requests_total counter\n\
             ifc_context_requests_total{{service=\"elevation\",outcome=\"ok\"}} {}\n\
             ifc_context_requests_total{{service=\"elevation\",outcome=\"gap\"}} {}\n\
             ifc_context_requests_total{{service=\"elevation\",outcome=\"refused\"}} {}\n\
             ifc_context_requests_total{{service=\"elevation\",outcome=\"rate_limited\"}} {}\n\
             ifc_context_requests_total{{service=\"elevation\",outcome=\"error\"}} {}\n\
             ifc_context_requests_total{{service=\"footprints\",outcome=\"ok\"}} {}\n\
             ifc_context_requests_total{{service=\"footprints\",outcome=\"gap\"}} {}\n\
             ifc_context_requests_total{{service=\"footprints\",outcome=\"refused\"}} {}\n\
             ifc_context_requests_total{{service=\"footprints\",outcome=\"rate_limited\"}} {}\n\
             ifc_context_requests_total{{service=\"footprints\",outcome=\"error\"}} {}\n\
             # TYPE ifc_context_egress_bytes_total counter\n\
             ifc_context_egress_bytes_total{{service=\"elevation\"}} {}\n\
             ifc_context_egress_bytes_total{{service=\"footprints\"}} {}\n\
             # TYPE ifc_context_inflight_requests gauge\n\
             ifc_context_inflight_requests{{service=\"elevation\"}} {}\n\
             ifc_context_inflight_requests{{service=\"footprints\"}} {}\n\
             # TYPE ifc_context_prep_cache_total counter\n\
             ifc_context_prep_cache_total{{outcome=\"hit\"}} {}\n\
             ifc_context_prep_cache_total{{outcome=\"miss\"}} {}\n\
             # TYPE ifc_context_prep_scan_bytes_total counter\n\
             ifc_context_prep_scan_bytes_total {}\n\
             # TYPE ifc_context_prep_wall_ms_total counter\n\
             ifc_context_prep_wall_ms_total {}\n",
            self.elevation_ok.load(Ordering::Relaxed),
            self.elevation_gap.load(Ordering::Relaxed),
            self.elevation_refused.load(Ordering::Relaxed),
            self.elevation_rate_limited.load(Ordering::Relaxed),
            self.elevation_error.load(Ordering::Relaxed),
            self.footprint_ok.load(Ordering::Relaxed),
            self.footprint_gap.load(Ordering::Relaxed),
            self.footprint_refused.load(Ordering::Relaxed),
            self.footprint_rate_limited.load(Ordering::Relaxed),
            self.footprint_error.load(Ordering::Relaxed),
            self.elevation_egress_bytes.load(Ordering::Relaxed),
            self.footprint_egress_bytes.load(Ordering::Relaxed),
            self.elevation_inflight.load(Ordering::Relaxed),
            self.footprint_inflight.load(Ordering::Relaxed),
            self.footprint_cache_hits.load(Ordering::Relaxed),
            self.footprint_cache_misses.load(Ordering::Relaxed),
            self.footprint_scan_bytes.load(Ordering::Relaxed),
            self.footprint_prep_wall_ms.load(Ordering::Relaxed),
        );
        if let (Some(rev), Some(dig)) = (catalog_revision, catalog_digest) {
            let safe_rev: String = rev.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')).take(64).collect();
            let safe_dig: String = dig.chars().filter(|c| c.is_ascii_alphanumeric() || *c == ':').take(80).collect();
            out.push_str(&format!(
                "# TYPE ifc_context_catalog_info gauge\n\
                 ifc_context_catalog_info{{revision=\"{safe_rev}\",digest=\"{safe_dig}\"}} 1\n"
            ));
        }
        out
    }
}

/// RAII guard that increments an inflight gauge on entry and decrements it on drop,
/// ensuring HTTP client disconnects or mid-request cancellations never leak the gauge.
pub struct InflightGuard<'a>(&'a AtomicU64);

impl<'a> InflightGuard<'a> {
    pub fn enter(gauge: &'a AtomicU64) -> Self {
        gauge.fetch_add(1, Ordering::Relaxed);
        Self(gauge)
    }
}

impl Drop for InflightGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

const MAX_TENANT_BUCKETS: usize = 4096;

struct TenantWindow {
    started: Instant,
    last_seq: u64,
    requests: u64,
    egress_bytes: u64,
}

#[derive(Default)]
struct QuotaTable {
    entries: HashMap<[u8; 16], TenantWindow>,
    seq: u64,
}

/// Bounded per-tenant sliding-window quota; keys are hashed so raw tokens are never retained.
pub struct TenantQuota {
    max_requests: u64,
    max_egress_bytes: u64,
    window: Duration,
    buckets: Mutex<QuotaTable>,
}

impl TenantQuota {
    pub fn new(max_requests: u64, max_egress_bytes: u64, window: Duration) -> Self {
        Self { max_requests, max_egress_bytes, window, buckets: Mutex::new(QuotaTable::default()) }
    }

    pub fn tenant_key(raw_identity: Option<&str>) -> [u8; 16] {
        let digest = Sha256::digest(raw_identity.unwrap_or("anonymous").as_bytes());
        let mut key = [0u8; 16];
        key.copy_from_slice(&digest[..16]);
        key
    }

    pub fn admit(&self, key: [u8; 16], reserve_egress_bytes: u64) -> Result<(), &'static str> {
        let mut table = self.buckets.lock().map_err(|_| "quota table poisoned")?;
        let now = Instant::now();
        if !table.entries.contains_key(&key) && table.entries.len() >= MAX_TENANT_BUCKETS {
            table.entries.retain(|_, w| now.duration_since(w.started) < self.window);
            if table.entries.len() >= MAX_TENANT_BUCKETS {
                if let Some(&oldest) = table.entries.iter().min_by_key(|(_, w)| w.last_seq).map(|(k, _)| k) {
                    table.entries.remove(&oldest);
                }
            }
        }
        table.seq += 1;
        let seq = table.seq;
        let entry = table.entries.entry(key).or_insert(TenantWindow {
            started: now, last_seq: seq, requests: 0, egress_bytes: 0,
        });
        entry.last_seq = seq;
        if now.duration_since(entry.started) >= self.window {
            entry.started = now;
            entry.requests = 0;
            entry.egress_bytes = 0;
        }
        if entry.requests >= self.max_requests || entry.egress_bytes.saturating_add(reserve_egress_bytes) > self.max_egress_bytes {
            return Err("Per-tenant context quota exceeded");
        }
        entry.requests += 1;
        entry.egress_bytes = entry.egress_bytes.saturating_add(reserve_egress_bytes);
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn bucket_count(&self) -> usize {
        self.buckets.lock().map(|t| t.entries.len()).unwrap_or(0)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogPointerEntry {
    pub schema_version: u32,
    pub revision: String,
    pub digest: String,
    pub file: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogRevocation {
    pub digest: String,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogPointer {
    pub schema_version: u32,
    pub active: Option<CatalogPointerEntry>,
    pub history: Vec<CatalogPointerEntry>,
    pub revoked: Vec<CatalogRevocation>,
}

const POINTER_FILE: &str = "active.json";
const STAGED_DIR: &str = "staged";
const OPS_LOCK_FILE: &str = ".ops.lock";

fn catalog_ops_lock(dir: &Path) -> Result<File, String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if !fs::symlink_metadata(dir).map_err(|e| e.to_string())?.is_dir() {
        return Err("catalog ops directory must be a directory, not a symlink".into());
    }
    let path = dir.join(OPS_LOCK_FILE);
    let file = match OpenOptions::new().read(true).write(true).create_new(true).open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            if !fs::symlink_metadata(&path).map_err(|e| e.to_string())?.is_file() { return Err("catalog ops lock must be a regular file".into()); }
            OpenOptions::new().read(true).write(true).open(&path).map_err(|e| e.to_string())?
        }
        Err(e) => return Err(e.to_string()),
    };
    file.lock().map_err(|e| format!("catalog ops lock failed: {e}"))?;
    Ok(file)
}

fn digest_filename(digest: &str) -> Result<String, String> {
    let hex = digest.strip_prefix("sha256:").ok_or("expected sha256:<hex> catalog digest")?;
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid sha256 catalog digest".into());
    }
    Ok(format!("{hex}.json"))
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
    let tmp = parent.join(format!(".ptr-{}-{nonce}.tmp", std::process::id()));
    let res = (|| {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(&bytes).and_then(|()| f.sync_all()).map_err(|e| e.to_string())?;
        fs::rename(&tmp, path).map_err(|e| e.to_string())?;
        File::open(parent).and_then(|d| d.sync_all()).map_err(|e| e.to_string())
    })();
    if res.is_err() && tmp.exists() { let _ = fs::remove_file(&tmp); }
    res
}

pub fn load_pointer(dir: &Path) -> Result<CatalogPointer, String> {
    let path = dir.join(POINTER_FILE);
    if !path.exists() {
        return Ok(CatalogPointer { schema_version: 1, active: None, history: Vec::new(), revoked: Vec::new() });
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    let ptr: CatalogPointer = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if ptr.schema_version != 1 { return Err("unsupported catalog pointer schema version".into()); }
    Ok(ptr)
}

/// Validate a candidate catalog and stage it into an immutable digest-named file.
pub fn stage_catalog(dir: &Path, candidate_path: &Path) -> Result<CatalogPointerEntry, String> {
    let catalog = ElevationCatalog::load(candidate_path)?;
    let filename = digest_filename(&catalog.digest)?;
    let staged_path = dir.join(STAGED_DIR).join(&filename);
    atomic_write_json(&staged_path, &catalog)?;
    let verified = ElevationCatalog::load(&staged_path)?;
    if verified.digest != catalog.digest { return Err("staged catalog read-back digest mismatch".into()); }
    Ok(CatalogPointerEntry {
        schema_version: verified.schema_version,
        revision: verified.revision,
        digest: verified.digest,
        file: format!("{STAGED_DIR}/{filename}"),
    })
}

/// Atomically promote a staged, non-revoked catalog to active.
pub fn promote_catalog(dir: &Path, digest: &str) -> Result<CatalogPointer, String> {
    let filename = digest_filename(digest)?;
    let _lock = catalog_ops_lock(dir)?;
    let mut ptr = load_pointer(dir)?;
    if ptr.revoked.iter().any(|r| r.digest == digest) {
        return Err("cannot promote revoked catalog digest".into());
    }
    let staged_path = dir.join(STAGED_DIR).join(&filename);
    let verified = ElevationCatalog::load(&staged_path)?;
    if verified.digest != digest { return Err("staged catalog digest mismatch on promotion".into()); }
    if let Some(prev) = ptr.active.take() {
        if prev.digest != digest { ptr.history.push(prev); }
    }
    ptr.active = Some(CatalogPointerEntry {
        schema_version: verified.schema_version,
        revision: verified.revision,
        digest: verified.digest,
        file: format!("{STAGED_DIR}/{filename}"),
    });
    atomic_write_json(&dir.join(POINTER_FILE), &ptr)?;
    Ok(ptr)
}

/// Quarantine/revoke a catalog digest (e.g. bad datum or revoked terms) so rollback can never restore it.
pub fn revoke_catalog(dir: &Path, digest: &str, reason: &str) -> Result<CatalogPointer, String> {
    if reason.trim().is_empty() || reason.len() > 512 { return Err("bounded revocation reason required".into()); }
    let _ = digest_filename(digest)?;
    let _lock = catalog_ops_lock(dir)?;
    let mut ptr = load_pointer(dir)?;
    if !ptr.revoked.iter().any(|r| r.digest == digest) {
        ptr.revoked.push(CatalogRevocation { digest: digest.into(), reason: reason.into() });
    }
    if ptr.active.as_ref().is_some_and(|a| a.digest == digest) {
        ptr.active = None;
    }
    atomic_write_json(&dir.join(POINTER_FILE), &ptr)?;
    Ok(ptr)
}

/// Roll back to the latest compatible, non-revoked catalog entry in history.
pub fn rollback_catalog(dir: &Path) -> Result<(CatalogPointer, PathBuf), String> {
    let _lock = catalog_ops_lock(dir)?;
    let mut ptr = load_pointer(dir)?;
    while let Some(prev) = ptr.history.pop() {
        if ptr.revoked.iter().any(|r| r.digest == prev.digest) {
            continue;
        }
        let target_path = dir.join(&prev.file);
        let verified = ElevationCatalog::load(&target_path)?;
        if verified.digest != prev.digest {
            return Err("rollback target failed integrity check".into());
        }
        ptr.active = Some(prev);
        atomic_write_json(&dir.join(POINTER_FILE), &ptr)?;
        return Ok((ptr, target_path));
    }
    Err("no non-revoked compatible catalog available for rollback".into())
}

pub fn run_ops_cli(args: &[String]) -> Result<bool, String> {
    let mut args = args.iter();
    if args.next().map(String::as_str) != Some("context-catalog-ops") { return Ok(false); }
    let cmd = args.next().map(String::as_str).ok_or("usage: context-catalog-ops <stage|promote|rollback|revoke> ...")?;
    let dir = Path::new(args.next().ok_or("missing catalog directory")?);
    match cmd {
        "stage" => {
            let src = Path::new(args.next().ok_or("missing candidate file path")?);
            let entry = stage_catalog(dir, src)?;
            println!("{}", serde_json::to_string_pretty(&entry).map_err(|e| e.to_string())?);
        }
        "promote" => {
            let digest = args.next().ok_or("missing catalog digest")?;
            let ptr = promote_catalog(dir, digest)?;
            println!("{}", serde_json::to_string_pretty(&ptr).map_err(|e| e.to_string())?);
        }
        "revoke" => {
            let digest = args.next().ok_or("missing catalog digest")?;
            let reason = args.next().ok_or("missing revocation reason")?;
            let ptr = revoke_catalog(dir, digest, reason)?;
            println!("{}", serde_json::to_string_pretty(&ptr).map_err(|e| e.to_string())?);
        }
        "rollback" => {
            let (ptr, _) = rollback_catalog(dir)?;
            println!("{}", serde_json::to_string_pretty(&ptr).map_err(|e| e.to_string())?);
        }
        _ => return Err("unknown context-catalog-ops subcommand".into()),
    }
    Ok(true)
}
