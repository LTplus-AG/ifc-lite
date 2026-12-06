// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pure-Rust WebAssembly fuel-metering and linear-memory-cap post-processor.

mod parse;

use parse::{parse_module, scan_bulk_ops, SectionEntry};
use std::collections::BTreeMap;
use std::env;
use std::fs;
use wasm_encoder::reencode::{Reencode, RoundtripReencoder};
use wasm_encoder::{
    BlockType, CodeSection, ConstExpr, ExportKind, ExportSection, Function, FunctionSection,
    GlobalSection, GlobalType, Instruction, MemorySection, MemoryType, Module, RawSection,
    TypeSection, ValType,
};
use wasmparser::{Operator, Validator, WasmFeatures};

const DEFAULT_MAX_MEMORY_PAGES: u64 = 512; // 32 MiB
const DEFAULT_FUEL: i64 = 1_000_000_000;
const FUEL_EXPORT_NAME: &str = "ifclite_semantic_fuel";

struct HelperFns {
    charge: u32,
    charge_bulk: u32,
    mem_copy: Option<u32>,
    mem_fill: Option<u32>,
    mem_grow: Option<u32>,
    table_grows: BTreeMap<u32, u32>,
}

fn build_charge_fn(fuel_global: u32) -> Function {
    let mut f = Function::new([]);
    f.instruction(&Instruction::GlobalGet(fuel_global));
    f.instruction(&Instruction::I64Eqz);
    f.instruction(&Instruction::If(BlockType::Empty));
    f.instruction(&Instruction::Unreachable);
    f.instruction(&Instruction::End);
    f.instruction(&Instruction::GlobalGet(fuel_global));
    f.instruction(&Instruction::I64Const(1));
    f.instruction(&Instruction::I64Sub);
    f.instruction(&Instruction::GlobalSet(fuel_global));
    f.instruction(&Instruction::End);
    f
}

fn build_charge_bulk_fn(fuel_global: u32) -> Function {
    let mut f = Function::new([]);
    f.instruction(&Instruction::GlobalGet(fuel_global));
    f.instruction(&Instruction::LocalGet(0));
    f.instruction(&Instruction::I64LtU);
    f.instruction(&Instruction::If(BlockType::Empty));
    f.instruction(&Instruction::I64Const(0));
    f.instruction(&Instruction::GlobalSet(fuel_global));
    f.instruction(&Instruction::Unreachable);
    f.instruction(&Instruction::End);
    f.instruction(&Instruction::GlobalGet(fuel_global));
    f.instruction(&Instruction::LocalGet(0));
    f.instruction(&Instruction::I64Sub);
    f.instruction(&Instruction::GlobalSet(fuel_global));
    f.instruction(&Instruction::End);
    f
}

fn append_helper_bodies(code: &mut CodeSection, helpers: &HelperFns, fuel_global: u32) {
    code.function(&build_charge_fn(fuel_global));
    code.function(&build_charge_bulk_fn(fuel_global));
    if helpers.mem_copy.is_some() {
        let mut f = Function::new([]);
        f.instruction(&Instruction::LocalGet(2));
        f.instruction(&Instruction::I64ExtendI32U);
        f.instruction(&Instruction::Call(helpers.charge_bulk));
        f.instruction(&Instruction::LocalGet(0));
        f.instruction(&Instruction::LocalGet(1));
        f.instruction(&Instruction::LocalGet(2));
        f.instruction(&Instruction::MemoryCopy { src_mem: 0, dst_mem: 0 });
        f.instruction(&Instruction::End);
        code.function(&f);
    }
    if helpers.mem_fill.is_some() {
        let mut f = Function::new([]);
        f.instruction(&Instruction::LocalGet(2));
        f.instruction(&Instruction::I64ExtendI32U);
        f.instruction(&Instruction::Call(helpers.charge_bulk));
        f.instruction(&Instruction::LocalGet(0));
        f.instruction(&Instruction::LocalGet(1));
        f.instruction(&Instruction::LocalGet(2));
        f.instruction(&Instruction::MemoryFill(0));
        f.instruction(&Instruction::End);
        code.function(&f);
    }
    if helpers.mem_grow.is_some() {
        let mut f = Function::new([]);
        f.instruction(&Instruction::LocalGet(0));
        f.instruction(&Instruction::I64ExtendI32U);
        f.instruction(&Instruction::I64Const(16));
        f.instruction(&Instruction::I64Shl);
        f.instruction(&Instruction::Call(helpers.charge_bulk));
        f.instruction(&Instruction::LocalGet(0));
        f.instruction(&Instruction::MemoryGrow(0));
        f.instruction(&Instruction::End);
        code.function(&f);
    }
    for &table_idx in helpers.table_grows.keys() {
        let mut f = Function::new([]);
        f.instruction(&Instruction::LocalGet(1));
        f.instruction(&Instruction::I64ExtendI32U);
        f.instruction(&Instruction::Call(helpers.charge_bulk));
        f.instruction(&Instruction::LocalGet(0));
        f.instruction(&Instruction::LocalGet(1));
        f.instruction(&Instruction::TableGrow(table_idx));
        f.instruction(&Instruction::End);
        code.function(&f);
    }
}

