// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::shrink;
use wasm_encoder::{
    CodeSection, ConstExpr, CustomSection, ElementSection, Elements, EntityType, ExportKind,
    ExportSection, Function, FunctionSection, GlobalSection, GlobalType, ImportSection,
    Instruction, Module, NameMap, NameSection, RefType, Section, StartSection, StorageType,
    TableSection, TableType, TypeSection, ValType,
};
use wasmparser::{ElementItems, Operator, Parser, Payload};

/// One import (function 0), then one `() -> ()` function per list of calls.
/// `extra` functions get one more local. All are in unexported table 0; only
/// `(name, func_index)` pairs in `exported` are exported.
fn module_with_exports(
    calls: &[&[u32]],
    extra: &[usize],
    exported: &[(&str, u32)],
) -> Vec<u8> {
    let (mut types, mut imports, mut functions) = (
        TypeSection::new(),
        ImportSection::new(),
        FunctionSection::new(),
    );
    types.ty().function([], []);
    imports.import("m", "f", EntityType::Function(0));
    let (mut code, mut exports, mut tables) = (
        CodeSection::new(),
        ExportSection::new(),
        TableSection::new(),
    );
    for (at, called) in calls.iter().enumerate() {
        functions.function(0);
        let locals = if extra.contains(&at) {
            vec![(1, wasm_encoder::ValType::I32)]
        } else {
            vec![]
        };
        let mut body = Function::new(locals);
        for &function in *called {
            body.instruction(&Instruction::Call(function));
        }
        body.instruction(&Instruction::End);
        code.function(&body);
    }
    for &(name, func_index) in exported {
        exports.export(name, ExportKind::Func, func_index);
    }
    let size = calls.len() as u64;
    tables.table(TableType {
        element_type: RefType::FUNCREF,
        minimum: size,
        maximum: Some(size),
        table64: false,
        shared: false,
    });
    let slots: Vec<u32> = (1..=calls.len() as u32).collect();
    let mut elements = ElementSection::new();
    elements.active(
        None,
        &wasm_encoder::ConstExpr::i32_const(0),
        Elements::Functions(slots.into()),
    );
    let mut module = Module::new();
    module
        .section(&types)
        .section(&imports)
        .section(&functions)
        .section(&tables);
    if !exported.is_empty() {
        module.section(&exports);
    }
    module.section(&elements).section(&code);
    module.finish()
}

/// One import (function 0), then internal-only `() -> ()` functions in
/// unexported table 0.
fn module(calls: &[&[u32]], extra: &[usize]) -> Vec<u8> {
    module_with_exports(calls, extra, &[])
}

/// The exported function numbers, the table slots and the calls of each body.
fn read(wasm: &[u8]) -> (Vec<u32>, Vec<u32>, Vec<Vec<u32>>) {
    let (mut exports, mut slots, mut calls) = (Vec::new(), Vec::new(), Vec::new());
    for payload in Parser::new(0).parse_all(wasm) {
        match payload.unwrap() {
            Payload::ExportSection(section) => {
                exports = section
                    .into_iter()
                    .map(|export| export.unwrap().index)
                    .collect();
            }
            Payload::ElementSection(section) => {
                for element in section {
                    let ElementItems::Functions(items) = element.unwrap().items else {
                        panic!()
                    };
                    slots.extend(items.into_iter().map(Result::unwrap));
                }
            }
            Payload::CodeSectionEntry(body) => {
                let operators = body.get_operators_reader().unwrap().into_iter();
                calls.push(
                    operators
                        .filter_map(|operator| match operator.unwrap() {
                            Operator::Call { function_index } => Some(function_index),
                            _ => None,
                        })
                        .collect(),
                );
            }
            _ => {}
        }
    }
    (exports, slots, calls)
}

#[test]
fn copies_go_and_every_use_points_at_the_one_that_stays() {
    // 1 and 2 are internal copies, so 3 and 4, which call them, are copies too.
    // Exported function 5 keeps its own index while its callee renumbers to 2.
    let merged = shrink(&module_with_exports(
        &[&[0], &[0], &[1, 0], &[2, 0], &[4]],
        &[],
        &[("entry", 5)],
    ))
    .unwrap();
    let (exports, slots, calls) = read(&merged);
    assert_eq!(calls, [vec![0], vec![1, 0], vec![2]]);
    assert_eq!(exports, [3]);
    assert_eq!(
        slots,
        [1, 1, 2, 2, 3],
        "a table slot may not move or disappear"
    );
}

