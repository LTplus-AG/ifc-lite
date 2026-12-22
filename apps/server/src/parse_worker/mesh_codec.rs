// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A streamed batch of meshes on the worker wire.
//!
//! Binary rather than JSON: vertex buffers are most of a model, and printing
//! and re-parsing every float would cost seconds on a large one. Every field
//! the server reads crosses, including the ones serde skips (`instance`,
//! `local_bounds`, `local_to_world`), which the shared-shapes Parquet layout
//! needs. The exhaustive destructuring in [`encode_mesh`] makes a new
//! `MeshData` field a compile error here rather than a silently dropped value.
//! The one field left behind, `presentation`, is read by no server transport.

use crate::types::MeshData;
use ifc_lite_geometry::InstanceMeta;
use ifc_lite_processing::style::SpecularMaterial;
use std::io;

/// The fewest bytes a mesh encodes to (ids, empty strings and arrays, colour,
/// origin, the option flags), for bounding a declared count.
const MIN_ENCODED_MESH: usize = 4 + 8 + 4 + 8 * 3 + 16 + 2 + 1 + 1 + 24;

/// About the most a streamed batch frame carries. The server holds a few
/// copies of a frame while it turns it into an event (decoded meshes, JSON,
/// the SSE line), none charged, so frames stay small whatever the model.
pub(crate) const BATCH_FRAME_BYTES: usize = 8 << 20;

/// Encode one batch: its number, its baked basis, its meshes and their
/// finishes (`finishes[i]` is `meshes[i]`'s; missing ones are unauthored).
#[cfg(test)]
pub(crate) fn encode_batch(
    batch_number: usize,
    baked_basis: Option<&[f64; 16]>,
    meshes: &[ifc_lite_processing::MeshData],
    finishes: &[Option<SpecularMaterial>],
) -> Vec<u8> {
    let mut number = batch_number - 1;
    let mut out = Vec::new();
    encode_batches(&mut number, baked_basis, meshes, finishes, usize::MAX, |batch| {
        out = batch;
        true
    });
    out
}

/// Encode `meshes` as batches of at most `bound` bytes, each handed to
/// `send`; only a single mesh larger than `bound` makes a larger batch, alone.
/// Each takes the next `number`. Stops when `send` returns `false`.
pub(crate) fn encode_batches(
    number: &mut usize,
    baked_basis: Option<&[f64; 16]>,
    meshes: &[ifc_lite_processing::MeshData],
    finishes: &[Option<SpecularMaterial>],
    bound: usize,
    mut send: impl FnMut(Vec<u8>) -> bool,
) {
    let (mut out, mut count_at, mut count) = (Vec::new(), 0, 0u64);
    let start = |out: &mut Vec<u8>, number: &mut usize| {
        *number += 1;
        put_u64(out, *number as u64);
        put_opt(out, baked_basis, |out, basis| basis.iter().for_each(|v| put_f64(out, *v)));
        put_u64(out, 0);
        out.len() - 8
    };
    let finish = |out: &mut Vec<u8>, at: usize, count: u64| {
        out[at..at + 8].copy_from_slice(&count.to_le_bytes());
        std::mem::take(out)
    };
    for (i, mesh) in meshes.iter().enumerate() {
        let finish_of = finishes.get(i).copied().flatten().unwrap_or_default();
        if count == 0 {
            count_at = start(&mut out, number);
        }
        let before = out.len();
        encode_mesh(&mut out, mesh, finish_of);
        if count > 0 && out.len() > bound {
            // This mesh would carry the batch past the bound: send it without,
            // and write it again into the next (no second copy of it is held).
            out.truncate(before);
            if !send(finish(&mut out, count_at, count)) {
                return;
            }
            count_at = start(&mut out, number);
            encode_mesh(&mut out, mesh, finish_of);
            count = 0;
        }
        count += 1;
        if out.len() >= bound || i + 1 == meshes.len() {
            let batch = finish(&mut out, count_at, count);
            count = 0;
            if !send(batch) {
                return;
            }
        }
    }
}

/// Decode what [`encode_batch`] wrote.
pub(crate) fn decode_batch(bytes: &[u8]) -> io::Result<(usize, Option<[f64; 16]>, Vec<MeshData>)> {
    let mut input = bytes;
    let batch_number = get_u64(&mut input)? as usize;
    let baked_basis = get_opt(&mut input, get_f64x16)?;
    let count = get_u64(&mut input)? as usize;
    // Preallocate no more meshes than the bytes left could encode.
    let mut meshes = Vec::with_capacity(count.min(input.len() / MIN_ENCODED_MESH));
    for _ in 0..count {
        meshes.push(decode_mesh(&mut input)?);
    }
    Ok((batch_number, baked_basis, meshes))
}

