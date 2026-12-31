// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Immutable local preparation transactions. Only a renamed complete directory is visible.
use super::index::{bounded_add, cancelled};
use super::preparation::{Artifact, CompleteCatalog};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

pub const ARTIFACT_CAP: usize = 16 * 1024 * 1024;
const DISK_CAP: usize = 256 * 1024 * 1024;

fn regular_bytes(path: &Path, cap: usize) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > cap as u64 { return Err("cache file type/byte cap refused".into()); }
    let mut bytes = Vec::new();
    File::open(path).map_err(|e| e.to_string())?.take(cap as u64 + 1).read_to_end(&mut bytes).map_err(|e|e.to_string())?;
    if bytes.len() > cap { return Err("cache file byte cap exceeded".into()); }
    Ok(bytes)
}
fn sync_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path).map_err(|e|e.to_string())?;
    file.write_all(bytes).and_then(|()|file.sync_all()).map_err(|e|e.to_string())
}
fn sync_dir(path: &Path) -> Result<(), String> {
    File::open(path).and_then(|f|f.sync_all()).map_err(|e|e.to_string())
}
fn key_path(root: &Path, key: &str) -> Result<PathBuf, String> {
    if key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit()) { return Err("invalid artifact key".into()); }
    Ok(root.join(key))
}
/// The held cache lock. A child process that another thread is starting keeps a
/// copy of this handle until it execs, and closing ours leaves the lock with that
/// copy, so dropping unlocks first. A killed owner runs no `Drop`: the OS releases
/// its lock when the last handle closes.
#[derive(Debug)]
struct WriterLock(File);
impl Drop for WriterLock {
    fn drop(&mut self) { let _ = self.0.unlock(); }
}
/// OS lock ownership spans quota admission, orphan recovery and atomic publication.
/// Dropping the lock, or terminating the process, releases it.
fn writer_lock(root: &Path) -> Result<WriterLock, String> {
    fs::create_dir_all(root).map_err(|e|e.to_string())?;
    if !fs::symlink_metadata(root).map_err(|e|e.to_string())?.is_dir() {
        return Err("cache root must be a directory, not symlink".into());
    }
    let path = root.join(".lock");
    let file = match OpenOptions::new().read(true).write(true).create_new(true).open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            validate_lock(&path)?;
            OpenOptions::new().read(true).write(true).open(&path).map_err(|e|e.to_string())?
        }
        Err(error) => return Err(error.to_string()),
    };
    validate_lock(&path)?;
    if !file.metadata().map_err(|e|e.to_string())?.is_file() { return Err("invalid cache lock handle".into()); }
    file.try_lock().map_err(|e|format!("cache writer busy or lock failed: {e}"))?;
    Ok(WriterLock(file))
}
fn validate_lock(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|e|e.to_string())?;
    if !metadata.is_file() || metadata.len() != 0 { return Err("cache lock must be an empty regular file".into()); }
    Ok(())
}
fn temporary_name(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix(".tmp-") else { return false; };
    let Some((pid, serial)) = suffix.split_once('-') else { return false; };
    pid.parse::<u32>().is_ok_and(|n| n > 0 && n.to_string() == pid)
        && serial.parse::<usize>().is_ok_and(|n| n.to_string() == serial)
}
fn artifact_name(name: &str) -> bool {
    !name.contains('/') && !name.contains('\\')
        && (name == "catalog.json" || name.ends_with(".glb") || name.ends_with(".citymodel.json"))
}
/// Validate the bounded namespace before deleting only recognized abandoned transactions.
/// Caller must retain the exclusive writer lock throughout admission/publication.
#[cfg(test)]
fn admit_root(root: &Path) -> Result<(), String> {
    admit_root_with_reservation(root, ARTIFACT_CAP + 65536)
}
fn admit_root_with_reservation(root: &Path, required: usize) -> Result<(), String> {
    let mut entries = 0;
    let mut total = 0;
    let mut orphan_bytes = 0;
    let mut orphans = Vec::new();
    let mut retained = Vec::new();
    for entry in fs::read_dir(root).map_err(|e|e.to_string())? {
        let entry = entry.map_err(|e|e.to_string())?;
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_str().ok_or("non-UTF8 cache entry refused")?;
        if name == ".lock" { validate_lock(&path)?; continue; }
        bounded_add(&mut entries, 1, 32, "cache entries")?;
        let temporary = temporary_name(name);
        if !temporary && key_path(root, name).is_err() { return Err("unexpected cache directory name".into()); }
        if !fs::symlink_metadata(&path).map_err(|e|e.to_string())?.is_dir() { return Err("cache contains non-directory entry".into()); }
        let mut files = Vec::new();
        let mut entry_bytes = 0usize;
        for file in fs::read_dir(&path).map_err(|e|e.to_string())? {
            if files.len() >= 65 { return Err("cache files cap exceeded".into()); }
            let file = file.map_err(|e|e.to_string())?;
            let filename = file.file_name();
            let filename = filename.to_str().ok_or("non-UTF8 cache filename refused")?;
            if !artifact_name(filename) || (temporary && !matches!(filename, "catalog.json" | "footprints.citymodel.json")) {
                return Err("unexpected cache transaction file".into());
            }
            let metadata = fs::symlink_metadata(file.path()).map_err(|e|e.to_string())?;
            if !metadata.is_file() { return Err("cache contains nonregular file".into()); }
            let size = usize::try_from(metadata.len()).map_err(|e|e.to_string())?;
            bounded_add(&mut total, size, DISK_CAP, "cache disk bytes")?;
            bounded_add(&mut entry_bytes, size, ARTIFACT_CAP + 65536, "cache entry bytes")?;
            if temporary { bounded_add(&mut orphan_bytes, size, DISK_CAP, "orphan bytes")?; }
            files.push(file.path());
        }
        if temporary { orphans.push((path, files)); }
        else {
            let modified = fs::metadata(&path).and_then(|m|m.modified()).map_err(|e|e.to_string())?;
            retained.push((modified, path, files, entry_bytes));
        }
    }
    for (path, files) in orphans {
        for file in files { fs::remove_file(file).map_err(|e|format!("orphan cleanup failed: {e}"))?; }
        fs::remove_dir(path).map_err(|e|format!("orphan cleanup failed: {e}"))?;
    }
    let mut remaining = total - orphan_bytes;
    let mut count = retained.len();
    retained.sort_by(|a,b| a.0.cmp(&b.0).then_with(||a.1.cmp(&b.1)));
    // Evict only validated, wholly-owned complete entries. Readers share this
    // lock, so no reader can observe half an evicted catalog. Cache eviction
    // never removes a frozen/materialized package outside this namespace.
    for (_, path, files, bytes) in retained {
        if count < 32 && remaining <= DISK_CAP.saturating_sub(required) { break; }
        let key = path.file_name().and_then(|n|n.to_str()).ok_or("invalid cache entry name")?;
        let catalog = load_entry(root, key)?.ok_or("cache eviction entry disappeared")?;
        if files.len() != catalog.artifacts.len() + 1 || files.iter().any(|file| {
            let name = file.file_name().and_then(|n|n.to_str()).unwrap_or("");
            name != "catalog.json" && !catalog.artifacts.iter().any(|artifact|artifact.name == name)
        }) { return Err("unexpected cache eviction file; preserved".into()); }
        if catalog.artifacts.len() != 1 || catalog.artifacts[0].name != "footprints.citymodel.json" {
            return Err("unrecognized cache eviction artifact; preserved".into());
        }
        let evicting = temporary_path(root);
        fs::rename(&path, &evicting).map_err(|e|format!("cache eviction rename failed: {e}"))?;
        sync_dir(root)?;
        for file in files {
            fs::remove_file(evicting.join(file.file_name().ok_or("invalid eviction file")?)).map_err(|e|format!("cache eviction failed: {e}"))?;
        }
        fs::remove_dir(evicting).map_err(|e|format!("cache eviction failed: {e}"))?;
        remaining -= bytes; count -= 1;
    }
    if count >= 32 || remaining > DISK_CAP.saturating_sub(required) { return Err("cache capacity unavailable".into()); }
    sync_dir(root)
}

