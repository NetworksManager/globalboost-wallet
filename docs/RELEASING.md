# Releasing GlobalBoost Wallet

Two GitHub Actions workflows live in `.github/workflows/`.

> **GitHub Actions never compiles, tests or starts the node or the miner.** The installers
> carry them ready-made: built and tested on your own computer, recorded in
> `src-tauri/binaries/READY_MADE.json` by address and SHA-256, and on GitHub only
> downloaded, checked against that SHA-256 and copied into the installers (see
> [The built-in node and miner](#the-built-in-node-and-miner)). Installers are built for the
> systems whose node and miner are recorded. With nothing recorded, a pull request only
> checks the version numbers, and a version tag stops with a message that says so.
>
> The older way, compiling them on GitHub's servers and running them there (the miner's
> self-test, test-chain mining), stays switched off. Leave the repository variable
> `RUN_NODE_AND_MINER_ON_GITHUB_SERVERS` unset.

| Workflow | Runs when | What it does |
|---|---|---|
| `ci.yml` | every pull request, every push to `main` | formatting, Clippy and tests on Linux, Windows and macOS; a build with the minimum Rust version; TypeScript typecheck, tests and build; the axe-core accessibility audit; the video rooms tests. The wallet flow against GlobalBoost Core in regtest is skipped unless the variable above is set |
| `release.yml` | a pushed version tag, **Run workflow** by hand, or a pull request that changes the packaging setup | installers for Windows, macOS and Linux with the ready-made node and miner, `SHA256SUMS.txt`, and (for tags only) a draft GitHub release |
| `sidecars.yml` | only does anything when the variable above is set | compiles `globalboostd` and `bsty-miner` for every platform and runs them on each system |

## Cutting a release

An installer holds the code of the commit its tag names, and nothing merged later. Features
merged to `main` reach users only with a new version, a new tag and a new release, so give
every release its own version number: two installers with the same number cannot be told apart.

1. Make sure CI is green on `main`.
2. Make sure the node and miner for this release are recorded:
   `src-tauri/binaries/READY_MADE.json` must name the GlobalBoost Core tag in `CORE_REF` and
   the miner commit in `MINER_REF`, and list every system you want an installer for. If it
   does not, do [Ready-made: build, test, upload, record](#ready-made-build-test-upload-record)
   first.
3. Set the same version in all three places, for example `0.2.1`:
   * `package.json` (`"version"`), then run `npm install` so `package-lock.json` follows
   * `Cargo.toml` (`[workspace.package] version`), then run `cargo check` so `Cargo.lock` follows
   * `src-tauri/tauri.conf.json` (`"version"`)
   Keep the version to numbers. `0.2.0-beta.1` does not work: the Windows `.msi` installer
   only takes numbers in its version. Say "beta" in the release notes instead.
   Then rewrite **What is new** at the top of `.github/release-notes.md` for this version.
4. Commit (through a pull request) and merge.
5. Tag the merge commit and push the tag:

   ```sh
   git checkout main && git pull
   git tag -a v0.2.1 -m "GlobalBoost Wallet 0.2.1"
   git push origin v0.2.1
   ```

6. Wait for **Actions > Release** to finish. Its **Ready-made node and miner** job lists
   which installers will be built. Windows and Linux take about 10 minutes and macOS about
   16, plus any wait for a free GitHub runner. It refuses to build if the tag and the three
   version numbers disagree.
7. Open **Releases**. The new release is a **draft**, visible only to maintainers. Check the
   notes, download one installer per system and try it, then press **Publish release**.

To build installers without releasing anything, open **Actions > Release > Run workflow**.
The installers and checksums appear as a downloadable artifact on the run page. The pull
request that changes the version does the same by itself, so you can try the installers before
you merge it.

The tag is also copied to the GitLab and Bitbucket mirrors, and each builds its own Windows
and Linux installers from it with the same ready-made node and miner. On Bitbucket, press
**Run** on **Publish to Downloads** once you have checked them. See [MIRRORS.md](MIRRORS.md).

## What gets built

| System | Files | Built on |
|---|---|---|
| Windows 10/11 x64 | NSIS `*-setup.exe`, `*.msi` | `windows-latest` |
| macOS, Apple silicon and Intel | universal `*.dmg` | `macos-latest` |
| Linux x64 | `*.deb`, `*.rpm`, `*.AppImage` (glibc 2.39+) | `ubuntu-24.04` |

Every release also carries `SHA256SUMS.txt`. File names use dashes instead of spaces so they
match the release assets exactly.

A system is built only when its node and miner are recorded in `READY_MADE.json`. The Mac app
needs both Mac programs (Apple silicon and Intel).

Each build stops unless the wallet program carries the UI built in the same run
(`tools/release/check-frontend.sh`), so no installer with older screens is collected.

The mirrors build on Linux only: the Windows `*-setup.exe` (cross-built, no `.msi`) and the
Linux packages. They use the same record, and refuse to build a system that is not in it.

The draft's notes come from `.github/release-notes.md` and cover only what was built:
`tools/release/notes.py` takes out the lines for systems with no installer, says which
systems are missing, and fills in the real file names. The top of that script explains the
`<!-- if: ... -->` markers. Every run that builds installers shows the notes on its summary
page, a pull request's run included.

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

Every installer includes `globalboostd` (the built-in node, from GlobalBoost Core at the tag
in `src-tauri/binaries/CORE_REF`) and `bsty-miner` (pool mining, from bsty-miner at the commit
in `src-tauri/binaries/MINER_REF`). GitHub Actions never compiles, tests or starts either. You
build and test them on your own computer, and GitHub only packs them.

### Ready-made: build, test, upload, record

Do this once for each GlobalBoost Core tag and miner commit, on a Linux computer of your own
(not on GitHub Actions: `package.sh` refuses to run there).

1. **Tools** (Ubuntu or Debian; the same ones the workflows used to install):

   ```sh
   sudo apt-get install -y build-essential libtool autotools-dev automake pkg-config \
     bsdmainutils python3 curl git zip jq \
     g++-mingw-w64-x86-64-posix gcc-mingw-w64-x86-64-posix
   sudo update-alternatives --set x86_64-w64-mingw32-gcc /usr/bin/x86_64-w64-mingw32-gcc-posix
   sudo update-alternatives --set x86_64-w64-mingw32-g++ /usr/bin/x86_64-w64-mingw32-g++-posix
   ```

2. **Sources**, at the versions this repository names. Core is built inside its source
   folder, so use one copy for each target:

   ```sh
   core=$(cat src-tauri/binaries/CORE_REF)
   miner=$(cat src-tauri/binaries/MINER_REF)
   bash tools/ci/fetch-repo.sh GlobalBoost-Y "$core" ../core-linux <address of GlobalBoost-Y>
   bash tools/ci/fetch-repo.sh GlobalBoost-Y "$core" ../core-windows <address of GlobalBoost-Y>
   bash tools/ci/fetch-repo.sh bsty-miner "$miner" ../miner-src <address of bsty-miner>
   ```

3. **Build, test and pack.** The first build of the node takes a while (it builds its
   libraries too):

   ```sh
   bash tools/sidecars/package.sh x86_64-unknown-linux-gnu ../core-linux ../miner-src
   bash tools/sidecars/package.sh x86_64-pc-windows-msvc ../core-windows ../miner-src
   ```

   Each makes `sidecars-out/sidecars-<target>.zip` and prints its SHA-256. The Linux programs
   are tested as part of this: the node starts, the miner's self-test and a short bench sweep
   pass, and a node on a private test chain mines a few blocks. The Windows programs cannot
   run on Linux. Test them on a Windows computer before you record them: unpack the zip and,
   in Git Bash, run `bash tools/sidecars/smoke-test.sh <folder> x86_64-pc-windows-msvc`.

   The Mac app needs `aarch64-apple-darwin` built on an Apple silicon Mac and
   `x86_64-apple-darwin` built on an Intel Mac, with the same command. Without both there is
   no Mac installer; Windows and Linux are not held up.

4. **Upload** each zip, unchanged, somewhere with a lasting `https` address. Two places that
   work: a release in this repository made only to hold them (**Releases > Draft a new
   release**, a tag such as `node-and-miner-25.1.0`, attach the zips, **Publish**: a draft
   cannot be downloaded), or the Bitbucket Downloads page.

5. **Record** each one, then commit `src-tauri/binaries/READY_MADE.json` in a pull request:

   ```sh
   bash tools/sidecars/ready-made.sh record x86_64-unknown-linux-gnu \
     <address of the zip> sidecars-out/sidecars-x86_64-unknown-linux-gnu.zip
   ```

   That pull request runs the Release workflow and builds the installers as artifacts, so
   you can try them before any tag.

### What GitHub does with them

For each system, the release build downloads the zip, and stops unless:

* its SHA-256 is the one recorded;
* it holds exactly the two programs for that system, as ordinary files;
* each begins the way a program for that system does.

Then it copies them to `src-tauri/binaries/` (the Mac app gets universal copies made with
`lipo`), builds with `--config src-tauri/tauri.sidecars.conf.json`, and fails if an installer
is missing either program. No step starts the node or the miner.
`tools/sidecars/test/ready-made.sh` tests these refusals with pretend programs, and the
workflow runs it every time.

### A newer node or miner

Change `src-tauri/binaries/CORE_REF` (a GlobalBoost Core tag) or
`src-tauri/binaries/MINER_REF` (a full bsty-miner commit hash) in a pull request. What was
recorded for the old versions is then no longer used, so no installer is built until you
build, test, upload and record the new ones.

### The switched-off way

`.github/workflows/sidecars.yml` can compile the node and miner on GitHub's servers for
Linux x64, Windows x64 (MinGW-w64 cross build), macOS Apple silicon and macOS Intel, and run
them on each system: the node starts, `bsty-miner --selftest` passes, a short `--bench-sweep`
prints a recommendation, and a regtest node's built-in miner finds blocks. It does nothing
unless the repository variable `RUN_NODE_AND_MINER_ON_GITHUB_SERVERS` is `true`. Leave it
unset.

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