fn build_types_and_helpers(
    parsed: &parse::ParsedSections<'_>,
    bulk: &parse::BulkSummary,
    re: &mut RoundtripReencoder,
) -> Result<(TypeSection, FunctionSection, HelperFns), String> {
    let mut types = TypeSection::new();
    for group in &parsed.types {
        re.parse_recursive_type_group(types.ty(), group.clone())
            .map_err(|e| e.to_string())?;
    }
    let mut next_type = types.len();
    let mut push_ty = |params: &[ValType], results: &[ValType]| -> u32 {
        let idx = next_type;
        types.ty().function(params.iter().copied(), results.iter().copied());
        next_type += 1;
        idx
    };

    let charge_ty = push_ty(&[], &[]);
    let charge_bulk_ty = push_ty(&[ValType::I64], &[]);
    let mem_copy_ty = bulk.has_mem_copy.then(|| push_ty(&[ValType::I32, ValType::I32, ValType::I32], &[]));
    let mem_fill_ty = bulk.has_mem_fill.then(|| push_ty(&[ValType::I32, ValType::I32, ValType::I32], &[]));
    let mem_grow_ty = bulk.has_mem_grow.then(|| push_ty(&[ValType::I32], &[ValType::I32]));
    let mut table_grow_tys = BTreeMap::new();
    for (&table_idx, &elem_ty) in &bulk.table_grows {
        let enc_ref = re.ref_type(elem_ty).map_err(|e| e.to_string())?;
        table_grow_tys.insert(table_idx, push_ty(&[ValType::Ref(enc_ref), ValType::I32], &[ValType::I32]));
    }

    let mut next_func = parsed.imported_func_count + parsed.functions.len() as u32;
    let mut alloc_fn = || -> u32 {
        let idx = next_func;
        next_func += 1;
        idx
    };
    let helpers = HelperFns {
        charge: alloc_fn(),
        charge_bulk: alloc_fn(),
        mem_copy: mem_copy_ty.map(|_| alloc_fn()),
        mem_fill: mem_fill_ty.map(|_| alloc_fn()),
        mem_grow: mem_grow_ty.map(|_| alloc_fn()),
        table_grows: table_grow_tys.keys().map(|&idx| (idx, alloc_fn())).collect(),
    };

    let mut functions = FunctionSection::new();
    for &ty in &parsed.functions {
        functions.function(ty);
    }
    functions.function(charge_ty);
    functions.function(charge_bulk_ty);
    for ty in [mem_copy_ty, mem_fill_ty, mem_grow_ty].into_iter().flatten() {
        functions.function(ty);
    }
    for &ty in table_grow_tys.values() {
        functions.function(ty);
    }
    Ok((types, functions, helpers))
}

fn build_memories(parsed: &parse::ParsedSections<'_>, max_memory_pages: u64) -> Result<MemorySection, String> {
    let mut memories = MemorySection::new();
    for mem in &parsed.memories {
        if mem.initial > max_memory_pages {
            return Err(format!(
                "module initial memory {} pages exceeds cap {max_memory_pages}",
                mem.initial
            ));
        }
        let capped_max = Some(mem.maximum.map_or(max_memory_pages, |m| m.min(max_memory_pages)));
        memories.memory(MemoryType {
            minimum: mem.initial,
            maximum: capped_max,
            memory64: mem.memory64,
            shared: mem.shared,
            page_size_log2: mem.page_size_log2,
        });
    }
    Ok(memories)
}

fn rewrite_code_section(
    parsed: &parse::ParsedSections<'_>,
    helpers: &HelperFns,
    fuel_global: u32,
    re: &mut RoundtripReencoder,
) -> Result<(CodeSection, usize, usize), String> {
    let mut code = CodeSection::new();
    let (mut loop_count, mut bulk_rewrites) = (0usize, 0usize);
    for body in &parsed.bodies {
        let mut locals = Vec::new();
        for pair in body.get_locals_reader().map_err(|e| e.to_string())? {
            let (count, val_ty) = pair.map_err(|e| e.to_string())?;
            locals.push((count, re.val_type(val_ty).map_err(|e| e.to_string())?));
        }
        let mut f = Function::new(locals);
        f.instruction(&Instruction::Call(helpers.charge));
        for op in body.get_operators_reader().map_err(|e| e.to_string())? {
            match op.map_err(|e| e.to_string())? {
                Operator::Loop { blockty } => {
                    let enc = re.block_type(blockty).map_err(|e| e.to_string())?;
                    f.instruction(&Instruction::Loop(enc));
                    f.instruction(&Instruction::Call(helpers.charge));
                    loop_count += 1;
                }
                Operator::MemoryCopy { dst_mem: 0, src_mem: 0 } => {
                    f.instruction(&Instruction::Call(helpers.mem_copy.unwrap()));
                    bulk_rewrites += 1;
                }
                Operator::MemoryFill { mem: 0 } => {
                    f.instruction(&Instruction::Call(helpers.mem_fill.unwrap()));
                    bulk_rewrites += 1;
                }
                Operator::MemoryGrow { mem: 0 } => {
                    f.instruction(&Instruction::Call(helpers.mem_grow.unwrap()));
                    bulk_rewrites += 1;
                }
                Operator::TableGrow { table } => {
                    f.instruction(&Instruction::Call(helpers.table_grows[&table]));
                    bulk_rewrites += 1;
                }
                other => {
                    f.instruction(&re.instruction(other).map_err(|e| e.to_string())?);
                }
            }
        }
        code.function(&f);
    }
    append_helper_bodies(&mut code, helpers, fuel_global);
    Ok((code, loop_count, bulk_rewrites))
}

