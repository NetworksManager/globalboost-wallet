# Bundled programs: the built-in node and miner

Every installer includes two programs next to the wallet:

| File | What it does |
|---|---|
| `globalboostd` | The built-in node. The wallet starts it with its own data folder and RPC port (mainnet 28225), outgoing connections only, pruned to about 2 GB by default, through Tor when Tor is on. Its built-in miner does solo mining with the optimized proof-of-work code. |
| `bsty-miner` | The stratum client for pool mining, with CPU tuning: `--bench-sweep` placement recommendations, thread pinning options and huge page diagnostics (`--setup-hugepages`). |

`globalboostd` comes from GlobalBoost Core (github.com/GlobalBoost/GlobalBoost-Y) at the tag in
`CORE_REF`. `bsty-miner` comes from its own repository (github.com/GlobalBoost/bsty-miner) at the
commit in `MINER_REF`. Both files in this folder say what is bundled and tested; change them in a
pull request to ship a newer version, then build and record the programs again.

## Release builds

GitHub Actions never compiles, tests or starts these programs. A maintainer builds and tests
them on their own computer (`tools/sidecars/package.sh`), uploads `sidecars-<target>.zip`, and
records its address and SHA-256 in `READY_MADE.json` in this folder
(`tools/sidecars/ready-made.sh record`). The release workflow downloads each zip, checks it
against that SHA-256, and copies the two programs into the installers. The steps are in
[docs/RELEASING.md](../../docs/RELEASING.md#the-built-in-node-and-miner).

## Local builds

To build an installer with the programs on your own machine:

1. Build them for your platform, the node from GlobalBoost-Y at the tag in `CORE_REF` and the
   miner from bsty-miner at the commit in `MINER_REF`:

   ```sh
   host=$(rustc -vV | sed -n 's/^host: //p')
   git clone --branch "$(cat src-tauri/binaries/CORE_REF)" --depth 1 https://github.com/GlobalBoost/GlobalBoost-Y core-src
   bash tools/sidecars/build-core.sh core-src "$host" src-tauri/binaries
   git clone https://github.com/GlobalBoost/bsty-miner miner-src
   git -C miner-src checkout "$(cat src-tauri/binaries/MINER_REF)"
   bash tools/sidecars/build-miner.sh miner-src "$host" src-tauri/binaries
   bash tools/sidecars/smoke-test.sh src-tauri/binaries "$host"
   ```

   The node needs the usual GlobalBoost Core build tools (see `tools/sidecars/build-core.sh` for
   the list per platform); the miner only needs a C compiler and make. For Windows, run both
   from Linux: they cross-compile static `.exe` files.

2. Build the wallet with them:

   ```sh
   npm run tauri build -- --config src-tauri/tauri.sidecars.conf.json
   ```

The files here are named `<program>-<target triple>[.exe]`, for example
`globalboostd-x86_64-pc-windows-msvc.exe`. Tauri installs them next to the wallet without the
suffix, which is where the wallet looks. For `tauri dev`, copy them next to
`target/debug/globalboost-wallet` as `globalboostd` and `bsty-miner`.

Without them the wallet still works with a GlobalBoost Core you run yourself; the Node screen
then says the built-in node is missing, and pool mining is unavailable. Binaries are never
committed to git.