fn encode_mesh(out: &mut Vec<u8>, mesh: &ifc_lite_processing::MeshData, finish: SpecularMaterial) {
    let ifc_lite_processing::MeshData {
        express_id,
        ifc_type,
        global_id,
        name,
        presentation_layer,
        positions,
        normals,
        indices,
        color,
        material_name,
        geometry_item_id,
        material_id,
        properties,
        uvs,
        texture,
        geometry_class,
        origin,
        instance,
        local_bounds,
        local_to_world,
        presentation: _,
    } = mesh;
    put_u32(out, *express_id);
    put_str(out, ifc_type);
    for text in [global_id, name, presentation_layer, material_name] {
        put_opt(out, text.as_deref(), put_str);
    }
    put_f32s(out, positions);
    put_f32s(out, normals);
    put_u64(out, indices.len() as u64);
    out.extend(indices.iter().flat_map(|v| v.to_le_bytes()));
    color.iter().for_each(|v| put_f32(out, *v));
    for id in [geometry_item_id, material_id] {
        put_opt(out, id.as_ref(), |out, v| put_u32(out, *v));
    }
    // Rare and small: CBOR keeps the nested shapes in one place.
    put_opt(out, properties.as_ref(), put_cbor);
    put_opt(out, uvs.as_deref(), put_f32s);
    put_opt(out, texture.as_ref(), put_cbor);
    out.push(*geometry_class);
    origin.iter().for_each(|v| put_f64(out, *v));
    put_opt(out, instance.as_ref(), put_instance);
    put_opt(out, local_bounds.as_ref(), |out, b| {
        b.iter().for_each(|v| put_f32(out, *v))
    });
    put_opt(out, local_to_world.as_ref(), |out, m| {
        m.iter().for_each(|v| put_f64(out, *v))
    });
    for finish in [finish.metallic, finish.roughness] {
        put_opt(out, finish.as_ref(), |out, v| put_f32(out, *v));
    }
}

fn decode_mesh(input: &mut &[u8]) -> io::Result<MeshData> {
    let express_id = get_u32(input)?;
    let ifc_type = get_str(input)?;
    let [global_id, name, presentation_layer, material_name] = [
        get_opt(input, get_str)?,
        get_opt(input, get_str)?,
        get_opt(input, get_str)?,
        get_opt(input, get_str)?,
    ];
    let positions = get_f32s(input)?;
    let normals = get_f32s(input)?;
    let indices = get_u32s(input)?;
    let color = [
        get_f32(input)?,
        get_f32(input)?,
        get_f32(input)?,
        get_f32(input)?,
    ];
    let geometry_item_id = get_opt(input, get_u32)?;
    let material_id = get_opt(input, get_u32)?;
    let properties = get_opt(input, get_cbor)?;
    let uvs = get_opt(input, get_f32s)?;
    let texture = get_opt(input, get_cbor)?;
    let geometry_class = take(input, 1)?[0];
    let origin = [get_f64(input)?, get_f64(input)?, get_f64(input)?];
    let instance = get_opt(input, get_instance)?;
    let local_bounds = get_opt(input, |input| {
        let mut b = [0f32; 6];
        b.iter_mut()
            .try_for_each(|v| get_f32(input).map(|x| *v = x))?;
        Ok(b)
    })?;
    let local_to_world = get_opt(input, get_f64x16)?;
    let metallic = get_opt(input, get_f32)?;
    let roughness = get_opt(input, get_f32)?;
    let mut mesh = ifc_lite_processing::MeshData::new(
        express_id, ifc_type, positions, normals, indices, color,
    );
    mesh.global_id = global_id;
    mesh.name = name;
    mesh.presentation_layer = presentation_layer;
    mesh.material_name = material_name;
    mesh.geometry_item_id = geometry_item_id;
    mesh.material_id = material_id;
    mesh.properties = properties;
    mesh.uvs = uvs;
    mesh.texture = texture;
    mesh.geometry_class = geometry_class;
    mesh.origin = origin;
    mesh.instance = instance;
    mesh.local_bounds = local_bounds;
    mesh.local_to_world = local_to_world;
    Ok(MeshData {
        mesh,
        metallic,
        roughness,
    })
}

fn put_instance(out: &mut Vec<u8>, meta: &InstanceMeta) {
    let InstanceMeta {
        transform,
        local_transform,
        canonical_transform,
        rep_identity,
        instanceable,
    } = meta;
    transform.iter().for_each(|v| put_f64(out, *v));
    for m in [local_transform, canonical_transform] {
        put_opt(out, m.as_ref(), |out, m| {
            m.iter().for_each(|v| put_f64(out, *v))
        });
    }
    out.extend_from_slice(&rep_identity.to_le_bytes());
    out.push(u8::from(*instanceable));
}

