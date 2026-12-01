#!/usr/bin/env bash
# Build the Covenant Mini App packages with Flap's own App tooling and copy them to flap/packages/ with their SHA-256.
#
#   FLAP_TEMPLATE_DIR=/path/to/flap-vault-component-template flap/scripts/package-mini-app.sh
#   COVENANT_DEPLOYMENT=contracts/deployments/56.json FLAP_TEMPLATE_DIR=… flap/scripts/package-mini-app.sh   # another chain
#
#   production  covenant-mini-app.zip       slug covenant       (launcherFactory, vaultFactory)
#   demo        covenant-mini-app-demo.zip  slug covenant-demo  (demoLauncherFactory, demoVaultFactory)
# Both are rendered from flap/mini-app by flap/scripts/sync-mini-app.mjs --render: the same source, each with its
# pair's addresses in Component.tsx's deployment block and its own manifest.
#
# FLAP_TEMPLATE_DIR is a checkout of github.com/flap-sh/flap-vault-component-template on official `main` (Mini App v2
# lives there since the v2 merge; `app:package` refuses another source), with Node 24, `yarn install
# --frozen-lockfile` and `yarn playwright install chromium` done. Each package runs Flap's `app:check`, `app:e2e`
# (PC, iPad and phone, guest and connected), `app:package` and `app:verify-package`.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
tpl="${FLAP_TEMPLATE_DIR:?set FLAP_TEMPLATE_DIR to a flap-vault-component-template checkout on main}"
out="$root/flap/packages"
sums="$out/covenant-mini-app.sha256"
deployment="$(cd "$root" && realpath "${COVENANT_DEPLOYMENT:-contracts/deployments/97.json}")"

node "$root/flap/scripts/sync-mini-app.mjs" --deployment "$deployment" --check

# build <kind> <output zip>
build() {
  local kind="$1" zip="$2" slug
  if [[ "$kind" == demo ]]; then slug="$(node -p "require('$root/flap/demo/mini-app.manifest.json').slug")"
  else slug="$(node -p "require('$root/flap/mini-app/manifest.json').slug")"; fi
  node "$root/flap/scripts/sync-mini-app.mjs" --deployment "$deployment" --render "$kind" "$tpl/src/vaults/$slug"
  ( cd "$tpl"
    grep -q "\"$slug\"" src/vaults/index.ts || yarn -s vault:register "$slug" >/dev/null
    yarn -s app:check "$slug" >/dev/null
    yarn -s app:e2e "$slug" >/dev/null
    rm -f "dist/$slug.zip"
    yarn -s app:package "$slug" >/dev/null
    yarn -s app:verify-package "dist/$slug.zip" >/dev/null )
  cp "$tpl/dist/$slug.zip" "$out/$zip"
  echo "$zip: app:check, app:e2e, app:package and app:verify-package passed"
}

mkdir -p "$out"
zips=(covenant-mini-app.zip)
build production covenant-mini-app.zip
if node -e "const d = require('$deployment'); process.exit(d.demoLauncherFactory && d.demoVaultFactory ? 0 : 1)"; then
  build demo covenant-mini-app-demo.zip
  zips+=(covenant-mini-app-demo.zip)
fi

( cd "$out" && shasum -a 256 "${zips[@]}" > "$(basename "$sums")" && cat "$(basename "$sums")" )
echo "template $(git -C "$tpl" rev-parse HEAD) ($(node -p "require('$tpl/package.json').version"))"