pub fn load(root: &Path, key: &str) -> Result<Option<CompleteCatalog>, String> {
    if !root.exists() { return Ok(None); }
    let _lock = writer_lock(root)?;
    let catalog = load_entry(root, key)?;
    if catalog.is_some() {
        File::open(key_path(root, key)?).and_then(|file|file.set_modified(std::time::SystemTime::now())).map_err(|e|e.to_string())?;
    }
    Ok(catalog)
}
fn load_entry(root: &Path, key: &str) -> Result<Option<CompleteCatalog>, String> {
    let path = key_path(root, key)?;
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
        Ok(m) if !m.is_dir() => return Err("cache job must be a directory, not symlink".into()),
        Ok(_) => {}
    }
    let manifest = regular_bytes(&path.join("catalog.json"), 65536)?;
    let artifacts: Vec<Artifact> = serde_json::from_slice(&manifest).map_err(|e|e.to_string())?;
    if artifacts.len() > 64 { return Err("cache catalog count cap exceeded".into()); }
    let mut data = Vec::new();
    let mut total = 0;
    for artifact in artifacts {
        if artifact.name.contains('/') || artifact.name.contains('\\') { return Err("invalid cache artifact path".into()); }
        let bytes = regular_bytes(&path.join(&artifact.name), ARTIFACT_CAP.saturating_sub(total))?;
        bounded_add(&mut total, bytes.len(), ARTIFACT_CAP, "cached artifact bytes")?;
        if bytes.len() != artifact.byte_length { return Err("cached artifact length mismatch".into()); }
        data.push((artifact.name, artifact.sha256, bytes));
    }
    CompleteCatalog::validate(data, ARTIFACT_CAP).map(Some)
}

