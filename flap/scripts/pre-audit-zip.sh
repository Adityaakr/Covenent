#!/usr/bin/env bash
# Build the pre-audit ZIP Flap asked for: the production contracts, their tests (unit, invariant, regression and the
# BNB Chain / BNB testnet fork suites), the build config, the pinned dependency sources and the review docs, then prove
# it by unzipping into a clean directory and running `forge build` and the full test suite from there.
#
#   flap/scripts/pre-audit-zip.sh [--skip-verify] [--results-dir DIR]
#
#   BSC_RPC_URL           BNB Chain RPC for the fork suites (default https://bsc-rpc.publicnode.com)
#   BSC_TESTNET_RPC_URL   BNB testnet RPC (default https://bsc-testnet-rpc.publicnode.com)
#
# Output: flap/packages/covenant-pre-audit-<commit>.zip and its .sha256. The bundle is cut from the committed tree
# (git archive of HEAD, not the working copy), so the commit it names is exactly what it contains; the script refuses
# to run while contracts/, docs/ or SECURITY.md have uncommitted changes. Dependencies are taken from each submodule at
# the commit HEAD pins. File times are set to the commit time and entries are sorted, so the source part of the
# bundle is byte-for-byte reproducible; TEST-RESULTS.md records one run and differs between runs.
#
# Left out, with everything only they need: the Four.meme path (src/openfour/CovenantLiteVault.sol,
# src/vendor/openfour/, src/mocks/FourLiteLauncher.sol and their tests), the testnet Demo USDC, and the deploy and
# demo scripts (Deploy.s.sol also deploys the Lite template and the demo factory pair). The demo factory is not a
# separate contract: it is CovenantLauncherFactory deployed with CovenantProfiles.demo(), so those sources stay.
# --skip-verify packages without the build and test run (for a quick look; the bundle then says it is unverified).
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
results_dir=""
verify=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-verify) verify=0; shift ;;
    --results-dir) results_dir="${2:?--results-dir needs a directory}"; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done
export PATH="$HOME/.foundry/bin:$PATH"
bsc_rpc="${BSC_RPC_URL:-https://bsc-rpc.publicnode.com}"
bsc_testnet_rpc="${BSC_TESTNET_RPC_URL:-https://bsc-testnet-rpc.publicnode.com}"

git() { command git -C "$root" "$@"; }

if [[ -n "$(git status --porcelain -- contracts docs SECURITY.md LICENSE NOTICE)" ]]; then
  echo "contracts/, docs/, SECURITY.md, LICENSE or NOTICE has uncommitted changes; commit them first" >&2
  exit 1
fi
commit="$(git rev-parse HEAD)"
short="$(git rev-parse --short=10 HEAD)"
contracts_tree="$(git rev-parse HEAD:contracts)"
commit_time="$(git log -1 --format=%ct HEAD)"
commit_date="$(git log -1 --format=%cI HEAD)"
name="covenant-pre-audit-$short"
out="$root/flap/packages"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
stage="$work/$name"
mkdir -p "$stage"

# --- 1. Covenant's own files, from the committed tree -----------------------------------------------------------------
git archive --format=tar HEAD \
  contracts/foundry.toml contracts/remappings.txt contracts/VENDORED.md \
  contracts/src contracts/test contracts/script/lib/StackBuilder.sol contracts/storage-layout \
  docs/DESIGN.md docs/KNOWN-ISSUES.md SECURITY.md LICENSE NOTICE | tar -x -C "$stage"

excluded=(
  "contracts/src/openfour/CovenantLiteVault.sol|Four.meme Lite vault (not part of the Flap launch)"
  "contracts/src/vendor/openfour/|OpenFour's ForwardVault and types, needed only by the Lite vault"
  "contracts/src/mocks/FourLiteLauncher.sol|local stand-in for Four.meme's launcher, Lite vault tests only"
  "contracts/src/mocks/DemoUSDC.sol|testnet faucet token for the web demo"
  "contracts/test/unit/LiteVault.t.sol|Lite vault unit tests"
  "contracts/test/unit/FourLite.t.sol|Lite vault with the Four.meme stand-in"
  "contracts/test/fork/LiteVault.BSC.fork.t.sol|Lite vault behind Four.meme's live ForwardVault"
  "contracts/test/unit/DemoUSDC.t.sol|Demo USDC tests"
  "contracts/test/fork/Redeem.Testnet.fork.t.sol|the web app's redeem flow against an older, superseded testnet vault (reads deployments/97.json)"
)
for e in "${excluded[@]}"; do
  rm -rf "${stage:?}/${e%%|*}"
done
find "$stage" -type d -empty -delete

