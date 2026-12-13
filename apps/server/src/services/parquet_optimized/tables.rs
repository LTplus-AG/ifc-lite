// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Phase 2 geometry buffer packing and Phase 3 Arrow `RecordBatch` builders for optimized Parquet.

use super::dedup::{DeduplicatedScene, InstanceColumns, MaterialKey};
use super::ParquetError;
use crate::services::axis::normals_parallel;
use crate::services::parquet_schema::instance_schema;
use crate::types::MeshData;
use arrow::array::{Array, Float32Array, Float64Array, Int32Array, StringArray, UInt32Array, UInt8Array};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::record_batch::RecordBatch;
use ifc_lite_geometry::math::frame::zup_to_yup;
use std::sync::Arc;

/// Quantize a float position to integer (0.1mm precision).
#[inline]
pub(super) fn quantize_position(value: f32) -> i32 {
    (value * super::VERTEX_MULTIPLIER).round() as i32
}

/// Flattened vertex, optional normal, index, and mesh-range buffers built from unique meshes.
struct GeometryBuffers {
    vertex_x: Vec<i32>,
    vertex_y: Vec<i32>,
    vertex_z: Vec<i32>,
    normal_x: Vec<f32>,
    normal_y: Vec<f32>,
    normal_z: Vec<f32>,
    indices: Vec<u32>,
    mesh_vertex_offsets: Vec<u32>,
    mesh_vertex_counts: Vec<u32>,
    mesh_index_offsets: Vec<u32>,
    mesh_index_counts: Vec<u32>,
}

/// Build quantized vertex, optional normal, index, and offset buffers from unique meshes.
fn build_geometry_buffers(unique_meshes: &[&MeshData], include_normals: bool) -> GeometryBuffers {
    let total_vertices: usize = unique_meshes.iter().map(|m| m.positions.len() / 3).sum();
    let total_indices: usize = unique_meshes.iter().map(|m| m.indices.len()).sum();

    let mut vertex_x: Vec<i32> = Vec::with_capacity(total_vertices);
    let mut vertex_y: Vec<i32> = Vec::with_capacity(total_vertices);
    let mut vertex_z: Vec<i32> = Vec::with_capacity(total_vertices);

    // Optional normals (as floats, since normals don't benefit from quantization)
    let normals_capacity = if include_normals { total_vertices } else { 0 };
    let mut normal_x: Vec<f32> = Vec::with_capacity(normals_capacity);
    let mut normal_y: Vec<f32> = Vec::with_capacity(normals_capacity);
    let mut normal_z: Vec<f32> = Vec::with_capacity(normals_capacity);

    let mut indices: Vec<u32> = Vec::with_capacity(total_indices);

    let mut mesh_vertex_offsets: Vec<u32> = Vec::with_capacity(unique_meshes.len());
    let mut mesh_vertex_counts: Vec<u32> = Vec::with_capacity(unique_meshes.len());
    let mut mesh_index_offsets: Vec<u32> = Vec::with_capacity(unique_meshes.len());
    let mut mesh_index_counts: Vec<u32> = Vec::with_capacity(unique_meshes.len());

    let mut vertex_offset: u32 = 0;
    let mut index_offset: u32 = 0;

    for mesh in unique_meshes {
        let vert_count = mesh.positions.len() / 3;

        mesh_vertex_offsets.push(vertex_offset);
        mesh_vertex_counts.push(vert_count as u32);
        mesh_index_offsets.push(index_offset);
        mesh_index_counts.push(mesh.indices.len() as u32);

        // Some IFC pipelines (e.g. advanced_brep) yield meshes with positions
        // but no normals; pad with zeros so the schema's non-null columns stay valid.
        let mesh_has_normals = normals_parallel(
            mesh,
            include_normals.then_some("emitting zero normals"),
        );

        // Quantize and store vertices in the Y-up wire frame (services::axis),
        // server-side so the client needs no per-vertex loop.
        for i in 0..vert_count {
            let [x, y, z] = zup_to_yup([
                mesh.positions[i * 3],
                mesh.positions[i * 3 + 1],
                mesh.positions[i * 3 + 2],
            ]);
            vertex_x.push(quantize_position(x));
            vertex_y.push(quantize_position(y));
            vertex_z.push(quantize_position(z));

            if include_normals {
                if mesh_has_normals {
                    let [x, y, z] = zup_to_yup([
                        mesh.normals[i * 3],
                        mesh.normals[i * 3 + 1],
                        mesh.normals[i * 3 + 2],
                    ]);
                    normal_x.push(x);
                    normal_y.push(y);
                    normal_z.push(z);
                } else {
                    normal_x.push(0.0);
                    normal_y.push(0.0);
                    normal_z.push(0.0);
                }
            }
        }

        indices.extend_from_slice(&mesh.indices);

        vertex_offset += vert_count as u32;
        index_offset += mesh.indices.len() as u32;
    }

    GeometryBuffers {
        vertex_x,
        vertex_y,
        vertex_z,
        normal_x,
        normal_y,
        normal_z,
        indices,
        mesh_vertex_offsets,
        mesh_vertex_counts,
        mesh_index_offsets,
        mesh_index_counts,
    }
}

