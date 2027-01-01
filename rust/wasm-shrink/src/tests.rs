// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::shrink;
use wasm_encoder::{
    CodeSection, ConstExpr, CustomSection, ElementSection, Elements, EntityType, ExportKind,
    ExportSection, Function, FunctionSection, GlobalSection, GlobalType, ImportSection,
    Instruction, Module, NameMap, NameSection, RefType, Section, StartSection, TableSection,
    TableType, TypeSection, ValType,
};
use wasmparser::{ElementItems, Operator, Parser, Payload};

/// One import (function 0), then one `() -> ()` function per list of calls.
/// `extra` functions get one more local. All of them are exported and in the table.
fn module(calls: &[&[u32]], extra: &[usize]) -> Vec<u8> {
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
        exports.export(&format!("f{at}"), ExportKind::Func, at as u32 + 1);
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
    module.section(&exports).section(&elements).section(&code);
    module.finish()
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
    // 1 and 2 are the same, so 3 and 4, which call them, are the same too.
    let merged = shrink(&module(&[&[0], &[0], &[1, 0], &[2, 0], &[4]], &[])).unwrap();
    let (exports, slots, calls) = read(&merged);
    assert_eq!(calls, [vec![0], vec![1, 0], vec![2]]);
    assert_eq!(exports, [1, 1, 2, 2, 3]);
    assert_eq!(slots, exports, "a table slot may not move or disappear");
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
            (0, &[I32Const(7), Drop]), // 0
            (0, &[I32Const(7), Drop]), // 0 again
            (0, &[I32Const(9), Drop]), // 1, the start function
            (0, &[RefFunc(0), Drop]),  // 2
            (0, &[RefFunc(1), Drop]),  // 2 again, since 0 and 1 are the same
            (0, &[RefFunc(2), Drop]),  // 3
            (0, &indirect(0, 0)),      // 4
            (0, &indirect(0, 1)),      // 5, another table
            (0, &indirect(1, 0)),      // 6, another type
            (0, &indirect(0, 0)),      // 4 again
        ],
        &[5, 9],
        Some(2),
    );
    let merged = shrink(&input).unwrap();
    assert_eq!(read(&merged).1, [0, 0, 1, 2, 2, 3, 4, 5, 6, 4]);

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
    assert_eq!(references, [0, 1]);
    assert_eq!(indirect_calls, [(0, 0), (0, 1), (1, 0)]);
}

/// Every export stays under its own name, kind and place in the list.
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
    let input = module(&[&[0], &[0], &[1, 0], &[2, 0]], &[]);
    let merged = shrink(&input).unwrap();
    assert!(merged.len() < input.len());
    assert_eq!(names(&merged), names(&input));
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
