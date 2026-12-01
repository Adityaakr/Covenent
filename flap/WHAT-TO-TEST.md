# Covenant on flap.sh: what to send Flap and what to test

Chain: BSC Testnet (97). All addresses come from `contracts/deployments/97.json`. Checksums are in
`flap/packages/SHA256SUMS` (Launcher UI and Vault UI) and `flap/packages/covenant-mini-app.sha256` (Mini App).

## Production set and demo set

Covenant has two factory pairs on testnet. The contracts and UI are identical; the pairs differ only in the factory
profile (`contracts/src/launcher/CovenantProfiles.sol`).

- **Production** (`launcherFactory`, `vaultFactory`): the real bounds.
  - Sale at least 1 day, exit streak at least 1 day, heartbeat at least 14 days, unlock window at least 7 days.
  - The minimum raise must clear Flap's graduation floor with a 1.5x margin (`requireGraduation`). On testnet that
    is more tBNB than we can put into a test raise, so no Launcher has been created on it yet.
  - This is the set to bind after the audit.
- **Demo** (`demoLauncherFactory`, `demoVaultFactory`): the same rules with timers in minutes.
  - The raise only needs Flap's creation floor (with the 1.5x margin), so a token launches but may not graduate.
  - Flap's test launch is on this pair, so **use the demo set for the preview**.

| | Production | Demo (use for the preview) |
|---|---|---|
| Launcher UI zip | `covenant-launcher-ui.zip` | `covenant-launcher-ui-demo.zip` |
| Launcher artifactId | `covenant-launcher` | `covenant-launcher-demo` |
| Launcher Factory | `0x528374FeF9da2C31C646E59AE19EB2aE18b7a0DF` | `0x0F92C58c6aC5A3f6A5E3fF23a7698F58306Df2aE` |
| Vault UI zip | `covenant-vault-ui.zip` | `covenant-vault-ui-demo.zip` |
| Vault artifactId | `vaultui_covenant-vault_01M8CE66GAFS2GH973DAR062SG` | `vaultui_covenant-vault-demo_01M8CMW2QF2AR4EF4ZTN4JG972` |
| Vault Factory | `0xAbb9811f529B793c86848211522B789071671ebC` | `0x6d3a421708F8b45FbD92342d33a841de40E6cC8F` |

Test launch on the demo pair (launched; Launcher, token and vault all verified on chain):

- **Launcher:** `0xFb40790832BBAF5ABe61Db0beEc575468c973045`, state Launched. It raised 3.9682 tBNB, which equals
  its minimum and its cap. `expectedToken()` equals the issued token.
- **Token:** `0xCD4CB77A6D970FDfddE04Ab9D9a89349995e7777` (CVD). Both Vault UI manifests use it as the acceptance
  token.
- **Vault:** `0xFdC8dA0C251ED1f24cef6d9220aDa60E311638bE`, state Active, treasury about 0.397 tBNB.

**Binding (Vault UI F-01, Launcher UI F-01).** Bind both factory pairs. The two pairs run identical launcher and vault
code, so the same components serve both:

- **Now:** the demo set. Bind `covenant-vault-ui-demo.zip` to demo Vault Factory
  `0x6d3a421708F8b45FbD92342d33a841de40E6cC8F` and `covenant-launcher-ui-demo.zip` to demo Launcher Factory
  `0x0F92C58c6aC5A3f6A5E3fF23a7698F58306Df2aE`. CVD and its Launcher and vault come from this pair.
- **After the audit:** the production set. Bind `covenant-vault-ui.zip` to production Vault Factory
  `0xAbb9811f529B793c86848211522B789071671ebC` and `covenant-launcher-ui.zip` to production Launcher Factory
  `0x528374FeF9da2C31C646E59AE19EB2aE18b7a0DF`. No Launcher exists on this pair yet. The production Vault UI manifest
  names CVD only as the E2E acceptance token, because no production token exists; a Safe Bind of the production
  factory does not reach CVD's page.

**Creation form (Launcher UI F-02).** Both Launcher packages are detail-only (`launcher-detail/v1`). For now Flap's
generic creation form, built from the factory's `launcherDataSchema()`, is intended at `/create/launcher`.

Preview links on the testnet host, once Workbench has built the demo zips:

