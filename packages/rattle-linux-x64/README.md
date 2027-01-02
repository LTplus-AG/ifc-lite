# @ifc-lite/rattle-linux-x64

Optional Linux x64 platform package (not published yet) carrying the standalone [Rattle](https://github.com/LTplus-AG/ifc-rattle) IFC validation binaries, compiled rule bundles (`.wherebin`, `.where.json`, `.typebin`), and `SHA256SUMS` manifest. “Verified” below means that their checking libraries are proved against our own specifications, but the main programs around them are not.

## Not published

This package is not on npm (its `package.json` is marked `private`). To run the
programs today, download and unpack the
[v0.3.0 release](https://github.com/LTplus-AG/ifc-rattle/releases/tag/v0.3.0)
on Linux x86-64 with AVX2 and pass the folder:

```bash
ifc-lite validate model.ifc --verified --rattle-bin ./dist
ifc-lite validate model.ifc --verified --rattle-bin ./dist --rattle-verify-sums ./dist/SHA256SUMS
```

Discovery precedence in `locateRattleBinaries`:

1. Explicit `--rattle-bin <dir>` / `options.binDir`
2. `IFC_LITE_RATTLE_BIN`
3. `@ifc-lite/rattle-linux-x64` (`bin/`)
4. `~/.cache/ifc-lite/rattle-bin` (populated via `installRattleBinaries`)

## Other systems

The programs run on Linux x86-64 with AVX2 only. `--rattle-docker <image>` runs
them from an image that you built yourself with `docker/rattle/Dockerfile`.

## License

MPL-2.0