fn instrument_wasm(bytes: &[u8], max_memory_pages: u64, default_fuel: i64) -> Result<Vec<u8>, String> {
    let parsed = parse_module(bytes)?;
    let bulk = scan_bulk_ops(&parsed)?;
    let mut re = RoundtripReencoder;

    let (types, functions, helpers) = build_types_and_helpers(&parsed, &bulk, &mut re)?;
    let memories = build_memories(&parsed, max_memory_pages)?;
    let fuel_global = parsed.imported_global_count + parsed.globals.len() as u32;

    let mut globals = GlobalSection::new();
    for g in &parsed.globals {
        re.parse_global(&mut globals, g.clone()).map_err(|e| e.to_string())?;
    }
    globals.global(
        GlobalType { val_type: ValType::I64, mutable: true, shared: false },
        &ConstExpr::i64_const(default_fuel),
    );

    let mut exports = ExportSection::new();
    for exp in &parsed.exports {
        re.parse_export(&mut exports, *exp).map_err(|e| e.to_string())?;
    }
    exports.export(FUEL_EXPORT_NAME, ExportKind::Global, fuel_global);

    let (code, loop_count, bulk_rewrites) = rewrite_code_section(&parsed, &helpers, fuel_global, &mut re)?;

    let mut module = Module::new();
    let (mut emitted_globals, mut emitted_exports) = (false, false);
    for entry in parsed.order {
        match entry {
            SectionEntry::Types => { module.section(&types); }
            SectionEntry::Functions => { module.section(&functions); }
            SectionEntry::Memories => { module.section(&memories); }
            SectionEntry::Globals => { module.section(&globals); emitted_globals = true; }
            SectionEntry::Exports => {
                if !emitted_globals { module.section(&globals); emitted_globals = true; }
                module.section(&exports);
                emitted_exports = true;
            }
            SectionEntry::Code => {
                if !emitted_globals { module.section(&globals); emitted_globals = true; }
                if !emitted_exports { module.section(&exports); emitted_exports = true; }
                module.section(&code);
            }
            SectionEntry::Raw { id, data } => { module.section(&RawSection { id, data }); }
        }
    }

    let out = module.finish();
    Validator::new_with_features(WasmFeatures::all())
        .validate_all(&out)
        .map_err(|e| format!("metered wasm failed validation: {e}"))?;
    eprintln!(
        "metered {} functions, {} loops, {} bulk ops; memory cap {} pages ({} MiB)",
        parsed.bodies.len(),
        loop_count,
        bulk_rewrites,
        max_memory_pages,
        (max_memory_pages * 64) / 1024
    );
    Ok(out)
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.len() < 2 {
        eprintln!("Usage: meter-semantic-wasm <input.wasm> <output.wasm> [--max-memory-pages N] [--default-fuel N]");
        std::process::exit(2);
    }
    let (mut max_pages, mut default_fuel, mut i) = (DEFAULT_MAX_MEMORY_PAGES, DEFAULT_FUEL, 2);
    while i < args.len() {
        match args[i].as_str() {
            "--max-memory-pages" if i + 1 < args.len() => {
                max_pages = args[i + 1].parse().expect("valid --max-memory-pages");
                i += 2;
            }
            "--default-fuel" if i + 1 < args.len() => {
                default_fuel = args[i + 1].parse().expect("valid --default-fuel");
                i += 2;
            }
            other => {
                eprintln!("Unknown argument: {other}");
                std::process::exit(2);
            }
        }
    }
    let input = fs::read(&args[0]).unwrap_or_else(|e| {
        eprintln!("Failed to read {}: {e}", args[0]);
        std::process::exit(1);
    });
    let output = instrument_wasm(&input, max_pages, default_fuel).unwrap_or_else(|e| {
        eprintln!("Metering failed: {e}");
        std::process::exit(1);
    });
    fs::write(&args[1], output).unwrap_or_else(|e| {
        eprintln!("Failed to write {}: {e}", args[1]);
        std::process::exit(1);
    });
}
