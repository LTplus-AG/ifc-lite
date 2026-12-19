# Third-party notices for the reference math library

The files in this directory are a port of `sin`, `cos`, `tan` and `atan2` from the Rust
[`libm`](https://crates.io/crates/libm) crate, version 0.2.16. `libm` ports musl libc, whose
math code comes from FreeBSD msun and Sun's fdlibm. `ifcx-param` as a whole is MPL-2.0; the
notices below cover the code this port derives from and stay with it. The npm package `ifcx-param`
ships this file and `LICENSE-libm.txt` at its root; its wasm holds these files compiled, and they
are in `rust/param/src/math` of https://github.com/LTplus-AG/ifcx-param.

## Sun fdlibm

Each file derived from an fdlibm source keeps that source's notice in its header. All but
`k_tan.rs` carry the 1993 notice, with "SunPro" or "SunSoft" as in the original file:

```text
Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.

Developed at SunPro, a Sun Microsystems, Inc. business.
Permission to use, copy, modify, and distribute this
software is freely granted, provided that this notice
is preserved.
```

`k_tan.rs` carries the 2004 notice:

```text
Copyright 2004 Sun Microsystems, Inc.  All Rights Reserved.

Permission to use, copy, modify, and distribute this
software is freely granted, provided that this notice
is preserved.
```

## libm and musl

`libm` is available under the MIT licence; its licence file, which also carries the musl
libc copyright and the musl notice for the math code, is kept unchanged in
[LICENSE-libm.txt](LICENSE-libm.txt). `floor` and `scalbn` in `mod.rs` follow musl through
`libm`.