/// The five Arrow `RecordBatch` tables produced for optimized Parquet serialization.
pub(super) struct OptimizedBatches {
    pub(super) instance: RecordBatch,
    pub(super) mesh: RecordBatch,
    pub(super) material: RecordBatch,
    pub(super) vertex: RecordBatch,
    pub(super) index: RecordBatch,
}

/// Construct all five Arrow `RecordBatch` tables from a deduplicated scene.
pub(super) fn build_optimized_batches(
    scene: DeduplicatedScene<'_>,
    include_normals: bool,
) -> Result<OptimizedBatches, ParquetError> {
    let buffers = build_geometry_buffers(&scene.unique_meshes, include_normals);
    let instance = build_instance_batch(scene.instances)?;
    let mesh = build_mesh_batch(
        buffers.mesh_vertex_offsets,
        buffers.mesh_vertex_counts,
        buffers.mesh_index_offsets,
        buffers.mesh_index_counts,
    )?;
    let material = build_material_batch(&scene.unique_materials)?;
    let vertex = build_vertex_batch(
        buffers.vertex_x,
        buffers.vertex_y,
        buffers.vertex_z,
        buffers.normal_x,
        buffers.normal_y,
        buffers.normal_z,
        include_normals,
    )?;
    let index = build_index_batch(buffers.indices)?;

    Ok(OptimizedBatches {
        instance,
        mesh,
        material,
        vertex,
        index,
    })
}

fn build_instance_batch(instances: InstanceColumns<'_>) -> Result<RecordBatch, ParquetError> {
    // A v2-shaped payload carries no rotation columns (`optimized_wire_version`).
    let rotation_column_count = if instances.emitted_non_identity_rotation {
        9
    } else {
        0
    };
    let schema = instance_schema(instances.emitted_non_identity_rotation);

    let columns: Vec<Arc<dyn Array>> = vec![
        Arc::new(UInt32Array::from(instances.entity_ids)) as Arc<dyn Array>,
        Arc::new(StringArray::from(instances.ifc_types)),
        Arc::new(UInt32Array::from(instances.mesh_indices)),
        Arc::new(UInt32Array::from(instances.material_indices)),
        Arc::new(Float64Array::from(instances.origin_x)),
        Arc::new(Float64Array::from(instances.origin_y)),
        Arc::new(Float64Array::from(instances.origin_z)),
        Arc::new(UInt8Array::from(instances.geometry_class)),
        Arc::new(UInt32Array::from(instances.geometry_item_ids)),
        Arc::new(UInt32Array::from(instances.material_ids)),
    ]
    .into_iter()
    .chain(
        instances
            .finishes
            .into_iter()
            .map(|col| Arc::new(Float32Array::from(col)) as Arc<dyn Array>),
    )
    .chain(
        instances
            .rotation
            .into_iter()
            .take(rotation_column_count)
            .map(|col| Arc::new(Float32Array::from(col)) as Arc<dyn Array>),
    )
    .collect();

    Ok(RecordBatch::try_new(schema, columns)?)
}