#[test]
fn copies_that_only_call_themselves_or_each_other_are_found() {
    let merged = shrink(&module(&[&[1, 0], &[2, 0], &[4], &[3]], &[])).unwrap();
    assert_eq!(read(&merged).2, [vec![1, 0], vec![2]]);
}

#[test]
fn functions_that_differ_stay_apart() {
    // Same instructions but another callee in the end, another order, another local.
    let input = module(&[&[], &[0], &[1, 2], &[2, 1], &[0]], &[4]);
    assert_eq!(shrink(&input).unwrap(), input);
}

#[test]
fn a_broken_file_is_an_error() {
    let input = module(&[&[0], &[0]], &[]);
    assert!(shrink(&input[..input.len() - 2]).is_err());
    assert!(shrink(b"not wasm").is_err());
}

/// A function pointer is the number of a table slot. Code that compares two of
/// them must see different numbers as before, also when one body serves both.
#[test]
fn function_pointers_keep_their_values_and_their_slots() {
    let input = module(&[&[0], &[0]], &[]);
    let table = |wasm: &[u8]| {
        let (mut slots, mut tables) = (Vec::new(), Vec::new());
        for payload in Parser::new(0).parse_all(wasm) {
            match payload.unwrap() {
                Payload::TableSection(section) => {
                    tables = section.into_iter().map(|table| table.unwrap().ty).collect();
                }
                Payload::ElementSection(section) => {
                    for element in section {
                        let ElementItems::Functions(items) = element.unwrap().items else {
                            panic!()
                        };
                        slots.push(items.count());
                    }
                }
                _ => {}
            }
        }
        (slots, tables)
    };
    let merged = shrink(&input).unwrap();
    assert_eq!(table(&merged), table(&input), "table or slot count changed");
    assert_eq!(
        read(&merged).1,
        [1, 1],
        "both slots stay and share one body"
    );

    // Bodies that differ only in the pointer they hold are different functions.
    let mut holders = CodeSection::new();
    for slot in [0, 1, 1] {
        let mut body = Function::new([]);
        body.instruction(&Instruction::I32Const(slot));
        body.instruction(&Instruction::Drop);
        body.instruction(&Instruction::End);
        holders.function(&body);
    }
    let (mut types, mut functions) = (TypeSection::new(), FunctionSection::new());
    types.ty().function([], []);
    for _ in 0..3 {
        functions.function(0);
    }
    let mut holding = Module::new();
    holding
        .section(&types)
        .section(&functions)
        .section(&holders);
    let merged = shrink(&holding.finish()).unwrap();
    assert_eq!(
        read(&merged).2.len(),
        2,
        "slot 0 and slot 1 may not become one"
    );
}

