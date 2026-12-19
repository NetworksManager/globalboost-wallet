# Releasing GlobalBoost Wallet

Two GitHub Actions workflows live in `.github/workflows/`.

> **Off by default on GitHub's servers.** Both workflows compile GlobalBoost Core's node and
> miner and run them (the miner's self-test, test-chain mining). They are skipped unless the
> repository variable `RUN_NODE_AND_MINER_ON_GITHUB_SERVERS` is set to `true` under
> *Settings > Secrets and variables > Actions > Variables*. With it unset, a version tag or
> a pull request only checks the version numbers here, and builds nothing. Build the node
> and miner on your own computer or runner (`src-tauri/binaries/README.md`).

| Workflow | Runs when | What it does |
|---|---|---|
| `ci.yml` | every pull request, every push to `main` | formatting, Clippy and tests on Linux, Windows and macOS; a build with the minimum Rust version; TypeScript typecheck, tests and build; the axe-core accessibility audit; the full wallet flow against GlobalBoost Core in regtest |
| `release.yml` | a pushed version tag, **Run workflow** by hand, or a pull request that changes the packaging setup | installers for Windows, macOS and Linux with the built-in node and miner, `SHA256SUMS.txt`, and (for tags only) a draft GitHub release |
| `sidecars.yml` | called by `release.yml`, by hand, or a pull request that changes it | `globalboostd` and `bsty-miner` for every platform, each checked on its own system |

## Cutting a release

1. Make sure CI is green on `main`.
2. Set the same version in all three places, for example `0.2.0`:
   * `package.json` (`"version"`), then run `npm install` so `package-lock.json` follows
   * `Cargo.toml` (`[workspace.package] version`), then run `cargo check` so `Cargo.lock` follows
   * `src-tauri/tauri.conf.json` (`"version"`)
3. Commit (through a pull request) and merge.
4. Tag the merge commit and push the tag:

   ```sh
   git checkout main && git pull
   git tag -a v0.2.0 -m "GlobalBoost Wallet 0.2.0"
   git push origin v0.2.0
   ```

   A tag with a hyphen, such as `v0.2.0-beta.1`, becomes a pre-release.
5. Wait for **Actions > Release** to finish. Windows and Linux take about 10 minutes and
   macOS about 16, plus any wait for a free GitHub runner. It refuses to build if the tag and
   the three version numbers disagree.
6. Open **Releases**. The new release is a **draft**, visible only to maintainers. Check the
   notes, download one installer per system and try it, then press **Publish release**.

To build installers without releasing anything, open **Actions > Release > Run workflow**.
The installers and checksums appear as a downloadable artifact on the run page.

## What gets built

| System | Files | Built on |
|---|---|---|
| Windows 10/11 x64 | NSIS `*-setup.exe`, `*.msi` | `windows-latest` |
| macOS, Apple silicon and Intel | universal `*.dmg` | `macos-latest` |
| Linux x64 | `*.deb`, `*.rpm`, `*.AppImage` (glibc 2.39+) | `ubuntu-24.04` |

Every release also carries `SHA256SUMS.txt`. File names use dashes instead of spaces so they
match the release assets exactly.

## Code signing (optional, recommended before a wide launch)

Without signing the installers work, but Windows SmartScreen and macOS Gatekeeper warn on
first launch. The release notes tell users how to get past the warning.

**macOS.** Add these repository secrets (**Settings > Secrets and variables > Actions**) and the
next release is signed with your Apple Developer ID and notarized:

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | the Developer ID Application certificate exported as `.p12`, base64 encoded |
| `APPLE_CERTIFICATE_PASSWORD` | the password of that `.p12` |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: GlobalBoost (TEAMID)` |
| `APPLE_ID` | Apple ID email used for notarization |
| `APPLE_PASSWORD` | an app-specific password for that Apple ID |
| `APPLE_TEAM_ID` | your 10-character team ID |

Without `APPLE_CERTIFICATE` the app is ad-hoc signed, which lets it run on Apple silicon after
the user approves it once.

**Windows.** Signing needs a code-signing certificate (an EV certificate or Azure Trusted
Signing). Once you have one, add a signing step before **Collect installers** in
`release.yml`, following Tauri's Windows signing guide.

## The built-in node and miner

Every installer includes `globalboostd` (the built-in node) and `bsty-miner` (pool mining).
The **Node and miner binaries** workflow (`.github/workflows/sidecars.yml`) builds the node from
GlobalBoost Core at the tag in `src-tauri/binaries/CORE_REF`, and the miner from
GlobalBoost/bsty-miner at the commit in `src-tauri/binaries/MINER_REF` (its own Makefile, every
SIMD code path compiled in; `make check` runs on native builds):

| Target | Built on | How |
|---|---|---|
| Linux x64 | `ubuntu-24.04` | Core's `depends`, libraries linked in statically |
| Windows x64 | `ubuntu-24.04` | MinGW-w64 cross build with `depends`, one static `.exe` each |
| macOS Apple silicon | `macos-15` | native, pinned Boost and static libevent, minimum macOS 11 |
| macOS Intel | `macos-15-intel` | same |

Each result is then checked on its own system: the node starts, `bsty-miner --selftest`
passes, the miner has the tuning options and a short `--bench-sweep` prints a recommendation, and
a regtest node's built-in miner finds blocks. The release build puts them in
`src-tauri/binaries/` (the Mac app gets universal copies made with `lipo`), builds with
`--config src-tauri/tauri.sidecars.conf.json`, and fails if an installer is missing either
program. The node is cached per Core tag and the miner per miner commit, so only the first release
after a change waits (about 15 minutes for the node, longer for Intel Macs; a minute or two
for the miner).

To ship a newer GlobalBoost Core, change `src-tauri/binaries/CORE_REF` in a pull request. To
ship a newer bsty-miner, put the full commit hash from github.com/GlobalBoost/bsty-miner into
`src-tauri/binaries/MINER_REF`. CI then tests the wallet against them and the next release
bundles them.

## When a job fails

* **"The job was not acquired by Runner"**: GitHub had no free macOS runner. Nothing is wrong
  with the code. Open the run and choose **Re-run failed jobs**.
* **"Found version mismatched Tauri packages"**: after updating Rust dependencies, move
  `@tauri-apps/api`, `@tauri-apps/cli` and `@tauri-apps/plugin-dialog` in `package.json` to the
  same major.minor versions as `tauri` and `tauri-plugin-dialog` in `Cargo.lock`.
* A Clippy failure after a Rust update usually means a new lint. Fix the code rather than
  turning the lint off, unless the lint is wrong for this code (then add an `#[allow]` with
  a comment saying why).

## Keeping CI current

* The regtest job builds GlobalBoost Core from the tag in `src-tauri/binaries/CORE_REF` (now
  `v25.1.0`) and caches it, so only the first run after a change pays the few minutes the build
  takes. It also runs the built-in node manager against that node, and builds bsty-miner at
  `MINER_REF` for its `make check` and the wallet's live miner tests.
* The minimum Rust version job reads `rust-version` from `Cargo.toml`. Raise it there when a
  dependency update needs a newer Rust.
