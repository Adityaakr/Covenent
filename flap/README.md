# Covenant on flap.sh

Covenant's own UI packages for Flap's pages, built with Flap's template
([flap-sh/flap-vault-component-template](https://github.com/flap-sh/flap-vault-component-template), `main`). Flap
builds and hosts them inside flap.sh; nothing here links out to the Covenant app.

| Folder | Flap surface | What it does |
|---|---|---|
| `launcher-ui/` | Launcher page, `/launcher/<launcher>` (`launcher-detail/v1`) | Raise progress against the minimum and the cap, the platform commission disclosure (6% of the trading tax to the factory's commission wallet), sale end, price range, contributors, reserved or issued token. With Flap's wallet bridge: commit (`contribute`, payable), `finalize` and `claimRefund`, plus the wallet's commitment, refund and allocation. After launch it sends the visitor to the token's vault page. |
| `vault-ui/` | Token vault page, `/<chain>/<token>/taxinfo` (factory-scoped Vault UI) | Book value, treasury, exit streak, host risk status, and Flap's platform commission (6% of the trading tax; the receiver from the vault's `description()`, or none). Holders: claim sale tokens, redeem in an exit round or after wind-down (exact-amount approval, 1% slippage floor), declare abandonment, release unlocked team tokens. Team wallet only: claim and lower the tap, heartbeat, post a report, wind down. Rules and treasury details: tap, tranches, heartbeat deadline, revenue, redemptions. |
| `mini-app/` | Covenant Flap App, `/apps/covenant` (Mini App v2, standalone) | The whole product inside Flap. Explore every covenant of the factory (raise progress, treasury, book value, state, agent identity). Launch a covenant: a guided Terms form with the factory's `minRaiseFor` floor and `checkTerms` verdict, a 7777 salt mined in the page, then `Portal.newLauncher`. My positions: commitments, refunds, claimable tokens, value at book, redeemable now, exit rounds. How it works: the five rules, the factory's bounds and the Guardian. The 6% platform commission and its receiver (read from the factory) are on every screen. Writes: `contribute`, `finalize` (sent with a 15M gas limit), `claimRefund`, `claimTokens`, `declareAbandoned`. No links out of Flap. |
| `demo/` | | The demo set's manifests (Launcher UI, Vault UI, Mini App `covenant-demo`). They use the same component files, bound to the demo factory pair (`demoLauncherFactory`, `demoVaultFactory`: timers in minutes and no graduation requirement), which is where Flap's test launch is. |
| `packages/` | | The zips Flap receives, and `SHA256SUMS`. There are two sets: production (`covenant-launcher-ui.zip`, `covenant-vault-ui.zip`) and demo (`*-demo.zip`). The Mini App zips (`covenant-mini-app.zip`, `covenant-mini-app-demo.zip`) have their own `covenant-mini-app.sha256`. Also the contracts pre-audit bundle, `covenant-pre-audit-<commit>.zip` with its `.sha256` (see below). |

`WHAT-TO-TEST.md` is the handoff to Flap: which zip goes with which factory, the test launch, and the test steps.

Without these packages Flap still renders default pages from the contracts: the creation form from the launcher
factory's `launcherDataSchema()`, the vault page from the vault's `vaultUISchema()`.

## Rebuild

```bash
node flap/scripts/sync-manifests.mjs            # chain and factory addresses from contracts/deployments/97.json
node --test flap/test/*.test.mjs                # manifests, ABIs, translations, zips vs sources
FLAP_TEMPLATE_DIR=<template checkout on main> flap/scripts/package.sh --vault <vault> --demo-vault <vault>
```

`package.sh` runs Flap's `vault:check`, `vault:e2e` (PC, iPad and phone, each market phase, wrong network),
`vault:package`, `vault:verify-package` and `launcher:package`, then copies all four zips here with their SHA-256. Flap's
packaging refuses a template checkout that is not exactly `origin/main` at the latest published runtime. After a
redeploy, run `sync-manifests.mjs`, then `package.sh`. Pass `--test-token` or `--demo-test-token` to `sync-manifests.mjs`
with a real token ending in 7777 if a vault factory changes. The Vault UI manifest needs one real token for Flap's E2E run, and it
does not restrict which tokens the UI serves.

The Mini App builds from the template's `main` (Mini App v2 moved there from `feat/mini-app-v2`), with Node 24:

```bash
node flap/scripts/sync-mini-app.mjs             # manifests + Component.tsx deployment block from contracts/deployments/97.json
node flap/scripts/sync-mini-app.mjs --deployment contracts/deployments/56.json   # repackage for another chain
FLAP_TEMPLATE_DIR=<template checkout on main> flap/scripts/package-mini-app.sh
```

The deployment record is the Mini App's one configuration. `sync-mini-app.mjs` writes it into the manifest's
`walletContracts` (the wallet policy Flap reviews, with the signatures in `mini-app/VaultABI.ts`) and into the
`// <deployment>` block of `mini-app/Component.tsx`. Flap's checker accepts a contract address only as a literal
declared in the manifest, so the component cannot read its addresses from the manifest at run time.
`package-mini-app.sh` renders each package (production pair, demo pair), runs Flap's `app:check`, `app:e2e`,
`app:package` and `app:verify-package`, and copies the zips here with `covenant-mini-app.sha256`.

Other tools:

```bash
node flap/scripts/print-schemas.mjs --rpc <bsc testnet rpc> [--launcher 0x…]   # what Flap's default pages read
node flap/scripts/render-launcher.mjs <out-dir> --rpc <rpc> --launcher 0x…      # Launcher UI as static HTML, live reads
```

Both use `server/node_modules` (viem). `render-launcher.mjs` also uses `web/node_modules` (React, TypeScript), because
Flap's template has no local preview for `launcher-detail/v1`.

## Rules Flap enforces

- Launcher source: only `react` imports, inline styles, no `new`, timers, URLs, `<a>`/`<img>`, browser globals, or
  identifiers Flap reserves (`top`, `parent`, `request`, `location` and others). Each file under 256 KB. Messages
  in `en`, `zh` and `ko` with identical keys. At most 16 reads (8 without transactions), each a no-argument getter
  returning `address`, `bool` or `uint256` (or one `address` argument with `account: true`). At most 8 zero-argument
  actions.
- Vault source: exactly the four files. Only `@/src/sdk`, `@/src/ui`, `viem` and `lucide-react`. No URLs in messages.
  The host's risk status within the first three blocks. Calls only to the vault and the token.
- Mini App source: the same four files and imports, `schemaVersion: 2`, `appModel: "standalone"`, empty bindings and
  `useFlapSdk({ chainId })`. Every contract call goes to a `walletContracts` entry: a fixed address with exact
  signatures (at most 16, each with at most 32 reads and 32 writes) or a handle from a declared on-chain resolver
  (`launcherAt(i)` on the launcher factory, `predictVault(token)` on the vault factory). Payable writes carry a value
  cap (`newLauncher` 0.01 BNB, `contribute` 100 BNB per call). Approvals only to fixed spenders, so redeeming (which
  approves the vault of each token) stays on the Vault UI. A `gas` override of up to 15,000,000 is allowed on BNB Chain.
  All copy in `i18n.json`; no template-literal message keys, URLs, workers or browser storage.

## Pre-audit bundle

```bash
flap/scripts/pre-audit-zip.sh [--results-dir DIR]   # BSC_RPC_URL / BSC_TESTNET_RPC_URL default to publicnode
```

Cuts the contracts bundle for Flap's audit from the committed tree (production contracts, unit, invariant, regression
and BNB Chain / testnet fork tests, pinned dependency sources, DESIGN, KNOWN-ISSUES, SECURITY and a generated
`AUDIT-README.md` with scope, commit and commands), leaving out the Four.meme Lite vault and the demo-only code. It then
unzips the bundle into an empty directory, runs `forge build --sizes` and the full suite with both fork RPCs, writes
`TEST-RESULTS.md` into it, and only then writes `packages/covenant-pre-audit-<commit>.zip` and its `.sha256`. The
commit it names is the commit the bundle was cut from.
