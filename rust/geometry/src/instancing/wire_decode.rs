// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The IFNS decoders, split from `wire.rs` (module-size ratchet) when #5984
//! appended trailing field 2. `wire.rs` stays the encoder and the layout's
//! constants; the format itself is documented in `instancing/mod.rs`.

use super::wire::{
    DecodedInstance, DecodedInstanced, DecodedTemplate, HEADER_BYTES, INSTANCED_MAGIC,
    INSTANCE_FINISH_OFFSET, INSTANCE_ITEM_ID_OFFSET, INSTANCE_RECORD_BASE_BYTES,
    INSTANCE_RECORD_ITEM_ID_BYTES, TEMPLATE_RECORD_BYTES,
};

fn field<const N: usize>(bytes: &[u8], offset: usize) -> Option<[u8; N]> {
    bytes.get(offset..)?.first_chunk().copied()
}

fn word(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(field(bytes, offset)?))
}

fn float(bytes: &[u8], offset: usize) -> Option<f32> {
    Some(f32::from_le_bytes(field(bytes, offset)?))
}

struct Tables<'a> {
    templates: std::slice::ChunksExact<'a, u8>,
    instances: std::slice::ChunksExact<'a, u8>,
    data: &'a [u8],
}

/// Both readers need complete tables. Only the geometry reader needs the pools.
fn tables(bytes: &[u8]) -> Option<Tables<'_>> {
    let (header, body) = bytes.split_at_checked(HEADER_BYTES)?;
    let version = word(header, 4)?;
    if word(header, 0)? != INSTANCED_MAGIC || version == 0 {
        return None;
    }
    // v1 reserved the stride word. v2+ may append fields to the base record,
    // including fields unknown to this reader. A zero stride still means v1
    // layout. Misaligned strides would break the TS reader's typed pool views.
    let declared = if version >= 2 { word(header, 28)? as usize } else { 0 };
    let stride = if declared == 0 { INSTANCE_RECORD_BASE_BYTES } else { declared };
    if stride < INSTANCE_RECORD_BASE_BYTES || !stride.is_multiple_of(4) {
        return None;
    }

    // Check byte counts even on wasm32, before reserving any output storage.
    let template_count = word(header, 8)? as usize;
    let instance_count = word(header, 12)? as usize;
    let template_bytes = template_count.checked_mul(TEMPLATE_RECORD_BYTES)?;
    let (templates, rest) = body.split_at_checked(template_bytes)?;
    let (instances, data) = rest.split_at_checked(instance_count.checked_mul(stride)?)?;
    Some(Tables {
        templates: templates.chunks_exact(TEMPLATE_RECORD_BYTES),
        instances: instances.chunks_exact(stride),
        data,
    })
}

/// Offsets and lengths count four-byte elements. Restrict each read to its
/// own pool, even when another pool or an optional trailer follows it.
struct Pool<'a> {
    words: &'a [[u8; 4]],
    remaining: usize,
}

impl<'a> Pool<'a> {
    fn take(data: &mut &'a [u8], count: usize) -> Option<Self> {
        let (bytes, rest) = data.split_at_checked(count.checked_mul(4)?)?;
        *data = rest;
        Some(Self { words: bytes.as_chunks::<4>().0, remaining: count })
    }

    fn read<T>(&mut self, start: u32, len: u32, decode: fn([u8; 4]) -> T) -> Option<Vec<T>> {
        let len = len as usize;
        let range = self.words.get(start as usize..)?.get(..len)?;
        // Match the TS decoder: ranges may arrive out of order, but copying
        // overlapping ranges must never allocate more elements than the pool.
        self.remaining = self.remaining.checked_sub(len)?;
        Some(range.iter().copied().map(decode).collect())
    }
}

/// Decode an instanced shard. Reject invalid tables, truncated pools and
/// template ranges that exceed a pool individually or in aggregate.
pub fn decode_instanced(bytes: &[u8]) -> Option<DecodedInstanced> {
    let Tables { templates: records, instances, mut data } = tables(bytes)?;
    let mut positions = Pool::take(&mut data, word(bytes, 16)? as usize)?;
    let mut normals = Pool::take(&mut data, word(bytes, 20)? as usize)?;
    let mut indices = Pool::take(&mut data, word(bytes, 24)? as usize)?;

    let mut templates = Vec::with_capacity(records.len());
    for record in records {
        templates.push(DecodedTemplate {
            positions: positions.read(word(record, 0)?, word(record, 4)?, f32::from_le_bytes)?,
            normals: normals.read(word(record, 8)?, word(record, 12)?, f32::from_le_bytes)?,
            indices: indices.read(word(record, 16)?, word(record, 20)?, u32::from_le_bytes)?,
            origin: [
                f64::from_le_bytes(field(record, 24)?),
                f64::from_le_bytes(field(record, 32)?),
                f64::from_le_bytes(field(record, 40)?),
            ],
        });
    }
    let instances = instances.map(decode_instance).collect::<Option<Vec<_>>>()?;
    Some(DecodedInstanced { templates, instances })
}

fn decode_instance(record: &[u8]) -> Option<DecodedInstance> {
    let template_index = word(record, 0)?;
    let entity_id = word(record, 4)?;
    let mut color = [0.0; 4];
    for (k, c) in color.iter_mut().enumerate() {
        *c = float(record, 8 + k * 4)?;
    }
    let mut transform = [0.0; 16];
    for (k, v) in transform.iter_mut().enumerate() {
        *v = float(record, 24 + k * 4)?;
    }
    // STEP ids start at #1. Zero and an absent trailing field both mean no item.
    let item_id = if record.len() >= INSTANCE_RECORD_ITEM_ID_BYTES {
        Some(word(record, INSTANCE_ITEM_ID_OFFSET)?).filter(|&id| id != 0)
    } else {
        None
    };
    Some(DecodedInstance { template_index, entity_id, color, transform, item_id })
}

/// Trailing field 2 of every instance record, in instance order (#5984):
/// `[metallic, roughness]`, NaN where unauthored. Records too short to carry
/// this field read as all-NaN. Only the header and tables need to be present.
pub fn decode_instance_finishes(bytes: &[u8]) -> Option<Vec<[f32; 2]>> {
    tables(bytes)?
        .instances
        .map(|record| {
            if record.len() < INSTANCE_FINISH_OFFSET + 8 {
                return Some([f32::NAN; 2]);
            }
            Some([
                float(record, INSTANCE_FINISH_OFFSET)?,
                float(record, INSTANCE_FINISH_OFFSET + 4)?,
            ])
        })
        .collect()
}

#[cfg(test)]
#[path = "wire_finish_tests.rs"]
mod finish_tests;