- Launcher: `/launcher/0xFb40790832BBAF5ABe61Db0beEc575468c973045?chain=bnb-testnet&kind=launcher-detail&artifactPath=<launcher artifact>`
- Vault: `/bnb-testnet/0xCD4CB77A6D970FDfddE04Ab9D9a89349995e7777/taxinfo?…&artifactPath=<vault artifact>`

The Launcher manifest declares transactions: `contribute` (payable), `finalize` and `claimRefund`. It therefore
needs a Workbench Preview with the wallet bridge. Without the bridge the page is read-only and says so.

## Launcher UI

1. **Test launch.** The badge reads "Launched".
   - Committed shows 3.9682 tBNB at 100% of the cap, with "minimum reached".
   - Minimum and cap both read 3.9682 tBNB, plus sale end (2026-11-26 18:59 UTC), 1 contributor, 500,000,000 tokens
     for sale and one sale price, "0.007936 tBNB per 1M tokens" (prices under 0.000001 per token read per 1M).
   - The split reads "90% of the accepted raise seeds the PancakeSwap pool … the other 10% goes to the covenant
     vault's treasury" (from `poolAmount / saleAmount`). Below it: the vault rules, the tax period, the platform
     commission box and Flap's Guardian.
   - The box titled "Platform commission: 6% of the trading tax" says that Flap pays 6% of the token's trading tax
     (counted after Flap's protocol fee) in BNB to the Covenant commission wallet named by the Launcher's factory. It
     also says that the factory fixed that wallet at deployment, that the vault page shows it, and that a factory
     deployed without a wallet takes no commission.
   - The token shows `0xcd4c…7777`, and "Open the vault page" redirects to `/bnb-testnet/<token>/taxinfo`.
   - The wallet section shows your commitment, sale tokens and refund. An exactly-filled raise has no refund.
2. **Artifact preview with no Launcher:** it shows "Open a Covenant Launcher from this factory…".
3. **A new demo raise, to test the wallet flow.** Its sale can be as short as 60 seconds.
   - While the sale is open: commit and confirm, and the committed amount and your commitment update.
   - After the deadline the badge reads "Sale ended, awaiting finalize" and anyone can Finalize.
   - Finalize launches the token and funds the vault in one transaction. It needs 12M gas left at its check and uses
     about 5.5M. The host bridge's `submit` takes no gas field, so the wallet's estimate sets the limit; the review
     step says so. With too little gas it reverts and the raise is unchanged.
   - After the retry window (`launchRetryUntil`) the hint says a refused launch now fails the raise with full refunds.
   - Below the minimum, Finalize fails the raise and Claim refund returns the full commitment. Above the cap, the
     excess refunds pro rata after launch. A raise that ends with nothing committed reads "Closed, never funded".
   - Enter 0 as the amount: Commit stays disabled and the field says to enter an amount above 0.
4. Switch the language to zh and ko.

## Vault UI (on the CVD vault)

1. Flap's risk status is the first badge, with the covenant state beside it: Active, Exit round open, Cooldown or
   Ended.
2. Metrics: book value in BNB per token, treasury (free BNB) and exit streak progress, with the streak length read
   from the vault ("3 min" on CVD).
   - Below them, the "Platform commission" row. The receiver comes from the vault's `description()` on chain:
     - With a receiver: "6% of the trading tax", plus the receiver address. The commission is paid by Flap in BNB from
       the tax left after Flap's protocol fee, and it never reaches the treasury.
     - CVD: "None". Its factories predate the commission (`contracts/deployments/97.json`), so its `description()`
       names no receiver and its tax processor reads `commissionBps` 0. A vault whose tax has ended reads "None now".
3. Holder actions:
   - Claim sale tokens: shown when the wallet has an allocation. The test launch's only contributor (the deployer)
     has already claimed, so this appears only for a new demo raise.
   - Redeem: only during an exit round or after wind-down. It approves exactly the amount, then redeems with
     `minOut` 1% under the preview.
   - Declare abandoned: shown once the heartbeat has lapsed.
   - Release unlocked team tokens: shown when there are any.
4. Team panel, shown to the team wallet only: claim tap, heartbeat, lower tap (USD per 30 days, down only), post a
   report, and wind down (two-step confirm).
   - Lower tap accepts 0; the first press shows that 0 stops the tap for good and turns into "Confirm: set the tap
     to 0".
   - Type a period that already has a report: "A report for this period is already posted" appears and Post report
     is disabled.
   - Past the heartbeat deadline, wind down warns that the owed tap is forfeited.
5. "Rules and treasury" shows:
   - tap budget and cap, tap paid and owed;
   - each tranche's multiple and progress, and the team tokens;
   - the heartbeat deadline, or how the covenant ended;
   - the platform commission sentence (6% of the tax after Flap's fee to the wallet above, or none on this vault);
   - how the tap accrues, the unlock rule (window and cliff from the vault: 2 min, no cliff on CVD), the trading tax
     ("buy 1%, sell 1% … until 2126-11-02 UTC" on CVD, parsed from the vault's `description()`);
   - treasury at launch, revenue and redemptions, the contract addresses, and what Flap's Guardian can do.
7. In a cooldown, the countdown runs to `roundEnd + cooldown`, also before any transaction has written
   `cooldownEnd`.
6. On the wrong network, every write is blocked with a message.

## Platform commission (Flap's 6% rule)

Flap asks that the recommended commission, 6% of the trading tax, be disclosed clearly in the UI on Flap. On a launch,
the launcher factory's immutable `commissionReceiver` is passed to the Portal as `commissionReceiver`. Flap writes it
and the rate into the token's tax processor (`commissionReceiver()`, `commissionBps()`). Flap then pays the commission
in BNB on each dispatch, out of the tax left after Flap's protocol fee. On the testnet fork journey (1% buy and sell
tax), `commissionBps` was 600: the commission was exactly 6% of the tax after Flap's 10% fee, which is 5.4% of the
whole tax.

The Vault UI may read only the vault, the token and the factory (Flap's `vault:check` blocks reads on the tax
processor), and the Launcher UI only Launcher getters. So both UIs state the 6% as text. The Vault UI reads the
receiver from the vault's `description()`, which discloses it. Adding contract views for the receiver and the rate
(on the vault and the Launcher) is a follow-up, after the audit.

The four zips were rebuilt on template `main` 963c83c (runtime 0.1.51). `vault:check`, `vault:e2e`,
`vault:verify-package` and `launcher:package` (which reruns `launcher:check-source`) pass for both sets.

## Mini App (Covenant Flap App)

A standalone Mini App v2 at `/apps/{slug}`, built on the template's `main` (Mini App v2 moved there from
`feat/mini-app-v2`; `app:package` accepts only official main). It needs no Launcher, token or vault binding. Every number
is read from the chain through the reviewed `walletContracts` below.

| | Production | Demo (use for the preview) |
|---|---|---|
| Zip | `covenant-mini-app.zip` | `covenant-mini-app-demo.zip` |
| Slug | `covenant` | `covenant-demo` |
| artifactId | `vaultui_covenant_01M8QW6Z964H6DF5DSCQHZPS0Q` | `vaultui_covenant-demo_01M8QWN8WQVDETNVM7VSAT23Y4` |
| Display title | Covenant / Covenant 契约 | Covenant demo / Covenant 契约演示 |
| Factory pair | `launcherFactory`, `vaultFactory` | `demoLauncherFactory`, `demoVaultFactory` |

Built on template `main` 963c83c (runtime 0.1.51). Both zips passed `app:check`, `app:e2e` (PC, iPad and phone,
guest and connected: six of six), `app:package` and `app:verify-package`. Checksums:
`flap/packages/covenant-mini-app.sha256`. Both zips come from the same source (`flap/mini-app`). They differ
only in the manifest and in the factory pair in `Component.tsx`'s deployment block. Testnet now; mainnet is
`node flap/scripts/sync-mini-app.mjs --deployment contracts/deployments/56.json` and `package-mini-app.sh` with
`COVENANT_DEPLOYMENT` set, no source edit.

**For the Workbench submission.**

- Endpoints: none. No `fetch`, no external links or redirects, no explorer links (addresses have a copy button).
- Wallet policy (`walletChains: [97]`), every address from `contracts/deployments/97.json`:

| id | Contract | Reads | Writes |
|---|---|---|---|
| `flap-portal` | Flap's Portal | `SALT_LOCK_FEE` | `newLauncher(launcherFactory, data)`, payable, at most 0.01 BNB (the salt lock fee, 0.005 tBNB today) |
| `covenant-lens` | CovenantLens | `list`, `statuses`, `downside`, `issuer` | none |
| `launcher-factory` | CovenantLauncherFactory | `profile`, `profileName`, `commissionReceiver`, `checkTerms`, `minRaiseFor` | none |
| ↳ `launcher` | resolver `launcherAt(i)` | `terms`, `contributions`, `refundOf`, `allocationOf`, `previewCommit`, `launchRetryUntil`, `expectedToken`, `saleAmount`, `poolAmount`, `refunded` | `contribute` (payable, at most 100 BNB per call), `finalize`, `claimRefund` |
| `vault-factory` | CovenantVaultFactory | `launcherFactory` (the pairing check) | none |
| ↳ `vault` | resolver `predictVault(token)` | `launcher`, `claimableTokens`, `description` | `claimTokens`, `declareAbandoned` |
| `flap-tax-token` | Flap's tax token implementation | `totalSupply` (checks it is live before mining) | none |
| `erc8004-identity` | ERC-8004 IdentityRegistry | `ownerOf` | none |

- `finalize` is sent with `gas: 15000000`, the SDK's BNB Chain ceiling. That closes Launcher UI finding U-01 for the Mini App.
- The app checks every resolved handle against the lens: the launcher at index `i` must be the one listed, and the
  vault for a token must name that launcher. A mismatch blocks the write.
- Upgrade authority: the launcher and vault are beacon proxies; Flap's Guardian is the only upgrader. The Portal,
  lens, identity registry and token implementation are fixed.

**Test steps (demo package, BSC testnet).**

1. **Explore.** Five covenants from the demo factory, newest first, with the header strip "6% commission". The counts
   read 5 covenants, 0 raising, 1 launched, about 0.396 tBNB in treasuries. Filters: All, Raising, Launched, Ended.
   - CVD reads Active, with treasury 0.3968 tBNB, book value, price vs book and exit streak.
   - Three raises past their deadline below the minimum read "Below minimum, awaiting finalize"; GPUA reads
     "Failed, refunds open".
2. **A raise.** Open any of them: progress against the minimum (marker) and the cap, contributors, sale end.
   - After the deadline, Finalize explains whether it fails the raise or launches. It shows the 15M gas limit and the
     retry window.
   - With a wallet: a commitment field (balance, a preview of what you would keep and get back, the 100 BNB per-call
     cap), Commit, Claim refund.
3. **CVD (launched).** Vault metrics, exit streak against its 3 min, tap, revenue, heartbeat deadline, the tax
   "Buy 1%, sell 1% until 2126-11-02" (from the vault's `description()`), the tranche, the terms and every
   contract address. Claim tokens shows when the wallet has an allocation. Redeem and the team actions point to the
   token's Vault page on Flap (see Limits).
4. **Launch.** Four steps: token and split; raise and tax (Flap's live floor from `minRaiseFor`, "Use the minimum");
   the five rules (team wallet, tap, unlocks, exit, heartbeat, ERC-8004 agent id with its owner, relayer); review.
   - The review runs the factory's `checkTerms`: with a valid draft on the demo factory it reads "The factory
     accepts these terms" (tested on 1 Dec 2026). A blocked name or a low minimum shows the factory's own reason.
   - Mine a 7777 address: found in the page in a few seconds, about 65,536 tries on average.
   - Create covenant sends `Portal.newLauncher` with the salt lock fee and opens the new raise.
5. **My positions.** With a wallet: count, committed, value at book and to claim, then one card per covenant
   with commitment, sale tokens, tokens held, value at book, redeemable now and what is waiting (refund, tokens,
   finalize). The deployer of CVD sees 3.968 tBNB committed, 500,000,000 tokens and about 0.2068 tBNB at book.
6. **How it works.** The raise, the five rules, the commission panel, agents (ERC-8004, MCP), this factory's bounds
   (read from `profile()`), and who can change what.
7. **Commission.** The header strip, launch step 1, the review and How it works all say 6% of the trading tax, counted
   after Flap's protocol fee (the same wording as the Launcher and Vault UIs). The wallet is read from the factory.
   Both testnet factories predate the commission (b90c1b1): they have no `commissionReceiver()`, and the app says
   "none on this factory (read from chain)". The audited factory names it.
8. Switch the language to zh and ko. Connect a wallet on another chain: a banner asks to switch, and every write is
   blocked.

**Limits.**

- Redeem stays on the Vault UI. `redeem` pulls tokens with `transferFrom`, so the holder approves the token's own
  vault. The Mini App policy approves only fixed spenders, and each covenant has its own vault. The Mini App shows the
  redeemable value and the exit round, and points to the token's Vault page. Team actions (claim tap, heartbeat,
  reports, wind down, lower tap) are there too.
- My positions scans the covenants loaded in Explore (the newest 24, more with "Show more").

## Workbench findings resolved

### Vault UI (job c3f67fa8-5c0a-4103-a4f8-ebba72971268)

| Finding | Change |
|---|---|
| U-01 cooldown countdown | Reads `cooldown()`. The countdown targets `cooldownEnd` when it is past `roundEnd`, else `roundEnd + cooldown` (covers 0 and a value left by a previous round). |
| U-02 lowerTap to 0 | 0 is a valid budget; a first press arms a warning that 0 stops the tap for good, a second press sends it. A `TapNotLower` revert gets its own message. |
| U-03 report already posted | Reads `report(period)` as the period is typed and again before sending; shows "A report for this period is already posted" (en/zh/ko) and disables Post report. A `ReportExists` revert maps to the same message. |
| M-01 exit streak | States that the streak decays (time above book value cancels time below), runs on the pool TWAP at oracle observations, and shows `exitStreakNeeded` as a duration. |
| M-02 tap accrual | States that the tap grows only on oracle observations, at the lower of the USD budget and the cap, not during an exit round, not while a verdict stands failed, not before a verified rate, and that unclaimed tap stops at one period's cap. A paused tap (`disclosurePaused`) shows an alert. |
| M-03 tax period | Shows the buy and sell tax and the real end date from the vault's `description()` (launcher terms on chain), and that after it no tax refills the treasury. |
| M-04 tranche dilution | States the unlock rule with `unlockWindow` and `cliff` read from the vault, and that an unlocked tranche joins redeemable supply and lowers book value per token. |
| M-05 wind-down forfeit | Team copy: past the heartbeat deadline a wind-down counts as abandonment and forfeits the owed tap; an alert shows the amount when the deadline has passed. |
| M-06 Guardian | Reworded to "Through an upgrade … the Guardian can change any rule. Without an upgrade it can … but it cannot …" in en/zh/ko. |
| F-01 binding | See "Binding" above: demo pair now, production pair after the audit. |
| F-02 pre-audit | Not a UI change: the pre-audit recheck on the deployed contracts is still open, so production binding waits for it. |

### Launcher UI (job 19f3eeaa-5ac5-4375-b502-37b909c6d448)

| Finding | Change |
|---|---|
| U-01 finalize gas | The host's `submit({ kind, action, valueWei })` has no gas field, so the component cannot set 15M. The copy now says finalize needs 12M left at its check, the wallet may show up to 15M (Flap's cap), only about 5.5M is paid, and too little gas reverts with the raise unchanged. If Flap's bridge can send `finalize` with a 15,000,000 gas limit, please do. |
| U-02 date formatting | No `Intl` at all: sale end and retry times are formatted by hand as `YYYY-MM-DD HH:MM UTC`. |
| U-03 tiny prices | Prices keep four significant figures; under 0.000001 per token they read per 1M tokens (CVD: 0.007936 tBNB per 1M tokens). |
| M-01 no withdrawal | Intro and commit help: commitments cannot be withdrawn before finalize. |
| M-02 retry window | The retry hint adds that a refusal after the window fails the raise with full refunds; once the window has passed, the hint says so directly. |
| M-03 raise split | "Most of the raise sits in the vault" is gone. The split is computed from on-chain `poolAmount / saleAmount` (the `creator` read was swapped for `poolAmount` to stay within 16 reads): 90% seeds the pool and 10% goes to the vault on CVD. |
| M-04 tax | States that the buy and sell tax goes to the vault only for the tax period set at launch. The Launcher has no flat getter for the tax rates or duration (they sit in `terms()`), so the rates and end date are shown on the token's vault page, not here. |
| M-05 Guardian | States that Flap's Guardian can upgrade the Launcher, which holds the committed BNB until finalize, and the vault. |
| Also | A raise that ended with nothing committed reads "Closed, never funded" with nothing to refund; an amount of 0 shows a hint. |
| F-01 binding | Same as the Vault UI: demo pair now, production after the audit. |
| F-02 creation form | Flap's generic form is intended for now (see above). |
| S-01 no Launcher validation | On Flap's side. Local checks on template `main` b912fd1 (runtime 0.1.50): `yarn launcher:check-source` on the production and demo sources both return `"ok": true` (`launcher-detail/v1`); `yarn launcher:package` (which reruns those checks) built both zips; `yarn test:launcher-source` passes 26 of 26. |