# Nothing that stays may import what left.
if grep -rnE 'import .*(src/openfour/|src/vendor/openfour/|FourLiteLauncher|DemoUSDC)' "$stage/contracts" >&2; then
  echo "a bundled file imports an excluded one (above)" >&2
  exit 1
fi

# --- 2. Dependencies: the source folders of each submodule at the commit HEAD pins ------------------------------------
deps=(
  "forge-std|src LICENSE-APACHE LICENSE-MIT"
  "openzeppelin-contracts|contracts LICENSE"
  "openzeppelin-contracts-upgradeable|contracts LICENSE"
  "solady|src LICENSE.txt"
)
dep_rows=""
for d in "${deps[@]}"; do
  lib="${d%%|*}" paths="${d#*|}"
  pin="$(git rev-parse "HEAD:contracts/lib/$lib")"
  url="$(git config -f .gitmodules "submodule.contracts/lib/$lib.url")"
  if ! command git -C "$root/contracts/lib/$lib" cat-file -e "$pin^{commit}" 2>/dev/null; then
    echo "contracts/lib/$lib does not have $pin; run git submodule update --init" >&2
    exit 1
  fi
  mkdir -p "$stage/contracts/lib/$lib"
  # shellcheck disable=SC2086 # paths is a word list
  command git -C "$root/contracts/lib/$lib" archive --format=tar "$pin" $paths | tar -x -C "$stage/contracts/lib/$lib"
  dep_rows+="| \`lib/$lib\` | $url | \`$pin\` | \`${paths// /\`, \`}\` |"$'\n'
done

# --- 3. AUDIT-README.md ----------------------------------------------------------------------------------------------
lines() { wc -l <"$1" | tr -d ' '; }
rows() { # rows <dir relative to the bundle>: one table row per .sol file with its line count
  local f
  while IFS= read -r f; do
    printf '| `%s` | %s |\n' "${f#contracts/}" "$(lines "$stage/$f")"
  done < <(cd "$stage" && find "$1" -type f -name '*.sol' | LC_ALL=C sort)
}
scope_paths=(contracts/src/launcher contracts/src/vault contracts/src/oracle contracts/src/lens contracts/src/agent)

