// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use arrow::array::{Array, StructArray};
use bytes::Bytes;
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use parquet::arrow::ProjectionMask;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Component, Path};
use std::sync::atomic::{AtomicBool, Ordering};

pub const PINNED_RELEASE: &str = "2026-11-18.0";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Bounds {
    pub west: f64,
    pub south: f64,
    pub east: f64,
    pub north: f64,
}
impl Bounds {
    pub fn valid(self) -> bool {
        [self.west, self.south, self.east, self.north]
            .iter()
            .all(|v| v.is_finite())
            && (-180.0..=180.0).contains(&self.west)
            && (-180.0..=180.0).contains(&self.east)
            && self.south >= -90.0
            && self.north <= 90.0
            && self.south <= self.north
    }
    pub fn intersects(self, other: Self) -> bool {
        let intervals = |b: Self| {
            if b.west <= b.east {
                [(b.west, b.east), (b.west, b.east)]
            } else {
                [(b.west, 180.0), (-180.0, b.east)]
            }
        };
        self.south <= other.north
            && other.south <= self.north
            && intervals(self)
                .iter()
                .any(|a| intervals(other).iter().any(|b| a.0 <= b.1 && b.0 <= a.1))
    }
    fn union(self, other: Self) -> Self {
        let crossing = self.west > self.east || other.west > other.east;
        Self {
            west: if crossing {
                -180.0
            } else {
                self.west.min(other.west)
            },
            east: if crossing {
                180.0
            } else {
                self.east.max(other.east)
            },
            south: self.south.min(other.south),
            north: self.north.max(other.north),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub release: String,
    pub license: String,
    pub attribution: String,
    pub source_scope: String,
    pub shards: Vec<ShardInput>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShardInput {
    pub path: String,
    pub sha256: String,
    pub feature_type: String,
}

#[derive(Clone, Copy)]
pub struct Limits {
    pub max_shards: usize,
    pub max_source_bytes: usize,
    pub max_decoded_bytes: usize,
    pub max_rows: usize,
    pub max_row_groups: usize,
    pub batch_rows: usize,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            max_shards: 8,
            max_source_bytes: 64 * 1024 * 1024,
            max_decoded_bytes: 128 * 1024 * 1024,
            max_rows: 100_000,
            max_row_groups: 64,
            batch_rows: 1024,
        }
    }
}
#[derive(Clone)]
pub struct Group {
    pub bounds: Option<Bounds>,
    pub rows: usize,
    pub decoded_bytes: usize,
}
pub struct Shard {
    pub input: ShardInput,
    pub bytes: Bytes,
    pub groups: Vec<Group>,
}
pub struct SourceIndex {
    pub manifest: Manifest,
    pub shards: Vec<Shard>,
    pub admission_bytes: usize,
    pub digest: String,
}
#[derive(Clone, Debug, Serialize)]
pub struct Selection {
    pub shard: usize,
    pub groups: Vec<usize>,
}
#[derive(Clone, Debug, Serialize)]
pub struct QueryPlan {
    pub bounds: Bounds,
    pub selections: Vec<Selection>,
    pub scanned_rows: usize,
    pub declared_decode_bytes: usize,
    pub index_digest: String,
}

pub fn cancelled(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        Err("cancelled".into())
    } else {
        Ok(())
    }
}
pub fn bounded_add(value: &mut usize, amount: usize, cap: usize, name: &str) -> Result<(), String> {
    *value = value
        .checked_add(amount)
        .ok_or_else(|| format!("{name} overflow"))?;
    if *value > cap {
        return Err(format!("{name} cap exceeded"));
    }
    Ok(())
}

pub fn row_bounds(column: &StructArray, row: usize) -> Result<Bounds, String> {
    if column.is_null(row) {
        return Err("null bbox cannot be indexed".into());
    }
    let number = |name| -> Result<f64, String> {
        let values = column.column_by_name(name).ok_or_else(|| format!("bbox.{name} missing"))?;
        super::footprints::source_value(values.as_ref(), row)?.as_f64()
            .ok_or_else(|| format!("bbox.{name} must be a non-null finite number"))
    };
    let bounds = Bounds {
        west: number("xmin")?,
        south: number("ymin")?,
        east: number("xmax")?,
        north: number("ymax")?,
    };
    if !bounds.valid() {
        return Err("invalid geographic bbox".into());
    }
    Ok(bounds)
}

fn validate_manifest(manifest: &Manifest, limits: Limits) -> Result<(), String> {
    if manifest.release != PINNED_RELEASE {
        return Err("unsupported pinned release".into());
    }
    if manifest.license.trim().is_empty()
        || manifest.attribution.trim().is_empty()
        || manifest.source_scope.trim().is_empty()
    {
        return Err("license, attribution and source_scope are required".into());
    }
    if manifest.shards.len() > limits.max_shards || limits.batch_rows == 0 {
        return Err("invalid admission limits".into());
    }
    Ok(())
}

