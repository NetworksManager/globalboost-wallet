#!/usr/bin/env bash
# Check bundled programs on the system they are built for:
#   * globalboostd starts and reports its version
#   * bsty-miner's self-test passes (every hash code path against the wallet's vectors),
#     it is the standalone build with CPU tuning, and a short --bench-sweep ends with a
#     recommendation (this runs the topology, pinning and huge page code on each system)
#   * a regtest node starts, answers RPC, and its built-in miner (the same optimized
#     proof-of-work code) finds blocks paying to a wallet address, then stops cleanly
#
# usage: tools/sidecars/smoke-test.sh <dir with the binaries> <rust target triple>
# With MINER_ONLY=1 only bsty-miner is checked (the node binary may be absent).
set -euo pipefail
dir=$1
target=$2
exe=""
[[ $target == *windows* ]] && exe=.exe
node="$dir/globalboostd-$target$exe"
miner="$dir/bsty-miner-$target$exe"
chmod +x "$node" "$miner" 2>/dev/null || true

[ "${MINER_ONLY:-0}" = 1 ] || "$node" -version | head -1
"$miner" --selftest
"$miner" --help | grep -q -- '--setup-hugepages' || { echo "bsty-miner lacks the tuning options"; exit 1; }
"$miner" --show-topology --no-color
sweep=$("$miner" --bench-sweep --bench-time 2 --no-color 2>&1)
echo "$sweep" | tail -n 25
echo "$sweep" | grep -q '^Recommended: ' || { echo "bench sweep printed no recommendation"; exit 1; }
echo "$sweep" | grep -q 'Launch command:' || { echo "bench sweep printed no launch command"; exit 1; }
if [ "${MINER_ONLY:-0}" = 1 ]; then echo "bsty-miner checks passed"; exit 0; fi

# Python 3 reads the RPC answers: python3, python or the Windows launcher, whichever runs.
py=
for c in python3 python "py -3"; do
  if $c -c 'import json' >/dev/null 2>&1; then py=$c; break; fi
done
[ -n "$py" ] || { echo "the smoke test needs Python 3"; exit 1; }

data=$(mktemp -d)
data_arg=$data
command -v cygpath >/dev/null && data_arg=$(cygpath -w "$data")
port=28443
"$node" -regtest -datadir="$data_arg" -rpcport=$port -listen=0 -fallbackfee=0.0001 -printtoconsole=0 &
pid=$!
cookie="$data/regtest/.cookie"

rpc() { # method [params-json] [wallet]
  curl -sf --user "$(cat "$cookie")" -H 'content-type: text/plain' \
    --data-binary "{\"jsonrpc\":\"1.0\",\"id\":\"smoke\",\"method\":\"$1\",\"params\":${2:-[]}}" \
    "http://127.0.0.1:$port/${3:+wallet/$3}"
}
result() { $py -c 'import json,sys; r=json.load(sys.stdin)["result"]; print(r if not isinstance(r,(dict,list)) else json.dumps(r))'; }

for _ in $(seq 1 90); do
  if [ -f "$cookie" ] && rpc getblockchaininfo >/dev/null 2>&1; then break; fi
  sleep 1
done
rpc getblockchaininfo | result

rpc createwallet '["smoke"]' >/dev/null
addr=$(rpc getnewaddress '["", "bech32"]' smoke | result)
echo "mining to $addr"
rpc setgenerate "[true, 1, \"$addr\"]" >/dev/null
height=0
for _ in $(seq 1 120); do
  height=$(rpc getblockcount | result)
  [ "$height" -ge 3 ] && break
  sleep 1
done
rpc getmininginfo | result
rpc setgenerate '[false]' >/dev/null
rpc stop >/dev/null
wait "$pid" || true
echo "blocks mined: $height"
test "$height" -ge 3