fn temporary_path(root: &Path) -> PathBuf {
    static SERIAL: AtomicUsize = AtomicUsize::new(0);
    root.join(format!(".tmp-{}-{}", std::process::id(), SERIAL.fetch_add(1, Ordering::Relaxed)))
}

fn bytes_for_catalog(catalog: &CompleteCatalog) -> Result<usize, String> {
    let manifest = serde_json::to_vec(&catalog.artifacts).map_err(|e|e.to_string())?;
    Ok(catalog.bytes.iter().map(Vec::len).sum::<usize>() + manifest.len())
}

pub fn publish(root: &Path, key: &str, bytes: Vec<u8>, cancel: &AtomicBool) -> Result<CompleteCatalog, String> {
    cancelled(cancel)?;
    let _writer_lock = writer_lock(root)?;
    if let Some(catalog) = load_entry(root, key)? { return Ok(catalog); }
    let catalog = CompleteCatalog::validate(vec![("footprints.citymodel.json".into(), hex::encode(Sha256::digest(&bytes)), bytes)], ARTIFACT_CAP)?;
    admit_root_with_reservation(root, bytes_for_catalog(&catalog)?)?;
    let temporary = temporary_path(root);
    fs::create_dir(&temporary).map_err(|e|e.to_string())?;
    let result = (|| {
        for (artifact, bytes) in catalog.artifacts.iter().zip(&catalog.bytes) {
            cancelled(cancel)?;
            sync_write(&temporary.join(&artifact.name), bytes)?;
        }
        sync_write(&temporary.join("catalog.json"), &serde_json::to_vec(&catalog.artifacts).map_err(|e|e.to_string())?)?;
        sync_dir(&temporary)?;
        cancelled(cancel)?;
        let destination = key_path(root, key)?;
        match fs::rename(&temporary, &destination) {
            Ok(()) => { sync_dir(root)?; Ok(catalog) }
            Err(error) => match load_entry(root, key)? {
                Some(winner) => Ok(winner), None => Err(error.to_string()),
            }
        }
    })();
    if temporary.exists() { fs::remove_dir_all(&temporary).map_err(|e|format!("temporary cleanup failed: {e}"))?; }
    result
}

/// Stop JSON serialization before allocating beyond the artifact budget.
pub fn encode_bounded(value: &impl serde::Serialize, cap: usize) -> Result<Vec<u8>, String> {
    struct Writer { bytes: Vec<u8>, cap: usize }
    impl Write for Writer {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            if data.len() > self.cap.saturating_sub(self.bytes.len()) {
                return Err(std::io::Error::other("serialized artifact byte cap exceeded"));
            }
            self.bytes.extend_from_slice(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }
    let mut writer = Writer { bytes: Vec::new(), cap };
    serde_json::to_writer(&mut writer, value).map_err(|e|e.to_string())?;
    Ok(writer.bytes)
}

#[cfg(test)]
#[path = "durable_tests.rs"]
mod tests;