forge_version="$(forge --version | head -1)"
readme="$stage/AUDIT-README.md"
{
  cat <<EOF
# Covenant: pre-audit bundle for Flap

Covenant is an ownership launch on Flap's Pool Launch: a raise through Flap's Portal, then a vault that holds the
treasury and enforces five rules on the team (tap, performance unlock, book-value exit, abandonment switch,
disclosure). \`contracts/src/vault/CovenantVault.sol\` states all five in its NatSpec; \`docs/DESIGN.md\` has the
product, the formulas and the threat model; \`docs/KNOWN-ISSUES.md\` lists every item already raised, with its status.

| | |
|---|---|
| Commit | \`$commit\` ($commit_date) |
| \`contracts/\` tree | \`$contracts_tree\` (unchanged by a rebase that does not touch \`contracts/\`) |
| Compiler | solc 0.8.26, EVM \`cancun\`, optimizer 200 runs (\`CovenantVault.sol\` at 1 run, for size), \`bytecode_hash = "none"\` |
| Toolchain used for the results below | $forge_version |
| Integrity | \`MANIFEST.sha256\` holds the SHA-256 of every file in this bundle except itself and \`TEST-RESULTS.md\` |

## Platform commission

\`CovenantLauncherFactory.commissionReceiver\` is an immutable address set at deployment and passed to Flap's Portal as
\`commissionReceiver\` in every launch. Flap derives the commission from the launch's tax rate and pays it while
dispatching each tax swap, so it reduces the tax that reaches the vault (Flap recommends 6% of the trading tax). The
vault's \`description()\` discloses it and its receiver. The live-fork journey (\`test_fork_fullJourney_onTheLivePortal\`)
checks that Flap pays it, that it is a minority of the tax and that the vault discloses it. The mainnet receiver
address is not chosen yet; the fork tests use a placeholder.

## Scope

In scope (Covenant's own production code):

| File | Lines |
|---|---|
EOF
  total=0
  for p in "${scope_paths[@]}"; do
    rows "$p"
    while IFS= read -r f; do total=$((total + $(lines "$f"))); done < <(find "$stage/$p" -type f -name '*.sol')
  done
  printf '| **Total** | **%s** |\n' "$total"
  cat <<'EOF'

`CovenantProfiles.sol` holds both the production profile and the demo profile (the same rules with minute timers, for
testnet). The "demo factory" is `CovenantLauncherFactory` deployed with `CovenantProfiles.demo()`; it is not a separate
contract and is not planned for BNB Chain mainnet.

Included to build and test, out of scope:

| Path | Lines | What |
|---|---|---|
EOF
  for row in \
    "contracts/src/flap|Flap's Pool Launch spec files and bases, vendored unchanged (see \`contracts/VENDORED.md\`)" \
    "contracts/src/vendor/atlas|Atlas pull-oracle consumer, vendored unchanged (CertiK audited, BUSL-1.1)" \
    "contracts/src/mocks|local-chain stand-ins for Flap, PancakeSwap V2 and ERC-8004, used by the unit and invariant tests" \
    "contracts/script/lib/StackBuilder.sol|deploys a launcher and vault factory pair, the oracle and the lens (the production deploy script's wiring, used by the tests)" \
    "contracts/test|the test suites below" \
    "contracts/storage-layout|storage layout snapshots of the two upgradeable contracts (beacon proxies)"; do
    p="${row%%|*}" what="${row#*|}" n=0
    while IFS= read -r f; do n=$((n + $(lines "$f"))); done < <(find "$stage/$p" -type f)
    printf '| `%s` | %s | %s |\n' "${p#contracts/}" "$n" "$what"
  done
  cat <<'EOF'

Left out of this bundle, with everything only they need (paths relative to `contracts/`):

| Path | Why |
|---|---|
EOF
  for e in "${excluded[@]}"; do e="${e#contracts/}" && printf '| `%s` | %s |\n' "${e%%|*}" "${e#*|}"; done
  printf '| `%s` | %s |\n' "script/*.s.sol" \
    "deploy and demo scripts; \`Deploy.s.sol\` also deploys the Lite template and the demo pair. Production wiring is \`StackBuilder._deployPair\` (included)"
  cat <<EOF

Dependencies, pinned to the same commits as Flap's example repository (only their source folders are bundled):

| Folder | Source | Commit | Bundled |
|---|---|---|---|
$dep_rows
## Build and test

Needs [Foundry](https://book.getfoundry.sh/getting-started/installation) (forge downloads solc 0.8.26 on first use).
Everything runs from \`contracts/\`; no submodule or network fetch is needed apart from the fork RPCs.

\`\`\`bash
cd contracts
forge build --sizes          # CovenantVault is close to the EIP-170 limit; --sizes shows the margin
forge test                   # unit, invariant and regression suites; the fork suites skip without RPCs

# the full suite, fork tests included (BNB Chain and BNB testnet against Flap's live Portal)
BSC_RPC_URL=https://bsc-rpc.publicnode.com \\
BSC_TESTNET_RPC_URL=https://bsc-testnet-rpc.publicnode.com \\
  forge test
\`\`\`

Fork RPCs: \`BSC_RPC_URL\` (chain 56) and \`BSC_TESTNET_RPC_URL\` (chain 97) select the two fork suites in
\`test/fork/Covenant.BSC.fork.t.sol\`; each suite is skipped when its variable is unset. They fork the latest block,
so any public RPC works (no archive state needed). They run against Flap's live Portal, PancakeSwap V2, the Token Dock
router, the tax processor and the ERC-8004 registries; Flap opens the factory as the Portal admin, the way Flap's own
fork tests do. \`test_fork_atlasPushFeed_pricesTheTapAndTheStrictGate\` skips on BNB Chain, which has no Atlas push
feed yet, and runs on the testnet.

## Expected results

EOF
} >"$readme"

stamp="$(date -u -r "$commit_time" +%Y%m%d%H%M.%S 2>/dev/null || date -u -d "@$commit_time" +%Y%m%d%H%M.%S)"
touch_all() { TZ=UTC find "$stage" -exec touch -h -t "$stamp" {} +; }
manifest() {
  (cd "$stage" && find . -type f ! -name MANIFEST.sha256 ! -name TEST-RESULTS.md | LC_ALL=C sort | sed 's|^\./||' |
    while IFS= read -r f; do shasum -a 256 "$f"; done) >"$stage/MANIFEST.sha256"
}
make_zip() { # make_zip <zip path>
  rm -f "$1"
  (cd "$work" && find "$name" -type f | LC_ALL=C sort | TZ=UTC zip -q -X -D "$1" -@)
}

# --- 4. Prove it: unzip into a clean directory, build and run everything ----------------------------------------------
status=0
if [[ "$verify" == 1 ]]; then
  echo "(results are filled in by the verification run below)" >>"$readme"
  manifest
  export TZ=UTC
  touch_all
  make_zip "$work/unverified.zip"
  clean="$work/clean"
  mkdir -p "$clean"
  unzip -q "$work/unverified.zip" -d "$clean"
  c="$clean/$name/contracts"
  logs="$work/logs"
  mkdir -p "$logs"
  block56="$(cast block-number --rpc-url "$bsc_rpc" 2>/dev/null || echo unknown)"
  block97="$(cast block-number --rpc-url "$bsc_testnet_rpc" 2>/dev/null || echo unknown)"
  echo "verifying in $clean (forge build --sizes, then forge test with both fork RPCs)" >&2
  (cd "$c" && env -u FOUNDRY_PROFILE forge build --sizes) >"$logs/forge-build.log" 2>&1 || status=1
  if [[ "$status" == 0 ]]; then
    (cd "$c" && env -u FOUNDRY_PROFILE BSC_RPC_URL="$bsc_rpc" BSC_TESTNET_RPC_URL="$bsc_testnet_rpc" forge test) \
      >"$logs/forge-test.log" 2>&1 || status=1
  fi
  # Results: a per-suite table and every test line, from the run on the unzipped bundle.
  suites="$(awk '
    /^Ran [0-9]+ tests? for / { s = $NF; next }
    /^Suite result:/ { gsub(/;/, ""); printf "| `%s` | %s | %s | %s |\n", s, $4, $6, $8 }
  ' "$logs/forge-test.log" 2>/dev/null | LC_ALL=C sort || true)"
  overall="$(grep -E '^Ran [0-9]+ test suites' "$logs/forge-test.log" 2>/dev/null | tail -1 || true)"
  rpc_host() { sed -E 's|^[a-z]+://([^/:]+).*|\1|' <<<"$1"; }
  {
    printf '%s\n\n' "From \`TEST-RESULTS.md\`, a run of the commands above on this bundle unzipped into an empty directory:"
    printf '| Suite | Passed | Failed | Skipped |\n|---|---|---|---|\n%s\n\n' "$suites"
    printf '%s\n' "Overall: ${overall:-no summary (see TEST-RESULTS.md)}."
  } >"$work/expected.md"
  # Replace the placeholder line with the results.
  sed -i.bak '$d' "$readme" && rm -f "$readme.bak"
  cat "$work/expected.md" >>"$readme"
  {
    echo "# Test results"
    echo
    echo "| | |"
    echo "|---|---|"
    echo "| Bundle | \`$name\` (commit \`$commit\`) |"
    echo "| Run at | $(date -u +%Y-%m-%dT%H:%MZ) |"
    echo "| Where | the bundle unzipped into an empty temporary directory, commands run from its \`contracts/\` |"
    echo "| Toolchain | $forge_version |"
    echo "| BNB Chain fork | $(rpc_host "$bsc_rpc"), latest block at start $block56 |"
    echo "| BNB testnet fork | $(rpc_host "$bsc_testnet_rpc"), latest block at start $block97 |"
    echo "| Result | $([[ "$status" == 0 ]] && echo "build ok, every test passed or skipped as described" || echo "**FAILED**: see below") |"
    echo
    echo "## forge build --sizes"
    echo
    echo '```'
    grep -vE '^\s*$' "$logs/forge-build.log" | sed -E 's/\x1b\[[0-9;]*m//g'
    echo '```'
    echo
    echo "## forge test (BSC_RPC_URL and BSC_TESTNET_RPC_URL set)"
    echo
    echo '```'
    sed -E 's/\x1b\[[0-9;]*m//g' "$logs/forge-test.log" 2>/dev/null | grep -vE '^\s*$' || echo "(not run: the build failed)"
    echo '```'
  } >"$stage/TEST-RESULTS.md"
else
  echo "Not verified: this bundle was packaged with --skip-verify." >>"$readme"
fi

manifest
export TZ=UTC
touch_all
if [[ -n "$results_dir" ]]; then
  mkdir -p "$results_dir"
  [[ -f "$stage/TEST-RESULTS.md" ]] && cp "$stage/TEST-RESULTS.md" "$results_dir/"
  [[ -d "$work/logs" ]] && cp "$work"/logs/*.log "$results_dir/"
  cp "$readme" "$results_dir/"
fi
if [[ "$status" != 0 ]]; then
  echo "the build or a test failed from the bundle; see TEST-RESULTS.md${results_dir:+ in $results_dir}. No package written." >&2
  exit 1
fi

mkdir -p "$out"
rm -f "$out"/covenant-pre-audit-*.zip "$out"/covenant-pre-audit-*.zip.sha256
make_zip "$out/$name.zip"
(cd "$out" && shasum -a 256 "$name.zip" >"$name.zip.sha256")
[[ -n "$results_dir" ]] && cp "$out/$name.zip.sha256" "$results_dir/"
cat "$out/$name.zip.sha256"
echo "wrote $out/$name.zip" >&2
