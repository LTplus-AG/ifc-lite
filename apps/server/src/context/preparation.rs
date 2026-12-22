// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::index::{cancelled, QueryPlan};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub enum PreparationResult {
    NoSource {
        reason: String,
    },
    Failed {
        reason: String,
    },
    Prepared {
        #[serde(serialize_with = "serialize_catalog")]
        catalog: Arc<CompleteCatalog>,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Artifact {
    pub name: String,
    pub sha256: String,
    pub byte_length: usize,
}
#[derive(Debug, Serialize)]
pub struct CompleteCatalog {
    pub artifacts: Vec<Artifact>,
    #[serde(skip)]
    pub(super) bytes: Vec<Vec<u8>>,
}
fn serialize_catalog<S: serde::Serializer>(
    value: &Arc<CompleteCatalog>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    value.as_ref().serialize(serializer)
}
impl CompleteCatalog {
    /// A complete transaction: none of its artifacts becomes visible until all validate.
    pub fn validate(artifacts: Vec<(String, String, Vec<u8>)>, cap: usize) -> Result<Self, String> {
        if artifacts.is_empty() || artifacts.len() > 64 {
            return Err("catalog requires 1..64 complete artifacts".into());
        }
        let mut names = std::collections::HashSet::new();
        let mut total = 0;
        let mut catalog = Self {
            artifacts: Vec::new(),
            bytes: Vec::new(),
        };
        for (name, expected, data) in artifacts {
            if !(name.ends_with(".glb") || name.ends_with(".citymodel.json"))
                || name.contains('/')
                || name.contains('\\')
                || !names.insert(name.clone())
            {
                return Err("artifact name is invalid or duplicated".into());
            }
            super::index::bounded_add(&mut total, data.len(), cap, "prepared bytes")?;
            // Validate the complete GLB container, including every chunk boundary.
            if name.ends_with(".glb") {
                validate_glb(&data)?;
            } else {
                let model: ifc_lite_city_model::CityModel = serde_json::from_slice(&data).map_err(|e| e.to_string())?;
                if !model.complete || model.features.is_empty() || model.metadata.get("artifact_kind").and_then(|v|v.as_str()) != Some("context-footprint-intermediate-v1") {
                    return Err("invalid footprint intermediate".into());
                }
            }
            let digest = hex::encode(Sha256::digest(&data));
            if digest != expected {
                return Err("artifact digest mismatch".into());
            }
            catalog.artifacts.push(Artifact {
                name,
                sha256: digest,
                byte_length: data.len(),
            });
            catalog.bytes.push(data);
        }
        Ok(catalog)
    }
}
fn validate_glb(data: &[u8]) -> Result<(), String> {
    if data.len() < 20 || &data[..4] != b"glTF" {
        return Err("invalid GLB header".into());
    }
    let word = |offset: usize| -> Result<usize, String> {
        let bytes: [u8; 4] = data
            .get(offset..offset + 4)
            .ok_or("truncated GLB")?
            .try_into()
            .map_err(|_| "truncated GLB")?;
        Ok(u32::from_le_bytes(bytes) as usize)
    };
    if word(4)? != 2 || word(8)? != data.len() {
        return Err("incomplete GLB".into());
    }
    let mut cursor = 12;
    let mut first = true;
    while cursor < data.len() {
        let length = word(cursor)?;
        let kind = word(cursor + 4)?;
        let start = cursor.checked_add(8).ok_or("GLB size overflow")?;
        let end = start.checked_add(length).ok_or("GLB size overflow")?;
        if !length.is_multiple_of(4) || end > data.len() {
            return Err("invalid GLB chunk".into());
        }
        if first {
            if kind != 0x4e4f534a {
                return Err("GLB first chunk must be JSON".into());
            }
            let json: serde_json::Value =
                serde_json::from_slice(&data[start..end]).map_err(|e| e.to_string())?;
            if json.pointer("/asset/version").and_then(|v| v.as_str()) != Some("2.0") {
                return Err("invalid glTF asset".into());
            }
            first = false;
        }
        cursor = end;
    }
    Ok(())
}

pub fn job_key(plan: &QueryPlan, geometry_inputs: &serde_json::Value) -> Result<String, String> {
    let encoded = serde_json::to_vec(&("context-pilot-v1", plan, geometry_inputs))
        .map_err(|e| e.to_string())?;
    Ok(hex::encode(Sha256::digest(encoded)))
}
struct Slot {
    result: Mutex<Option<Arc<PreparationResult>>>,
    changed: Condvar,
}
pub struct PreparationStore {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    active: Mutex<usize>,
    max_jobs: usize,
    max_entries: usize,
    max_cache_bytes: usize,
    cached_bytes: Mutex<usize>,
}
impl PreparationStore {
    pub fn new(max_jobs: usize, max_entries: usize, max_cache_bytes: usize) -> Self {
        Self {
            slots: Mutex::new(HashMap::new()),
            active: Mutex::new(0),
            max_jobs,
            max_entries,
            max_cache_bytes,
            cached_bytes: Mutex::new(0),
        }
    }
    /// Same-key callers share one execution. Waiting callers can cancel independently.
    /// Panics and cancelled leaders terminate the slot with a visible failure.
    pub fn run<F>(
        &self,
        key: String,
        cancel: &AtomicBool,
        build: F,
    ) -> Result<Arc<PreparationResult>, String>
    where
        F: FnOnce() -> Result<PreparationResult, String>,
    {
        cancelled(cancel)?;
        let (slot, leader) = {
            let mut slots = self.slots.lock().map_err(|_| "job map poisoned")?;
            if let Some(slot) = slots.get(&key) {
                (slot.clone(), false)
            } else {
                if slots.len() >= self.max_entries {
                    return Err("job entries cap exceeded".into());
                }
                let mut active = self.active.lock().map_err(|_| "job count poisoned")?;
                if *active >= self.max_jobs {
                    return Err("preparation concurrency cap exceeded".into());
                }
                *active += 1;
                let slot = Arc::new(Slot {
                    result: Mutex::new(None),
                    changed: Condvar::new(),
                });
                slots.insert(key, slot.clone());
                (slot, true)
            }
        };
        if leader {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(build))
                .map_err(|_| "preparation panicked".to_string())
                .and_then(|v| v)
                .and_then(|value| {
                    cancelled(cancel)?;
                    if let PreparationResult::Prepared { catalog } = &value {
                        let mut cached = self
                            .cached_bytes
                            .lock()
                            .map_err(|_| "cache counter poisoned")?;
                        let size = catalog
                            .bytes
                            .iter()
                            .try_fold(0usize, |n, bytes| n.checked_add(bytes.len()))
                            .ok_or("cache bytes overflow")?;
                        let next = cached.checked_add(size).ok_or("cache bytes overflow")?;
                        if next > self.max_cache_bytes {
                            return Err("prepared cache bytes cap exceeded".into());
                        }
                        *cached = next;
                    }
                    Ok(value)
                });
            let result =
                Arc::new(result.unwrap_or_else(|reason| PreparationResult::Failed { reason }));
            *slot.result.lock().map_err(|_| "job slot poisoned")? = Some(result.clone());
            *self.active.lock().map_err(|_| "job count poisoned")? -= 1;
            slot.changed.notify_all();
            return Ok(result);
        }
        let mut result = slot.result.lock().map_err(|_| "job slot poisoned")?;
        loop {
            cancelled(cancel)?;
            if let Some(result) = result.as_ref() {
                return Ok(result.clone());
            }
            result = slot
                .changed
                .wait_timeout(result, Duration::from_millis(20))
                .map_err(|_| "job slot poisoned")?
                .0;
        }
    }
}