fn get_instance(input: &mut &[u8]) -> io::Result<InstanceMeta> {
    Ok(InstanceMeta {
        transform: get_f64x16(input)?,
        local_transform: get_opt(input, get_f64x16)?,
        canonical_transform: get_opt(input, get_f64x16)?,
        rep_identity: u128::from_le_bytes(take(input, 16)?.try_into().expect("16 bytes")),
        instanceable: take(input, 1)?[0] != 0,
    })
}

fn put_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}
fn put_u64(out: &mut Vec<u8>, v: u64) {
    out.extend_from_slice(&v.to_le_bytes());
}
fn put_f32(out: &mut Vec<u8>, v: f32) {
    out.extend_from_slice(&v.to_le_bytes());
}
fn put_f64(out: &mut Vec<u8>, v: f64) {
    out.extend_from_slice(&v.to_le_bytes());
}
fn put_str(out: &mut Vec<u8>, v: &str) {
    put_u64(out, v.len() as u64);
    out.extend_from_slice(v.as_bytes());
}
fn put_f32s(out: &mut Vec<u8>, v: &[f32]) {
    put_u64(out, v.len() as u64);
    out.extend(v.iter().flat_map(|x| x.to_le_bytes()));
}
fn put_cbor(out: &mut Vec<u8>, v: &impl serde::Serialize) {
    let bytes = super::protocol::to_cbor(v).unwrap_or_default();
    put_u64(out, bytes.len() as u64);
    out.extend_from_slice(&bytes);
}
fn put_opt<T: ?Sized>(out: &mut Vec<u8>, v: Option<&T>, put: impl FnOnce(&mut Vec<u8>, &T)) {
    out.push(u8::from(v.is_some()));
    if let Some(v) = v {
        put(out, v);
    }
}

fn take<'a>(input: &mut &'a [u8], n: usize) -> io::Result<&'a [u8]> {
    if input.len() < n {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "mesh batch ended early",
        ));
    }
    let (head, rest) = input.split_at(n);
    *input = rest;
    Ok(head)
}
fn get_u32(input: &mut &[u8]) -> io::Result<u32> {
    Ok(u32::from_le_bytes(
        take(input, 4)?.try_into().expect("4 bytes"),
    ))
}
fn get_u64(input: &mut &[u8]) -> io::Result<u64> {
    Ok(u64::from_le_bytes(
        take(input, 8)?.try_into().expect("8 bytes"),
    ))
}
fn get_f32(input: &mut &[u8]) -> io::Result<f32> {
    Ok(f32::from_le_bytes(
        take(input, 4)?.try_into().expect("4 bytes"),
    ))
}
fn get_f64(input: &mut &[u8]) -> io::Result<f64> {
    Ok(f64::from_le_bytes(
        take(input, 8)?.try_into().expect("8 bytes"),
    ))
}
fn get_f64x16(input: &mut &[u8]) -> io::Result<[f64; 16]> {
    let mut m = [0f64; 16];
    m.iter_mut()
        .try_for_each(|v| get_f64(input).map(|x| *v = x))?;
    Ok(m)
}
fn get_str(input: &mut &[u8]) -> io::Result<String> {
    let len = get_u64(input)? as usize;
    String::from_utf8(take(input, len)?.to_vec())
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}
fn get_f32s(input: &mut &[u8]) -> io::Result<Vec<f32>> {
    Ok(get_words(input)?.map(f32::from_le_bytes).collect())
}
fn get_u32s(input: &mut &[u8]) -> io::Result<Vec<u32>> {
    Ok(get_words(input)?.map(u32::from_le_bytes).collect())
}
/// A length-prefixed run of 4-byte words, with an exact size hint.
fn get_words<'a>(input: &mut &'a [u8]) -> io::Result<impl ExactSizeIterator<Item = [u8; 4]> + 'a> {
    let len = get_u64(input)? as usize;
    let bytes = take(
        input,
        len.checked_mul(4)
            .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidData))?,
    )?;
    Ok(bytes.chunks_exact(4).map(|c| c.try_into().expect("4 bytes")))
}
fn get_cbor<T: serde::de::DeserializeOwned>(input: &mut &[u8]) -> io::Result<T> {
    let len = get_u64(input)? as usize;
    super::protocol::from_cbor(take(input, len)?)
}
fn get_opt<T>(
    input: &mut &[u8],
    get: impl FnOnce(&mut &[u8]) -> io::Result<T>,
) -> io::Result<Option<T>> {
    match take(input, 1)?[0] {
        0 => Ok(None),
        _ => get(input).map(Some),
    }
}
