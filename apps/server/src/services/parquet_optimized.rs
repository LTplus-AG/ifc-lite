// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Optimized Parquet serialization using ara3d BimOpenSchema format.
//!
//! Key optimizations over basic Parquet: integer quantized vertices (10,000x
//! multiplier = 0.1mm precision), mesh dedup via content hashing PLUS
//! rotation-aware representation-identity dedup (#3575), byte colors
//! (0-255 instead of float 0-1), optional normals, material dedup.
//!
//! Typical additional compression: 3-5x over basic Parquet format.

use crate::types::MeshData;
use arrow::datatypes::DataType;
use arrow::record_batch::RecordBatch;
use bytes::Bytes;
use parquet::arrow::ArrowWriter;
use parquet::basic::Compression;
use parquet::file::properties::WriterProperties;
use parquet::schema::types::ColumnPath;
use std::io::Cursor;

use super::parquet::check_u32_len;
use super::ParquetError;

use crate::services::parquet_instancing::optimized_wire_version;
#[cfg(test)]
use crate::services::parquet_instancing::IDENTITY_ROTATION;
#[cfg(test)]
use arrow::array::{Float64Array, UInt32Array};

mod dedup;
mod tables;

use dedup::deduplicate_scene;
#[cfg(test)]
use dedup::MaterialKey;
use tables::build_optimized_batches;
#[cfg(test)]
use tables::quantize_position;

/// Vertex multiplier for integer quantization. 10,000 = 0.1mm precision.
pub const VERTEX_MULTIPLIER: f32 = 10_000.0;

/// Serialize mesh data to optimized Parquet format (ara3d BOS-compatible):
/// instances table (entity → mesh/material index, origin, rotation), meshes
/// table (unique geometries), materials table, vertices table (quantized
/// integers), indices table. Dedup covers both bit-identical placements
/// (content hash) and, as of issue #3575, one shape at DIFFERENT rotations
/// (`IfcMappedItem` / shared `IfcRepresentationMap` reuse — furniture, pipe
/// runs, repeated structural members).
///
/// Not `pub`: [`serialize_to_parquet_optimized_with_stats`] below is the only
/// caller, wrapping this to report the unique mesh/material counts THIS same
/// dedup pass produces. A separate content-hash-only stats pass used to live
/// here and would have kept `mesh_reuse_ratio` pinned at ~1.0 even after this
/// fix started deduplicating rotated instances — exactly the blind spot
/// #3575 closes.
fn serialize_to_parquet_optimized(
    meshes: &[MeshData],
    include_normals: bool,
    baked_basis: Option<&ifc_lite_geometry::Matrix4<f64>>,
) -> Result<(Bytes, usize, usize), ParquetError> {
    let scene = deduplicate_scene(meshes, baked_basis);
    let unique_mesh_count = scene.unique_meshes.len();
    let unique_material_count = scene.unique_materials.len();
    let emitted_non_identity_rotation = scene.instances.emitted_non_identity_rotation;
    let batches = build_optimized_batches(scene, include_normals)?;

    let instance_parquet = write_parquet_buffer(&batches.instance)?;
    let mesh_parquet = write_parquet_buffer(&batches.mesh)?;
    let material_parquet = write_parquet_buffer(&batches.material)?;
    let vertex_parquet = write_parquet_buffer(&batches.vertex)?;
    let index_parquet = write_parquet_buffer(&batches.index)?;

    let data = assemble_optimized_output(
        optimized_wire_version(emitted_non_identity_rotation),
        include_normals,
        &instance_parquet,
        &mesh_parquet,
        &material_parquet,
        &vertex_parquet,
        &index_parquet,
    )?;
    Ok((data, unique_mesh_count, unique_material_count))
}

/// Validate the five optimized-writer section lengths against the u32 wire
/// limit. Takes plain lengths, not byte slices, so a >4 GiB test case is just
/// the number `u32::MAX as usize + 1` — no multi-gigabyte buffer needed.
fn check_optimized_section_lengths(
    instance_len: usize, mesh_len: usize, material_len: usize, vertex_len: usize, index_len: usize,
) -> Result<(), ParquetError> {
    let sections = [
        ("instance", instance_len), ("mesh", mesh_len), ("material", material_len),
        ("vertex", vertex_len), ("index", index_len),
    ];
    for (name, len) in sections {
        check_u32_len(name, len)?;
    }
    Ok(())
}