fn build_mesh_batch(
    vertex_offsets: Vec<u32>,
    vertex_counts: Vec<u32>,
    index_offsets: Vec<u32>,
    index_counts: Vec<u32>,
) -> Result<RecordBatch, ParquetError> {
    let schema = Arc::new(Schema::new(vec![
        Field::new("vertex_offset", DataType::UInt32, false),
        Field::new("vertex_count", DataType::UInt32, false),
        Field::new("index_offset", DataType::UInt32, false),
        Field::new("index_count", DataType::UInt32, false),
    ]));

    Ok(RecordBatch::try_new(
        schema,
        vec![
            Arc::new(UInt32Array::from(vertex_offsets)),
            Arc::new(UInt32Array::from(vertex_counts)),
            Arc::new(UInt32Array::from(index_offsets)),
            Arc::new(UInt32Array::from(index_counts)),
        ],
    )?)
}

fn build_material_batch(unique_materials: &[MaterialKey]) -> Result<RecordBatch, ParquetError> {
    let schema = Arc::new(Schema::new(vec![
        Field::new("r", DataType::UInt8, false),
        Field::new("g", DataType::UInt8, false),
        Field::new("b", DataType::UInt8, false),
        Field::new("a", DataType::UInt8, false),
    ]));

    Ok(RecordBatch::try_new(
        schema,
        vec![
            Arc::new(UInt8Array::from(
                unique_materials.iter().map(|m| m.r).collect::<Vec<_>>(),
            )),
            Arc::new(UInt8Array::from(
                unique_materials.iter().map(|m| m.g).collect::<Vec<_>>(),
            )),
            Arc::new(UInt8Array::from(
                unique_materials.iter().map(|m| m.b).collect::<Vec<_>>(),
            )),
            Arc::new(UInt8Array::from(
                unique_materials.iter().map(|m| m.a).collect::<Vec<_>>(),
            )),
        ],
    )?)
}

fn build_vertex_batch(
    vertex_x: Vec<i32>,
    vertex_y: Vec<i32>,
    vertex_z: Vec<i32>,
    normal_x: Vec<f32>,
    normal_y: Vec<f32>,
    normal_z: Vec<f32>,
    include_normals: bool,
) -> Result<RecordBatch, ParquetError> {
    let mut fields = vec![
        Field::new("x", DataType::Int32, false),
        Field::new("y", DataType::Int32, false),
        Field::new("z", DataType::Int32, false),
    ];
    let mut columns: Vec<Arc<dyn Array>> = vec![
        Arc::new(Int32Array::from(vertex_x)),
        Arc::new(Int32Array::from(vertex_y)),
        Arc::new(Int32Array::from(vertex_z)),
    ];
    if include_normals {
        fields.extend([
            Field::new("nx", DataType::Float32, false),
            Field::new("ny", DataType::Float32, false),
            Field::new("nz", DataType::Float32, false),
        ]);
        columns.extend([
            Arc::new(Float32Array::from(normal_x)) as Arc<dyn Array>,
            Arc::new(Float32Array::from(normal_y)) as Arc<dyn Array>,
            Arc::new(Float32Array::from(normal_z)) as Arc<dyn Array>,
        ]);
    }
    Ok(RecordBatch::try_new(Arc::new(Schema::new(fields)), columns)?)
}

fn build_index_batch(indices: Vec<u32>) -> Result<RecordBatch, ParquetError> {
    let schema = Arc::new(Schema::new(vec![Field::new("i", DataType::UInt32, false)]));
    Ok(RecordBatch::try_new(
        schema,
        vec![Arc::new(UInt32Array::from(indices))],
    )?)
}