impl SourceIndex {
    pub fn admit(
        root: &Path,
        manifest: Manifest,
        limits: Limits,
        cancel: &AtomicBool,
    ) -> Result<Self, String> {
        cancelled(cancel)?;
        validate_manifest(&manifest, limits)?;
        let root = root.canonicalize().map_err(|e| e.to_string())?;
        let mut shards = Vec::new();
        let (mut admission_bytes, mut rows, mut decoded, mut groups_used) = (0, 0, 0, 0);
        let mut seen = std::collections::HashSet::new();
        for input in &manifest.shards {
            cancelled(cancel)?;
            if !["building", "building_part"].contains(&input.feature_type.as_str()) {
                return Err("unsupported feature type".into());
            }
            let relative = Path::new(&input.path);
            if input.path.contains([':', '*', '?', '\\'])
                || relative.as_os_str().is_empty()
                || relative
                    .components()
                    .any(|c| !matches!(c, Component::Normal(_)))
            {
                return Err("shard path must be a local relative path without traversal".into());
            }
            let path = root
                .join(relative)
                .canonicalize()
                .map_err(|e| e.to_string())?;
            if !path.starts_with(&root) || !seen.insert(path.clone()) {
                return Err("escaped or duplicate shard".into());
            }
            let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
            let metadata = file.metadata().map_err(|e| e.to_string())?;
            if !metadata.is_file() {
                return Err("shard must be a regular file".into());
            }
            let length = usize::try_from(metadata.len()).map_err(|_| "source size overflow")?;
            bounded_add(
                &mut admission_bytes,
                length,
                limits.max_source_bytes,
                "admission bytes",
            )?;
            // A bounded read protects against a file growing after metadata was inspected.
            use std::io::Read;
            let mut data = Vec::new();
            file.by_ref()
                .take(length as u64 + 1)
                .read_to_end(&mut data)
                .map_err(|e| e.to_string())?;
            if data.len() != length {
                return Err("source changed during admission".into());
            }
            if hex::encode(Sha256::digest(&data)) != input.sha256 {
                return Err("source digest mismatch".into());
            }
            let bytes = Bytes::from(data);
            let builder = ParquetRecordBatchReaderBuilder::try_new(bytes.clone())
                .map_err(|e| e.to_string())?;
            super::reader::validate_schema(builder.schema(), &input.feature_type)?;
            super::reader::validate_geoparquet(
                builder.metadata().file_metadata().key_value_metadata(),
            )?;
            let bbox_index = builder
                .schema()
                .index_of("bbox")
                .map_err(|e| e.to_string())?;
            let mask = ProjectionMask::roots(builder.parquet_schema(), [bbox_index]);
            let metadata = builder.metadata().clone();
            let mut groups = Vec::new();
            for (index, group) in metadata.row_groups().iter().enumerate() {
                cancelled(cancel)?;
                bounded_add(
                    &mut groups_used,
                    1,
                    limits.max_row_groups,
                    "admission rowgroups",
                )?;
                let count = usize::try_from(group.num_rows()).map_err(|_| "invalid row count")?;
                let size =
                    usize::try_from(group.total_byte_size()).map_err(|_| "invalid decoded size")?;
                bounded_add(&mut rows, count, limits.max_rows, "admission rows")?;
                bounded_add(
                    &mut decoded,
                    size,
                    limits.max_decoded_bytes,
                    "admission declared decode bytes",
                )?;
                let reader = ParquetRecordBatchReaderBuilder::try_new(bytes.clone())
                    .map_err(|e| e.to_string())?
                    .with_row_groups(vec![index])
                    .with_projection(mask.clone())
                    .with_batch_size(limits.batch_rows)
                    .build()
                    .map_err(|e| e.to_string())?;
                let mut bounds = None;
                let mut actual_rows = 0;
                for batch in reader {
                    cancelled(cancel)?;
                    let batch = batch.map_err(|e| e.to_string())?;
                    bounded_add(
                        &mut actual_rows,
                        batch.num_rows(),
                        count,
                        "actual row count",
                    )?;
                    let boxes = batch
                        .column(0)
                        .as_any()
                        .downcast_ref::<StructArray>()
                        .ok_or("bbox must be Struct")?;
                    for row in 0..batch.num_rows() {
                        let b = row_bounds(boxes, row)?;
                        bounds = Some(bounds.map_or(b, |old: Bounds| old.union(b)));
                    }
                }
                if actual_rows != count {
                    return Err("rowgroup count mismatch".into());
                }
                groups.push(Group {
                    bounds,
                    rows: count,
                    decoded_bytes: size,
                });
            }
            shards.push(Shard {
                input: input.clone(),
                bytes,
                groups,
            });
        }
        let encoded = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
        let digest = hex::encode(Sha256::digest(encoded));
        Ok(Self {
            manifest,
            shards,
            admission_bytes,
            digest,
        })
    }

    pub fn query(&self, bounds: Bounds, limits: Limits) -> Result<QueryPlan, String> {
        if !bounds.valid() {
            return Err("invalid query bounds".into());
        }
        let mut plan = QueryPlan {
            bounds,
            selections: Vec::new(),
            scanned_rows: 0,
            declared_decode_bytes: 0,
            index_digest: self.digest.clone(),
        };
        let mut group_count = 0;
        for (shard_index, shard) in self.shards.iter().enumerate() {
            let mut selected = Vec::new();
            for (index, group) in shard.groups.iter().enumerate() {
                if group.bounds.is_some_and(|b| b.intersects(bounds)) {
                    bounded_add(
                        &mut group_count,
                        1,
                        limits.max_row_groups,
                        "query rowgroups",
                    )?;
                    bounded_add(
                        &mut plan.scanned_rows,
                        group.rows,
                        limits.max_rows,
                        "query scanned rows",
                    )?;
                    bounded_add(
                        &mut plan.declared_decode_bytes,
                        group.decoded_bytes,
                        limits.max_decoded_bytes,
                        "query decode bytes",
                    )?;
                    selected.push(index);
                }
            }
            if !selected.is_empty() {
                if plan.selections.len() >= limits.max_shards {
                    return Err("query shards cap exceeded".into());
                }
                plan.selections.push(Selection {
                    shard: shard_index,
                    groups: selected,
                });
            }
        }
        Ok(plan)
    }
}
