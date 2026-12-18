#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")/.."
export PATH="$PWD/classifier/.venv/bin:$HOME/.foundry/bin:$PATH"
export PWTEST_PG="-h /tmp -p 45432 -U ashu -d paywave"
export PWTEST_FOUNDRY="$HOME/.foundry/bin"
export PWTEST_FPROJ="$HOME/.local/share/paywave-toolchain/fproj"
export PWTEST_SOLC="$HOME/.local/share/paywave-toolchain/solc"
exec npm test
