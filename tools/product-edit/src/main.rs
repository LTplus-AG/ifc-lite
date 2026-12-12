// SPDX-License-Identifier: MPL-2.0
use std::io::{self, Read};
fn main() -> io::Result<()> {
    let mut request = String::new();
    io::stdin().take(65537).read_to_string(&mut request)?;
    println!("{}", product_edit::evaluate(&request));
    Ok(())
}