/// Header: `[version:u8][flags:u8][instance_len:u32][mesh_len:u32][material_len:u32][vertex_len:u32][index_len:u32]`
/// Then: `[instance_parquet][mesh_parquet][material_parquet][vertex_parquet][index_parquet]`
///
/// Each section length is a wire-format u32: fail loud via
/// `check_optimized_section_lengths` instead of silently truncating a >4 GiB
/// section into a corrupt length prefix that disagrees with the bytes
/// appended below. Mirrors the guard `parquet::frame_sections`/
/// `frame_combined_sections` apply to the non-optimized writer's sections.
fn assemble_optimized_output(
    version: u8,
    include_normals: bool,
    instance_parquet: &[u8],
    mesh_parquet: &[u8],
    material_parquet: &[u8],
    vertex_parquet: &[u8],
    index_parquet: &[u8],
) -> Result<Bytes, ParquetError> {
    check_optimized_section_lengths(
        instance_parquet.len(), mesh_parquet.len(), material_parquet.len(),
        vertex_parquet.len(), index_parquet.len(),
    )?;

    let mut output = Vec::with_capacity(
        2 + 20 + instance_parquet.len() + mesh_parquet.len() + material_parquet.len()
            + vertex_parquet.len() + index_parquet.len(),
    );

    output.push(version);
    // Flags: bit 0 = has_normals
    output.push(if include_normals { 1u8 } else { 0u8 });

    output.extend_from_slice(&(instance_parquet.len() as u32).to_le_bytes());
    output.extend_from_slice(&(mesh_parquet.len() as u32).to_le_bytes());
    output.extend_from_slice(&(material_parquet.len() as u32).to_le_bytes());
    output.extend_from_slice(&(vertex_parquet.len() as u32).to_le_bytes());
    output.extend_from_slice(&(index_parquet.len() as u32).to_le_bytes());

    output.extend_from_slice(instance_parquet);
    output.extend_from_slice(mesh_parquet);
    output.extend_from_slice(material_parquet);
    output.extend_from_slice(vertex_parquet);
    output.extend_from_slice(index_parquet);

    Ok(Bytes::from(output))
}

/// Write a RecordBatch to a Parquet buffer with LZ4 compression.
/// Dictionary encoding is disabled for numeric columns (floats, integers) as they
/// have high entropy and dictionary encoding provides no benefit while adding significant overhead.
fn write_parquet_buffer(batch: &RecordBatch) -> Result<Vec<u8>, ParquetError> {
    let mut buffer = Vec::new();
    let cursor = Cursor::new(&mut buffer);

    // Build WriterProperties with dictionary disabled for numeric columns
    let mut props_builder = WriterProperties::builder()
        .set_compression(Compression::LZ4_RAW)
        .set_dictionary_enabled(true); // Default: enabled for strings

    // Disable dictionary encoding for all numeric columns (floats and integers)
    // This dramatically speeds up serialization for high-entropy data like vertex coordinates
    for field in batch.schema().fields() {
        let is_numeric = matches!(
            field.data_type(),
            DataType::Float32
                | DataType::Float64
                | DataType::UInt32
                | DataType::UInt64
                | DataType::Int32
                | DataType::Int64
                | DataType::UInt8
                | DataType::Int8
        );

        if is_numeric {
            props_builder = props_builder
                .set_column_dictionary_enabled(ColumnPath::from(field.name().as_str()), false);
        }
    }

    let props = props_builder.build();

    let mut writer = ArrowWriter::try_new(cursor, batch.schema(), Some(props))?;
    writer.write(batch)?;
    writer.close()?;

    Ok(buffer)
}

/// Statistics about the optimized serialization.
#[derive(Debug, Clone, serde::Serialize)]
pub struct OptimizedStats {
    /// Number of input meshes
    pub input_meshes: usize,
    /// Number of unique meshes after deduplication
    pub unique_meshes: usize,
    /// Number of unique materials
    pub unique_materials: usize,
    /// Mesh reuse ratio (higher = more instancing)
    pub mesh_reuse_ratio: f32,
    /// Whether normals are included
    pub has_normals: bool,
}

/// Serialize with stats.
pub fn serialize_to_parquet_optimized_with_stats(
    meshes: &[MeshData],
    include_normals: bool,
    baked_basis: Option<&ifc_lite_geometry::Matrix4<f64>>,
) -> Result<(Bytes, OptimizedStats), ParquetError> {
    let (data, unique_mesh_count, unique_material_count) =
        serialize_to_parquet_optimized(meshes, include_normals, baked_basis)?;

    let stats = OptimizedStats {
        input_meshes: meshes.len(),
        unique_meshes: unique_mesh_count,
        unique_materials: unique_material_count,
        mesh_reuse_ratio: if unique_mesh_count > 0 {
            meshes.len() as f32 / unique_mesh_count as f32
        } else {
            1.0
        },
        has_normals: include_normals,
    };

    Ok((data, stats))
}

#[cfg(test)]
#[path = "parquet_optimized_tests.rs"]
mod optimized_tests;