/// Functions with the given type (0 and 1: `() -> ()`, 2: `(i32) -> ()`) and body,
/// without imports or exports. All are in table 0; table 1 is empty.
fn with_bodies(
    bodies: &[(u32, &[Instruction<'_>])],
    globals: &[u32],
    start: Option<u32>,
) -> Vec<u8> {
    let (mut types, mut functions, mut tables) = (
        TypeSection::new(),
        FunctionSection::new(),
        TableSection::new(),
    );
    types.ty().function([], []);
    types.ty().function([], []);
    types.ty().function([ValType::I32], []);
    let mut code = CodeSection::new();
    for (type_index, instructions) in bodies {
        functions.function(*type_index);
        let mut body = Function::new([]);
        for instruction in *instructions {
            body.instruction(instruction);
        }
        body.instruction(&Instruction::End);
        code.function(&body);
    }
    for minimum in [bodies.len() as u64, 1] {
        tables.table(TableType {
            element_type: RefType::FUNCREF,
            minimum,
            maximum: None,
            table64: false,
            shared: false,
        });
    }
    let mut held = GlobalSection::new();
    for &function in globals {
        let global_type = GlobalType {
            val_type: ValType::FUNCREF,
            mutable: false,
            shared: false,
        };
        held.global(global_type, &ConstExpr::ref_func(function));
    }
    let slots: Vec<u32> = (0..bodies.len() as u32).collect();
    let mut elements = ElementSection::new();
    elements.active(
        None,
        &ConstExpr::i32_const(0),
        Elements::Functions(slots.into()),
    );
    let mut module = Module::new();
    module.section(&types).section(&functions).section(&tables);
    module.section(&held);
    if let Some(function_index) = start {
        module.section(&StartSection { function_index });
    }
    module.section(&elements).section(&code);
    module.finish()
}

/// Nothing calls these directly, so the validator can't notice a wrong merge:
/// `call_indirect` would trap when the program runs.
#[test]
fn equal_bodies_with_different_types_stay_apart() {
    let input = with_bodies(&[(0, &[]), (2, &[]), (0, &[]), (2, &[])], &[], None);
    let merged = shrink(&input).unwrap();
    assert_eq!(read(&merged).1, [0, 1, 0, 1]);
    let types: Vec<u32> = Parser::new(0)
        .parse_all(&merged)
        .filter_map(|payload| match payload.unwrap() {
            Payload::FunctionSection(section) => Some(section),
            _ => None,
        })
        .flatten()
        .map(Result::unwrap)
        .collect();
    assert_eq!(types, [0, 2]);
}

/// The other places that name a function: start, globals and `ref.func`. An
/// indirect call names a type and a table instead, and both have to match.
#[test]
fn start_globals_references_and_indirect_calls_follow_the_merge() {
    use Instruction::{CallIndirect, Drop, I32Const, RefFunc};
    let indirect = |type_index, table_index| {
        [
            I32Const(0),
            CallIndirect {
                type_index,
                table_index,
            },
        ]
    };
    let input = with_bodies(
        &[
            (0, &[I32Const(7), Drop]),  // 0
            (0, &[I32Const(7), Drop]),  // 0 again (unreferenced duplicate)
            (0, &[I32Const(9), Drop]),  // 1, the start function (pinned via RefFunc)
            (0, &[RefFunc(2), Drop]),   // 2
            (0, &[RefFunc(2), Drop]),   // 2 again (same RefFunc target)
            (0, &[I32Const(11), Drop]), // 3 (pinned via RefFunc & global)
            (0, &[RefFunc(5), Drop]),   // 4 (pinned via global)
            (0, &indirect(0, 0)),       // 5
            (0, &indirect(0, 1)),       // 6, another table
            (0, &indirect(1, 0)),       // 7, another type
            (0, &indirect(0, 0)),       // 5 again
        ],
        &[5, 6],
        Some(2),
    );
    let merged = shrink(&input).unwrap();
    assert_eq!(read(&merged).1, [0, 0, 1, 2, 2, 3, 4, 5, 6, 7, 5]);

    let (mut start, mut globals) = (None, Vec::new());
    let (mut references, mut indirect_calls) = (Vec::new(), Vec::new());
    for payload in Parser::new(0).parse_all(&merged) {
        match payload.unwrap() {
            Payload::StartSection { func, .. } => start = Some(func),
            Payload::GlobalSection(section) => {
                for global in section {
                    for operator in global.unwrap().init_expr.get_operators_reader() {
                        if let Operator::RefFunc { function_index } = operator.unwrap() {
                            globals.push(function_index);
                        }
                    }
                }
            }
            Payload::CodeSectionEntry(body) => {
                for operator in body.get_operators_reader().unwrap() {
                    match operator.unwrap() {
                        Operator::RefFunc { function_index } => references.push(function_index),
                        Operator::CallIndirect {
                            type_index,
                            table_index,
                        } => indirect_calls.push((type_index, table_index)),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    assert_eq!(start, Some(1));
    assert_eq!(globals, [3, 4]);
    assert_eq!(references, [1, 3]);
    assert_eq!(indirect_calls, [(0, 0), (0, 1), (1, 0)]);
}

/// Every export stays under its own name, kind and place in the list, and
/// distinct exported functions keep distinct indices.
#[test]
fn every_export_keeps_its_name() {
    let names = |wasm: &[u8]| -> Vec<String> {
        Parser::new(0)
            .parse_all(wasm)
            .filter_map(|payload| match payload.unwrap() {
                Payload::ExportSection(section) => Some(section),
                _ => None,
            })
            .flatten()
            .map(|export| export.unwrap().name.to_string())
            .collect()
    };
    let input = module_with_exports(
        &[&[0], &[0], &[1, 0], &[2, 0]],
        &[],
        &[("e0", 3), ("e1", 4)],
    );
    let merged = shrink(&input).unwrap();
    assert!(merged.len() < input.len());
    assert_eq!(names(&merged), names(&input));
    assert_eq!(read(&merged).0, [2, 3]);
}

/// Distinct exported functions with identical bodies must keep distinct
/// function indices so JS `exports.a === exports.b` stays `false`, while
/// identical internal-only functions still merge.
#[test]
fn exported_functions_keep_distinct_identities_while_internal_copies_merge() {
    let input = module_with_exports(
        &[&[0], &[0], &[0], &[0]],
        &[],
        &[("a", 3), ("b", 4)],
    );
    let merged = shrink(&input).unwrap();
    let (exports, slots, calls) = read(&merged);
    assert_eq!(exports, [2, 3], "distinct exports must not collapse");
    assert_ne!(exports[0], exports[1]);
    assert_eq!(slots, [1, 1, 2, 3], "internal copies merge, exports stay distinct");
    assert_eq!(calls, [vec![0], vec![0], vec![0]]);
}

/// Two exports already aliasing the same original function stay aliased after
/// shrinking, even when earlier internal merges shift its function index.
#[test]
fn aliased_exports_keep_shared_identity() {
    let input = module_with_exports(&[&[0], &[0], &[0]], &[], &[("x", 3), ("y", 3)]);
    let merged = shrink(&input).unwrap();
    let (exports, slots, calls) = read(&merged);
    assert_eq!(exports, [2, 2], "aliased exports must remain aliased");
    assert_eq!(slots, [1, 1, 2]);
    assert_eq!(calls, [vec![0], vec![0]]);
}

/// Functions placed in an exported `funcref` table keep distinct indices so
/// `table.get(i) === table.get(j)` is preserved, while functions in an
/// unexported `funcref` table still merge even when a separate `externref`
/// table (like `__wbindgen_externrefs`) is exported.
#[test]
fn exported_funcref_table_preserves_identities_while_unexported_table_merges() {
    let build = |exported_table: Option<(&str, u32)>, export_globals: bool| -> Vec<u8> {
        let (mut types, mut functions, mut tables) = (
            TypeSection::new(),
            FunctionSection::new(),
            TableSection::new(),
        );
        types.ty().function([], []);
        let mut code = CodeSection::new();
        for _ in 0..2 {
            functions.function(0);
            let mut body = Function::new([]);
            body.instruction(&Instruction::End);
            code.function(&body);
        }
        tables.table(TableType {
            element_type: RefType::FUNCREF,
            minimum: 2,
            maximum: Some(2),
            table64: false,
            shared: false,
        });
        tables.table(TableType {
            element_type: RefType::EXTERNREF,
            minimum: 1,
            maximum: None,
            table64: false,
            shared: false,
        });
        let mut globals = GlobalSection::new();
        for func in [0u32, 1] {
            globals.global(
                GlobalType {
                    val_type: ValType::FUNCREF,
                    mutable: false,
                    shared: false,
                },
                &ConstExpr::ref_func(func),
            );
        }
        let mut exports = ExportSection::new();
        if let Some((name, table_index)) = exported_table {
            exports.export(name, ExportKind::Table, table_index);
        }
        if export_globals {
            exports.export("g0", ExportKind::Global, 0);
            exports.export("g1", ExportKind::Global, 1);
        }
        let mut elements = ElementSection::new();
        elements.active(
            None,
            &ConstExpr::i32_const(0),
            Elements::Functions(vec![0, 1].into()),
        );
        let mut module = Module::new();
        module
            .section(&types)
            .section(&functions)
            .section(&tables);
        if export_globals {
            module.section(&globals);
        }
        if exported_table.is_some() || export_globals {
            module.section(&exports);
        }
        module.section(&elements).section(&code);
        module.finish()
    };

    let exported_func_table = shrink(&build(Some(("tbl", 0)), false)).unwrap();
    let (_, slots, calls) = read(&exported_func_table);
    assert_eq!(slots, [0, 1], "exported funcref table slots must stay distinct");
    assert_eq!(calls.len(), 2);

    let exported_externref_only = shrink(&build(Some(("__wbindgen_externrefs", 1)), false)).unwrap();
    let (_, slots, calls) = read(&exported_externref_only);
    assert_eq!(slots, [0, 0], "unexported funcref table still merges");
    assert_eq!(calls.len(), 1);

    let exported_globals = shrink(&build(None, true)).unwrap();
    let (_, slots, calls) = read(&exported_globals);
    assert_eq!(slots, [0, 1], "exported funcref globals keep distinct targets");
    assert_eq!(calls.len(), 2);
}

/// Copying from a private `funcref` table into an exported `funcref` table
/// (directly or through intermediate private tables via `table.copy`) exposes
/// slot identities, so identical private functions in the source table must
/// keep distinct indices.
#[test]
fn table_copy_into_exported_table_preserves_identities() {
    let build = |hops: u32| -> Vec<u8> {
        let (mut types, mut functions, mut tables) = (
            TypeSection::new(),
            FunctionSection::new(),
            TableSection::new(),
        );
        types.ty().function([], []);
        let mut code = CodeSection::new();
        // Functions 0 and 1: identical private functions.
        for _ in 0..2 {
            functions.function(0);
            let mut body = Function::new([]);
            body.instruction(&Instruction::End);
            code.function(&body);
        }
        // Function 2: start function performing table.copy chain 0 -> 1 -> ... -> hops.
        functions.function(0);
        let mut start = Function::new([]);
        for src in 0..hops {
            start.instruction(&Instruction::I32Const(0));
            start.instruction(&Instruction::I32Const(0));
            start.instruction(&Instruction::I32Const(2));
            start.instruction(&Instruction::TableCopy {
                dst_table: src + 1,
                src_table: src,
            });
        }
        start.instruction(&Instruction::End);
        code.function(&start);

        for _ in 0..=hops {
            tables.table(TableType {
                element_type: RefType::FUNCREF,
                minimum: 2,
                maximum: Some(2),
                table64: false,
                shared: false,
            });
        }
        let mut exports = ExportSection::new();
        exports.export("tbl", ExportKind::Table, hops);
        let mut elements = ElementSection::new();
        elements.active(
            Some(0),
            &ConstExpr::i32_const(0),
            Elements::Functions(vec![0, 1].into()),
        );
        let mut module = Module::new();
        module
            .section(&types)
            .section(&functions)
            .section(&tables)
            .section(&exports)
            .section(&StartSection { function_index: 2 })
            .section(&elements)
            .section(&code);
        module.finish()
    };

    for hops in [1, 2] {
        let merged = shrink(&build(hops)).unwrap();
        let (_, slots, calls) = read(&merged);
        assert_eq!(
            slots,
            [0, 1],
            "{hops}-hop table.copy into exported table must preserve distinct indices"
        );
        assert_eq!(calls.len(), 3);
    }
}

/// Exported getters returning `ref.func` for two distinct declared identical
/// private functions must keep those targets distinct whether the module
/// exports only `__wbindgen_externrefs` or exports no tables at all.
#[test]
fn exported_getters_returning_ref_func_preserve_identities() {
    let build = |with_externrefs: bool| -> Vec<u8> {
        let (mut types, mut functions, mut code) = (
            TypeSection::new(),
            FunctionSection::new(),
            CodeSection::new(),
        );
        types.ty().function([], []); // type 0: private copies
        types.ty().function([], [ValType::FUNCREF]); // type 1: getters

        // Functions 0 and 1: identical private copies.
        for _ in 0..2 {
            functions.function(0);
            let mut body = Function::new([]);
            body.instruction(&Instruction::End);
            code.function(&body);
        }
        // Functions 2 and 3: exported getters returning ref.func 0 and ref.func 1.
        for target in [0u32, 1] {
            functions.function(1);
            let mut body = Function::new([]);
            body.instruction(&Instruction::RefFunc(target));
            body.instruction(&Instruction::End);
            code.function(&body);
        }

        let mut tables = TableSection::new();
        let mut exports = ExportSection::new();
        exports.export("get_a", ExportKind::Func, 2);
        exports.export("get_b", ExportKind::Func, 3);
        if with_externrefs {
            tables.table(TableType {
                element_type: RefType::EXTERNREF,
                minimum: 1,
                maximum: None,
                table64: false,
                shared: false,
            });
            exports.export("__wbindgen_externrefs", ExportKind::Table, 0);
        }
        let mut elements = ElementSection::new();
        elements.declared(Elements::Functions(vec![0, 1].into()));

        let mut module = Module::new();
        module.section(&types).section(&functions);
        if with_externrefs {
            module.section(&tables);
        }
        module
            .section(&exports)
            .section(&elements)
            .section(&code);
        module.finish()
    };

    for with_externrefs in [true, false] {
        let merged = shrink(&build(with_externrefs)).unwrap();
        let mut ref_funcs = Vec::new();
        let mut body_count = 0usize;
        for payload in Parser::new(0).parse_all(&merged) {
            if let Payload::CodeSectionEntry(body) = payload.unwrap() {
                body_count += 1;
                for op in body.get_operators_reader().unwrap() {
                    if let Operator::RefFunc { function_index } = op.unwrap() {
                        ref_funcs.push(function_index);
                    }
                }
            }
        }
        assert_eq!(body_count, 4, "with_externrefs={with_externrefs}");
        assert_eq!(ref_funcs, [0, 1], "with_externrefs={with_externrefs}");
    }
}

/// An exported getter reading an unexported `funcref` table via `table.get`
/// can expose slot identities to JavaScript, so identical private functions in
/// that table must keep distinct indices.
#[test]
fn table_get_from_private_table_preserves_identities() {
    let (mut types, mut functions, mut tables, mut code) = (
        TypeSection::new(),
        FunctionSection::new(),
        TableSection::new(),
        CodeSection::new(),
    );
    types.ty().function([], []); // type 0: private copies
    types.ty().function([ValType::I32], [ValType::FUNCREF]); // type 1: getter

    for _ in 0..2 {
        functions.function(0);
        let mut body = Function::new([]);
        body.instruction(&Instruction::End);
        code.function(&body);
    }
    functions.function(1);
    let mut getter = Function::new([]);
    getter.instruction(&Instruction::LocalGet(0));
    getter.instruction(&Instruction::TableGet(0));
    getter.instruction(&Instruction::End);
    code.function(&getter);

    tables.table(TableType {
        element_type: RefType::FUNCREF,
        minimum: 2,
        maximum: Some(2),
        table64: false,
        shared: false,
    });
    let mut exports = ExportSection::new();
    exports.export("get", ExportKind::Func, 2);
    let mut elements = ElementSection::new();
    elements.active(
        Some(0),
        &ConstExpr::i32_const(0),
        Elements::Functions(vec![0, 1].into()),
    );
    let mut module = Module::new();
    module
        .section(&types)
        .section(&functions)
        .section(&tables)
        .section(&exports)
        .section(&elements)
        .section(&code);

    let merged = shrink(&module.finish()).unwrap();
    let (_, slots, calls) = read(&merged);
    assert_eq!(slots, [0, 1], "table.get on private table must pin its slots");
    assert_eq!(calls.len(), 3);
}

/// Exported getters reading private `funcref` globals via `global.get` can
/// expose their initialized function references, so those targets must stay
/// distinct.
#[test]
fn private_funcref_globals_read_via_global_get_preserve_identities() {
    let (mut types, mut functions, mut globals, mut code) = (
        TypeSection::new(),
        FunctionSection::new(),
        GlobalSection::new(),
        CodeSection::new(),
    );
    types.ty().function([], []); // type 0: private copies
    types.ty().function([], [ValType::FUNCREF]); // type 1: getters

    for _ in 0..2 {
        functions.function(0);
        let mut body = Function::new([]);
        body.instruction(&Instruction::End);
        code.function(&body);
    }
    for global_idx in [0u32, 1] {
        globals.global(
            GlobalType {
                val_type: ValType::FUNCREF,
                mutable: false,
                shared: false,
            },
            &ConstExpr::ref_func(global_idx),
        );
        functions.function(1);
        let mut getter = Function::new([]);
        getter.instruction(&Instruction::GlobalGet(global_idx));
        getter.instruction(&Instruction::End);
        code.function(&getter);
    }
    let mut exports = ExportSection::new();
    exports.export("get_g0", ExportKind::Func, 2);
    exports.export("get_g1", ExportKind::Func, 3);
    let mut module = Module::new();
    module
        .section(&types)
        .section(&functions)
        .section(&globals)
        .section(&exports)
        .section(&code);

    let merged = shrink(&module.finish()).unwrap();
    let mut global_targets = Vec::new();
    let mut body_count = 0usize;
    for payload in Parser::new(0).parse_all(&merged) {
        match payload.unwrap() {
            Payload::GlobalSection(section) => {
                for global in section {
                    for op in global.unwrap().init_expr.get_operators_reader() {
                        if let Operator::RefFunc { function_index } = op.unwrap() {
                            global_targets.push(function_index);
                        }
                    }
                }
            }
            Payload::CodeSectionEntry(_) => body_count += 1,
            _ => {}
        }
    }
    assert_eq!(body_count, 4);
    assert_eq!(
        global_targets,
        [0, 1],
        "private funcref globals read via global.get must keep distinct targets"
    );
}

/// Passive element segments can escape without any tables via Wasm GC
/// `array.new_elem` / `array.init_elem` + `array.get`, so identical private
/// functions in passive segments must keep distinct indices.
#[test]
fn passive_elements_escaping_via_gc_array_without_tables_preserve_identities() {
    let build = |use_init_elem: bool| -> Vec<u8> {
        let (mut types, mut functions, mut code) = (
            TypeSection::new(),
            FunctionSection::new(),
            CodeSection::new(),
        );
        types.ty().function([], []); // type 0: private copies
        types.ty().array(&StorageType::Val(ValType::FUNCREF), true); // type 1: (array (mut funcref))
        types.ty().function([ValType::I32], [ValType::FUNCREF]); // type 2: getter(i) -> funcref

        // Functions 0 and 1: identical private copies.
        for _ in 0..2 {
            functions.function(0);
            let mut body = Function::new([]);
            body.instruction(&Instruction::End);
            code.function(&body);
        }

        // Function 2: exported getter creating a GC array from passive segment 0
        // (with NO tables in the module) and returning element `i`.
        functions.function(2);
        let mut getter = if use_init_elem {
            Function::new([(
                1,
                ValType::Ref(RefType {
                    nullable: true,
                    heap_type: wasm_encoder::HeapType::Concrete(1),
                }),
            )])
        } else {
            Function::new([])
        };
        if use_init_elem {
            getter.instruction(&Instruction::I32Const(2));
            getter.instruction(&Instruction::ArrayNewDefault(1));
            getter.instruction(&Instruction::LocalTee(1));
            getter.instruction(&Instruction::I32Const(0)); // array dst offset
            getter.instruction(&Instruction::I32Const(0)); // elem src offset
            getter.instruction(&Instruction::I32Const(2)); // length
            getter.instruction(&Instruction::ArrayInitElem {
                array_type_index: 1,
                array_elem_index: 0,
            });
            getter.instruction(&Instruction::LocalGet(1));
        } else {
            getter.instruction(&Instruction::I32Const(0)); // elem offset
            getter.instruction(&Instruction::I32Const(2)); // length
            getter.instruction(&Instruction::ArrayNewElem {
                array_type_index: 1,
                array_elem_index: 0,
            });
        }
        getter.instruction(&Instruction::LocalGet(0));
        getter.instruction(&Instruction::ArrayGet(1));
        getter.instruction(&Instruction::End);
        code.function(&getter);

        let mut exports = ExportSection::new();
        exports.export("get", ExportKind::Func, 2);
        let mut elements = ElementSection::new();
        elements.passive(Elements::Functions(vec![0, 1].into()));

        let mut module = Module::new();
        module
            .section(&types)
            .section(&functions)
            .section(&exports)
            .section(&elements)
            .section(&code);
        module.finish()
    };

    for use_init_elem in [false, true] {
        let merged = shrink(&build(use_init_elem)).unwrap();
        let (_, slots, calls) = read(&merged);
        assert_eq!(
            slots,
            [0, 1],
            "passive GC array escape (use_init_elem={use_init_elem}) must keep distinct indices"
        );
        assert_eq!(calls.len(), 3);
    }
}

/// Positive control: two identical private functions placed only in unexported
/// table 0 and invoked solely via `call_indirect` alongside an exported
/// `__wbindgen_externrefs` table (no `table.get`, no `table.copy` to an
/// observable table, no `ref.func`) must still fold into 1 function.
#[test]
fn unexported_table_call_indirect_only_with_exported_externrefs_still_folds() {
    let (mut types, mut functions, mut tables, mut code) = (
        TypeSection::new(),
        FunctionSection::new(),
        TableSection::new(),
        CodeSection::new(),
    );
    types.ty().function([], []); // type 0: private copies
    types.ty().function([ValType::I32], []); // type 1: indirect caller

    for _ in 0..2 {
        functions.function(0);
        let mut body = Function::new([]);
        body.instruction(&Instruction::End);
        code.function(&body);
    }
    functions.function(1);
    let mut caller = Function::new([]);
    caller.instruction(&Instruction::LocalGet(0));
    caller.instruction(&Instruction::CallIndirect {
        type_index: 0,
        table_index: 0,
    });
    caller.instruction(&Instruction::End);
    code.function(&caller);

    tables.table(TableType {
        element_type: RefType::FUNCREF,
        minimum: 2,
        maximum: Some(2),
        table64: false,
        shared: false,
    });
    tables.table(TableType {
        element_type: RefType::EXTERNREF,
        minimum: 1,
        maximum: None,
        table64: false,
        shared: false,
    });
    let mut exports = ExportSection::new();
    exports.export("call", ExportKind::Func, 2);
    exports.export("__wbindgen_externrefs", ExportKind::Table, 1);
    let mut elements = ElementSection::new();
    elements.active(
        Some(0),
        &ConstExpr::i32_const(0),
        Elements::Functions(vec![0, 1].into()),
    );
    let mut module = Module::new();
    module
        .section(&types)
        .section(&functions)
        .section(&tables)
        .section(&exports)
        .section(&elements)
        .section(&code);

    let merged = shrink(&module.finish()).unwrap();
    let (exports, slots, calls) = read(&merged);
    assert_eq!(slots, [0, 0], "unexported call_indirect-only duplicates must fold");
    assert_eq!(calls.len(), 2, "two private copies fold into one plus exported caller");
    assert_eq!(exports, [1, 1], "exported caller shifts to 1 alongside table 1");
}

/// The custom sections of a file, in order.
fn custom(wasm: &[u8]) -> Vec<(String, Vec<u8>)> {
    Parser::new(0)
        .parse_all(wasm)
        .filter_map(|payload| match payload.unwrap() {
            Payload::CustomSection(section) => {
                Some((section.name().to_string(), section.data().to_vec()))
            }
            _ => None,
        })
        .collect()
}

fn with_custom(mut wasm: Vec<u8>, name: &str) -> Vec<u8> {
    let data = name.as_bytes().into();
    let name = name.into();
    CustomSection { name, data }.append_to(&mut wasm);
    wasm
}

#[test]
fn debug_names_go_and_the_harmless_sections_stay() {
    let plain = with_custom(module(&[&[0], &[]], &[]), "producers");
    let (mut names, mut functions) = (NameSection::new(), NameMap::new());
    functions.append(1, "first");
    names.functions(&functions);
    let mut named = plain.clone();
    names.append_to(&mut named);
    assert_eq!(custom(&named).len(), 2);
    let (plain, named) = (
        with_custom(plain, "target_features"),
        with_custom(named, "target_features"),
    );
    // Nothing to merge here, so leaving out the names is the only change.
    assert_eq!(shrink(&named).unwrap(), plain);
    assert_eq!(
        custom(&plain),
        ["producers", "target_features"].map(|name| (name.to_string(), name.into()))
    );
}

/// These hold function numbers, which would point at other functions afterwards.
#[test]
fn any_other_custom_section_is_an_error() {
    for name in ["metadata.code.branch_hint", "linking", "reloc.CODE", "new"] {
        let error = shrink(&with_custom(module(&[&[0], &[0]], &[]), name)).unwrap_err();
        assert!(error.to_string().contains(name), "{error}");
    }
}
