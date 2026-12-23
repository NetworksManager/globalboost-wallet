#!/usr/bin/env bash
# The pull-request checks from .github/workflows/ci.yml, for the Bitbucket and GitLab pipelines.
#
# usage: tools/pipelines/checks.sh <part>
#   frontend  TypeScript typecheck, unit and component tests, production build
#   a11y      accessibility audit (axe-core, WCAG 2.2 AA) of every screen, dark and light,
#             in the browser with the pretend backend
#   rust      formatting, Clippy (with and without the embedded Tor client), tests
#   msrv      builds with the minimum Rust version in Cargo.toml (rust-version)
#
# None of these compile GlobalBoost Core or start a node or a miner. The tests that need
# a regtest node skip themselves when GBW_REGTEST_DATADIR and GBW_GLOBALBOOSTD are unset.
# On Bitbucket's and GitLab's own runners the bsty-miner crate's tests are left out too,
# because one of them starts a pretend miner program; set MINER_TESTS=1 (self-hosted runners)
# to run them.
#
# Clippy and rustfmt run on a fixed Rust release (CHECKS_RUST, below) so that a new Rust
# release can't fail a pull request on its own. Raise it on purpose, in its own change.
set -euo pipefail
cd "$(dirname "$0")/../.."

CHECKS_RUST=${CHECKS_RUST:-1.97.0}
PLAYWRIGHT_VERSION=1.63.0

export CARGO_TERM_COLOR=always CARGO_INCREMENTAL=0
# No debug info: smaller and faster builds, and the tests don't need it.
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0

part=${1:?usage: tools/pipelines/checks.sh frontend|a11y|rust|msrv}

cargo_jobs() {
  CARGO_BUILD_JOBS=$(bash tools/pipelines/jobs.sh 2000)
  export CARGO_BUILD_JOBS
  echo "Compile jobs: $CARGO_BUILD_JOBS"
}

case "$part" in
  frontend)
    bash tools/pipelines/setup.sh node
    npm ci --no-audit --no-fund
    npm run typecheck
    npm test
    npm run build
    if grep -l "__MOCK__" dist/assets/*.js; then
      echo "__MOCK__ was not replaced at build time. Keep define.__MOCK__ in vite.config.ts." >&2
      exit 1
    fi
    ;;

  a11y)
    bash tools/pipelines/setup.sh node a11y
    npm ci --no-audit --no-fund
    npm run build:mock
    python3 -m pip install -q --break-system-packages --root-user-action=ignore "playwright==$PLAYWRIGHT_VERSION"
    python3 -m playwright install --with-deps chromium > /dev/null
    npx vite preview --host 127.0.0.1 --port 4173 --strictPort > preview.log 2>&1 &
    for _ in $(seq 1 30); do
      curl -fs http://127.0.0.1:4173/ > /dev/null && break
      sleep 1
    done
    python3 tools/e2e/a11y_audit.py
    ;;

  rust)
    RUST_TOOLCHAIN=$CHECKS_RUST RUST_COMPONENTS="clippy rustfmt" bash tools/pipelines/setup.sh rust linux
    # shellcheck disable=SC1091
    . "$HOME/.cargo/env"
    cargo_jobs
    cargo fmt --all -- --check
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo clippy --workspace --all-targets --locked --no-default-features -- -D warnings
    if [ "${MINER_TESTS:-0}" = 1 ]; then
      cargo test --workspace --locked
    else
      cargo test --workspace --locked --exclude bsty-miner
    fi
    ;;

  msrv)
    msrv=$(sed -n 's/^rust-version = "\([^"]*\)"/\1/p' Cargo.toml | head -1)
    [ -n "$msrv" ] || { echo "No rust-version in Cargo.toml" >&2; exit 1; }
    echo "Minimum Rust version: $msrv"
    RUST_TOOLCHAIN=$msrv bash tools/pipelines/setup.sh rust linux
    # shellcheck disable=SC1091
    . "$HOME/.cargo/env"
    cargo_jobs
    cargo check --workspace --all-targets --locked
    ;;

  *)
    echo "checks.sh: unknown part '$part'" >&2
    exit 1
    ;;
esac

