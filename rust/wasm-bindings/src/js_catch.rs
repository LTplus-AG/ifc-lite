// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Caught host calls that return a value. Under wasm-bindgen's externref ABI a
//! `catch` import that returns a `JsValue` and throws leaks the table slot of
//! its discarded return, so these shims return nothing and park their result
//! for `take` (wasm-bindgen/wasm-bindgen#5493). Use them instead of js_sys's `Reflect::get` and
//! `Function::call*`.
use wasm_bindgen::prelude::*;

#[wasm_bindgen(inline_js = r#"
let out;
export function hostTake() { const value = out; out = undefined; return value; }
export function hostReflectGet(target, key) { out = Reflect.get(target, key); }
export function hostCall0(callee, receiver) { out = callee.call(receiver); }
export function hostCall1(callee, receiver, arg) { out = callee.call(receiver, arg); }
"#)]
extern "C" {
    #[wasm_bindgen(js_name = hostTake)]
    fn take() -> JsValue;
    #[wasm_bindgen(catch, js_name = hostReflectGet)]
    fn reflect_get_into(target: &JsValue, key: &JsValue) -> Result<(), JsValue>;
    #[cfg(any(feature = "core", not(feature = "extras")))]
    #[wasm_bindgen(catch, js_name = hostCall0)]
    fn call0_into(callee: &JsValue, receiver: &JsValue) -> Result<(), JsValue>;
    #[cfg(any(feature = "core", not(feature = "extras")))]
    #[wasm_bindgen(catch, js_name = hostCall1)]
    fn call1_into(callee: &JsValue, receiver: &JsValue, arg: &JsValue) -> Result<(), JsValue>;
}

/// Reads back a shim's parked result; `take` belongs to the shim's own snippet.
pub(crate) fn taken<T: JsCast>(
    stored: Result<(), JsValue>,
    take: fn() -> JsValue,
) -> Result<T, JsValue> {
    stored.map(|()| take().unchecked_into())
}

/// `Reflect.get(target, key)`, as `js_sys::Reflect::get` calls it.
pub(crate) fn reflect_get(target: &JsValue, key: &JsValue) -> Result<JsValue, JsValue> {
    taken(reflect_get_into(target, key), take)
}

/// `callee.call(receiver)`, as `js_sys::Function::call0` calls it.
#[cfg(any(feature = "core", not(feature = "extras")))]
pub(crate) fn call0(callee: &JsValue, receiver: &JsValue) -> Result<JsValue, JsValue> {
    taken(call0_into(callee, receiver), take)
}

/// `callee.call(receiver, arg)`, as `js_sys::Function::call1` calls it.
#[cfg(any(feature = "core", not(feature = "extras")))]
pub(crate) fn call1(callee: &JsValue, receiver: &JsValue, arg: &JsValue) -> Result<JsValue, JsValue> {
    taken(call1_into(callee, receiver, arg), take)
}
