# @ifc-lite/rattle-linux-x64

Optional Linux x64 platform package carrying the standalone, formally verified [Rattle](https://github.com/anthropics/rattle) IFC validation binaries, compiled rule bundles (`.wherebin`, `.where.json`, `.typebin`), and `SHA256SUMS` manifest.

## Install

This package is not published to npm yet (its `package.json` is marked
`private`), so the command below does not work today. Until it is published,
pass a directory of the programs with `--rattle-bin <dir>` or
`IFC_LITE_RATTLE_BIN`, or use the container transport described below.

```bash
npm install @ifc-lite/rattle-linux-x64
```

Once installed on Linux x64, `@ifc-lite/validate/rattle` and `ifc-lite validate --verified` discover it automatically:

```bash
ifc-lite validate model.ifc --verified
ifc-lite validate model.ifc --verified --rattle-verify-sums /path/to/SHA256SUMS
```

Discovery precedence in `locateRattleBinaries`:

1. Explicit `--rattle-bin <dir>` / `options.binDir`
2. `IFC_LITE_RATTLE_BIN`
3. `@ifc-lite/rattle-linux-x64` (`bin/`)
4. `~/.cache/ifc-lite/rattle-bin` (populated via `installRattleBinaries`)

## macOS and Windows

The verified Rattle binaries target `x86_64-linux` natively. On macOS (Intel or Apple Silicon via Docker Desktop / Rosetta) and Windows (Docker Desktop / WSL2), run the exact same verified Linux x64 binaries inside an isolated container with no network and a read-only root filesystem:

```bash
ifc-lite validate model.ifc --verified --rattle-docker ghcr.io/ltplus-ag/ifc-lite-rattle:latest
```

## License

MPL-2.0
