# Known issues

Every item raised so far by Flap's audit bot (review of `641afab`, 26 Nov 2026; its pre-audit verdict F1 to F8 on the
same commit, re-reviewed below), by Flap's out-of-gas and denial-of-service check (bundle `c1ce401`, 1 Dec 2026, D-1 to
D-3) and by the independent AI pre-audit (`de0cd0c`, 26 Nov 2026), with its status, so reviewers can check the fix or
the reasoning instead of re-raising it.

Status: **Fixed** (code changed, regression test named), **Disclosed** (kept by design, documented on-chain and in the
app), **Accepted** (a known limit with a stated reason), **Server** (fixed in the server by the agentic review, not in
this list's contracts), **Open** (found, not fixed yet; the fix is planned before mainnet).

## Flap OOG / DoS check (D-1 to D-3)

Flap ran its own fork suite (`tests/DoS.fork.t.sol`) against bundle `c1ce401` on 1 Dec 2026. Each finding has unit tests
in `contracts/test/regression/FlapDoS.t.sol` (Flap's scenario with the outcome Flap asked for, plus the boundaries that
must not move) and fork tests against Flap's live Portal, Token Dock and ERC-8004 registries on BNB Chain and BNB
testnet (`test_fork_D*` in `contracts/test/fork/Covenant.BSC.fork.t.sol`). The D-1 and D-2 scenarios fail on `c1ce401`
as Flap reported.

| ID | Item | Status | Where |
|---|---|---|---|
| D-1 | A launch that runs out of gas always reverted `InsufficientGas`, also after the 3-day retry window, and nothing else led to FAILED: a Portal that burns all gas kept the raise RAISING and its refunds closed forever (Flap: 300 BNB, finalize reverted at 15M, 30M and 70M, 30 days after the window) | Fixed as Flap suggested: past `launchRetryUntil()`, a finalize with `FAIL_GAS_FLOOR` (14M) at the check treats any launch failure, out of gas included, as FAILED; refunds open. 14M at the check gives the launch 13.78M, about twice what it costs (6.96M measured on a BNB Chain fork; Flap's worst case 7.57M), so no gas choice can fail a healthy raise; inside the window, and under the floor, a starved launch still reverts and changes nothing. A 15M transaction has about 14.65M at the check (the beacon proxy keeps 1/64). Same failure class, also fixed: the catch copied the whole revert reason, so a Portal answering a starved launch with a huge reason could still run the catch out of gas; it now keeps at most 256 bytes | `CovenantLauncher.finalize`, `FAIL_GAS_FLOOR`; `test_D1_*` (burn-all-gas at 15M / 30M / 70M, the fail-floor boundary, healthy raises at any gas inside and after the window, return bombs up to 256 KB); fork `test_fork_D1_aPortalThatBurnsAllGas_failsAfterTheWindow_andRefundsOpen`, `test_fork_D1_afterTheWindow_aHealthyLaunchStillLaunches_withTwiceItsGas` |
| D-2 | `declareAbandoned` and `windDown` withdrew the locked team tokens from the Token Dock in the same call, so a dock that refuses withdrawals blocked the holder exit | Fixed: the wind-down makes no Token Dock call. The forfeited tranches stay in `lockedTeam` (outside R) and anyone burns them with `burnLockedTeam()` (keeper sends it after the wind-down; in Flap's vault UI schema too). Not "set to zero then burn" as suggested: zeroing first would count the docked tokens in R and dilute every redemption until the burn; keeping them in `lockedTeam` leaves R and book value the same before and after | `CovenantVault._windDown`, `burnLockedTeam`; `test_D2_*`, invariant 8 (the burn moves neither R nor book value); fork `test_fork_D2_aRefusingTokenDock_doesNotBlockTheExit` |
| D-3 | If the team makes the vault an operator of its own agent on the ERC-8004 registry, every record the vault writes is refused ("Self-feedback not allowed") and the vault swallowed it silently | Fixed as Flap suggested (the vault cannot stop the approval): `CovenantLens.agentRecord(vault)` returns `vaultIsOperator` (the registry's own `isAuthorizedOrOwner`) and the attempted, recorded and refused outcome counts; the vault's `description()` adds a warning while the approval stands (in the linked display library, no vault bytes); the API's issuer info carries `agentRecord`; the app shows a "Record refused" notice. The rules are unaffected. A new Lens view, not new `issuer()` fields, so Flap's Mini App and other callers of the deployed Lens keep working | `CovenantLens.agentRecord`, `CovenantVaultDisplay._operatorText`; `test_D3_*`; fork `test_fork_D3_anOperatorApprovedVault_isRefusedByTheLiveRegistry_andFlagged` (the live registry refuses, the flag and the count match) |
| Size | Vault-side fixes had to fit the 173 bytes left | `CovenantVault` is 24,234 of 24,576 bytes after the fixes (342 left): every Token Dock withdrawal goes through one internal call | `forge build --sizes` |
| Checked | Commission receiver that reverts or burns gas; worst-case poke (982k gas); description length (1,541 bytes); loops over users; refunds | No change needed (Flap's own verdict). Swept again for the same failure classes (a state with no way to a terminal outcome; an external call in front of a holder exit): the raise reaches FAILED or ACTIVE from any Portal behavior; `redeem` calls only the tax token; outcome records are try/catch with bounded gas and no return-data copy; `claimTokens` needs the dock by nature (the tokens are in it) | |

## Flap pre-audit re-review (F1 to F8)

Each fix has a unit test in `contracts/test/regression/FlapReReview.t.sol` (the bot's PoC with the assertion it asked
for) and a fork test against Flap's live Portal on BNB Chain and BNB testnet (`test_fork_F*` in
`contracts/test/fork/Covenant.BSC.fork.t.sol`).

| ID | Item | Status | Where |
|---|---|---|---|
| F1 | Pool-seed floor not checked against Flap's real floors | Fixed: the minimum raise's seed less a third must meet `graduationFloorV2(...).meetsFloor` (the Portal's own answer, live price, our vault factory's multiplier): `FLOOR_MARGIN_BPS` = 1.5x. The demo factory (minute timers, for the stage and testnet) needs Flap's creation floor (`meetsCreateFloor`) with the same 1.5x margin, so a testnet demo fits a few tBNB; its tokens launch but may not graduate (disclosed) | `CovenantLauncherFactory._checkFloor`, `minRaiseFor`; `test_F1_*`; fork `test_fork_F1_floorByPoolShare_5_15_50_graduatesAtTheMinimum`, `test_fork_F1_theMarginAbsorbsAFloorMoveDuringTheSale` |
| F2 | No name or symbol screen at creation (USDT / USDT) | Fixed: `isScamWord` on Flap's module at creation, fixed per chain, failing closed when the module does not answer | `CovenantLauncherFactory._checkName`, `FlapChain`; `test_F2_*`; fork `test_fork_F2_usdtUsdt_refusedAtCreate_andTheScreenCannotBeSkipped` |
| F3 | Portal tax rules not pre-checked | Fixed: max(buy, sell) >= 100 bps (probed: the Portal refuses 1/0, 50/0, 99/99 with `InvalidTaxBps`), each <= 1000, taxDuration >= `antiFarmerDuration` | `CovenantTermsLib.validate`; `test_F3_*`; fork `test_fork_F3_taxEdgeCases_areRefusedAtCreate_asThePortalRefusesThem` (also shows the Portal's own refusals) |
| F4 | A dip can be hidden from the unlock counter by a reportless poke | Fixed: a trusted observation without a rate values the TWAP at the last verified rate and resets each counter that misses its multiple (all of them when that rate is over `maxStep` old or the pool is shallow), never adds; a strict window must also hold since the last poke; unlock time is continuous strict time (an interval over `maxStep` resets) | `CovenantVault._observeTranches`, `CovenantVaultDisplay.observeTranches`; `test_F4_*`; fork `test_fork_F4_dipWithAReportlessPoke_resetsTheCounterOnTheLivePool` |
| F5 | A reportless poke blocks the strict poke (TooSoon); the tap fell back to the cap | Fixed: a poke with a verified rate waits only for the previous poke with a rate (`ratePoints`, `nextRatePokeAt`); the keeper decides it is due from that point; the tap prices the dollar budget at the last verified rate however old, never the cap alone | `CovenantOracle._observe`, `CovenantVault._accrueTap`, `server/src/keeper/keeper.ts`; `test_F5_*` (20 days with no report: 1.111 BNB accrued against a 1.111 BNB budget); fork `test_fork_F5_aReportlessPokeCannotBlockTheKeeper`; server `flap-rereview.test.ts` |
| F6 | Flap addresses are constructor arguments | Fixed: on chains 56 and 97 both factories revert `NotFlapAddress` unless hub, Guardian, Token Dock router and name screen are `LaunchVaultAddresses` / `FlapChain` | factory constructors; `test_F6_*`; fork `test_fork_F6_factoriesRefuseNonFlapAddresses` |
| F7 | 15M launch gas floor; callers must set the gas limit | Fixed: the floor is 12M left at the check (Flap's vault SDK and flap.sh cap a gas override at 15M, so a 15M floor could never pass through them); every client sends `FINALIZE_GAS_LIMIT` = 15,000,000; a starved call still reverts and leaves the raise open; the launcher's `description()` carries `finalizeGasLimit`; README says so | `CovenantLauncher`; `test_F7_aFifteenMillionGasTransactionFinalizes_aStarvedOneReverts`, `test_finalize_withTooLittleGas_revertsInsteadOfFailing`; the fork journey refuses 11.9M and launches with a 15M transaction on both chains |
| F8 | The vault description does not say what happens after the tax period | Fixed: "Trading tax (...) is the treasury's income until <date> UTC; after that the tap is paid only from the treasury, so book value only falls unless the team deposits revenue (depositRevenue)." | `CovenantVaultDisplay.describe`; `test_F8_*`; fork journey |
| NEW-1 | Found by the independent re-review of these fixes: a holder could sell in one block until the pool's spot BNB reserve read under half the seed, poke, and buy back, wiping every unlock counter (the non-strict branch treated a shallow pool as a reset) | Fixed: depth is the pool's BNB reserve at the window's TWAP on its own invariant, sqrt(k x TWAP), which no swap can lower within a block; the non-strict branch no longer uses depth | `test_NEW1_*`; fork `test_fork_NEW1_aSameBlockSaleCannotWipeTheCounters` |
| UI | `vaultUISchema` named `tapAccrued`, a view the vault no longer has | Fixed: `owedTeam` | `test_vaultUISchema_everyViewItNamesExists` |
| R2 info | The first observation reads the spot reserve (there is no window yet), so a same-block sale can make it non-strict | Accepted: without a push feed at launch it delays the first BNB/USD reference (tap, dollar sale price) by one poke gap and cannot be repeated; on BNB testnet the push feed fixes the dollar sale price at launch | independent re-review round 2 |
| R2 info | A crash in the last minutes of a keeper window still reads deep, and that window's TWAP may still hold the multiple | Accepted: the TWAP lag the multiple check already has, at most one window (`maxStep`); the next window resets | independent re-review round 2 |
| R2 info | A demo raise at its minimum (1.5x the creation floor) fails if Flap's BNB price falls more than a third during the sale | Accepted for the demo factory (refunds in full after the retry window); production fails only past a two-thirds fall | independent re-review round 2 |
| UI | Flap's UI needs flat raise views | Added: launcher `minRaise()`, `cap()`, `expectedToken()` (the token address the locked salt produces; equal to the launched token on both forks) | `test_launcherViews_*`; fork journey |

## Contracts

| ID | Item | Status | Where |
|---|---|---|---|
| Flap 1 | `newLauncher` did not screen name and symbol with Flap's `isScamWord` | Fixed: the factory asks Flap's screen at creation (`NameOrSymbolBlocked`), failing closed (F2) | `CovenantLauncherFactory._checkName`; fork test `test_fork_blockedNameOrSymbol_revertsAtCreate_normalNamePasses` |
| Flap 2 | `finalize()` needs at least 15M gas | Fixed: `FINALIZE_GAS_LIMIT` = 15M (12M floor at the check, re-review F7), sent by the app, API/MCP, keeper and agents | `CovenantLauncher.FINALIZE_GAS_LIMIT`; server and web tests |
| Flap 3 | Default 30-day tax; treasury only shrinks after it | Fixed: bounded 30 days to 100 years (and at least the anti-farmer window), default 100 years; end date shown | `CovenantTermsLib.validate` |
| Flap 4 | Guardian can `windDown()` any covenant | Disclosed; the vault records and emits who wound it down | `windDownCause`, `WindDownCaused` |
| Flap 5 | Fixed 10 BNB pool floor vs Flap's pool-share floors | Fixed: live `graduationFloorV2` check, the graduation floor with a 1.5x margin in production, the creation floor with the same margin in the demo factory (F1); `minRaiseFor` | `CovenantLauncherFactory._checkFloor` |
| Flap 6 | One Atlas signer could unlock team tokens with a bad rate | Fixed: unlock needs the multiple in BNB (pool TWAP) as well as in dollars | `CovenantVault._stepTranches`; `test_unlock_anOutlierAtlasRateAloneCannotUnlock` |
| Flap 7 | Rounding dust left in the launcher | Fixed: `sweepDust()` once every refund is out | `CovenantLauncher.sweepDust` |
| Flap 8 | Refunds are pull-only | Disclosed (kept for safety); Claim CTA, keeper `claims-open` alert, MCP `get_position` | |
| Flap 9 | No per-wallet cap | Disclosed by design: pro rata above the cap, excess refunded | |
| Flap 10 | Guardian can upgrade both beacons | Disclosed: refund BNB and treasury are only as safe as the Guardian (Flap's spec) | NatSpec, README, DESIGN.md, app |
| Pre H-1 | The poker chose strictness: withheld reports skipped the tranche reset | Fixed, refined by F4/F5: a trusted, non-strict observation resets each counter that misses its multiple at the last rate (all once that rate is over `maxStep` old), and unlock time is continuous strict time; a plain poke at a holding price no longer wipes the team's progress | `test_H1_withheldReports_resetTheTranches_insteadOfSkippingThem` |
| Pre M-1 | The last BNB/USD never expired | Superseded by F5. The root cause (a poker keeping the rate stale by front-running reports) is closed: a report always gets through, so the tap follows the fresh rate. With no report at all (an outage) Flap's rule applies: the dollar budget at the last verified rate, capped; the pause the first fix added let anyone who blocked reports stop the tap. Accepted residue: in a long outage the tap is priced at an old rate, within the cap | `test_M1_withheldReports_cannotKeepTheRateStale`; `test_F5_noStrictObservationFor20Days_tapStaysWithinTheBudgetAtTheLastRate` |
| Pre M-2 | The first strict poke picked the dollar sale price | Fixed: set at launch from a fresh push feed; else ratchets up only for `staleAfter` | `_setStrictRate`; `test_M2_*` |
| Pre M-3 | Terms the factory accepted were refused by the Portal at launch | Fixed: at least one tax rate, tax duration bounds, name screen, floor, all at creation | `test_M3_*`; fork `test_fork_termsThePortalRefuses_areRefusedAtCreate` |
| Pre §3 | Guardian powers beyond `windDown` (lowerTap, postReport, claimTap) | Disclosed in full, including `description()`; the vault records who posted each report | `test_guardianPowers_areDisclosed_andRecorded` |
| Pre §3 | Second dust pool: sale tokens in the Token Dock counted in R | Fixed: `burnSaleDust()` burns what no claim can reach (an upper bound on unclaimed allocations) | `test_dust_saleTokenRemainder_isBurned_neverAnUnclaimedAllocation` |
| Pre L-1 | A report could be rewritten after a passing verdict | Fixed: write-once per period | `test_L1_*` |
| Pre L-2 | A late pass on an old period lifted a newer failure; verdicts on missing reports | Fixed: verdicts per period, pause while any stands failed; a pass needs a posted report | `test_L2_*` |
| Pre L-3 | Salt squatting of a pending `newLauncher` | Accepted: Flap's salt lock gives a salt to its first locker (verified on a fork: a second lock reverts), so no factory change can prevent it. The squatter gets a launcher paying its own team wallet, shown on the page; the issuer mines a new salt (seconds) and can send through a private RPC | `test_L3_*` |
| Pre L-4 | A lapsed team could `windDown` to keep the tap | Fixed: past the deadline a wind-down is an abandonment | `test_L4_*` |
| Pre L-5 | A transient Portal refusal failed the raise for good | Fixed: retry window (3 days production, 10 minutes demo) before FAILED | `test_refusedLaunch_canBeRetried_insideTheWindow` |
| Pre L-6 | Redeem builder approved `maxUint256` | Fixed: exact amount | `server/src/covenant/tx.ts` |
| Pre L-11 | LiteVault read R before the burn transfer | Fixed: reads after the transfer | `CovenantLiteVault.redeem` |
| Pre L-12 | LiteVault allowed a 50%-per-day tap | Fixed: at most 10% per period of 30 to 90 days | `CovenantLiteVault` bounds |
| Pre I-1 | Tax tokens sent to the vault were stuck in R | Fixed: `burnSaleDust()` burns them | |
| Pre I-2 | `reportRelayer` could equal `teamWallet` | Fixed: refused at creation | `test_I2_*` |
| Pre I-3 | Strict time before the cliff counts toward the window | Accepted, documented in DESIGN.md (Rule 2) | |
| Pre I-4 | `agentId` ownership checked only at creation | Accepted: the lens shows `agentBound` live | |
| Pre I-5 | Lens reads `roundsOpened` before assigning it | Accepted, harmless | |
| Pre I-6 | Naming (`upgradeVaultImplementation` upgrades launchers, `exitStreak` target vs value) | Accepted: Flap's inherited names; documented here | |
| Pre I-8 | The exit rule needs someone to poke | Disclosed: anyone can poke (app button, MCP tool) | |
| Pre I-9 | A BNB donation can force an exit round | Accepted: it costs the donor and benefits holders | |
| Pre I-10 | Floating pragmas | Fixed: Covenant's own contracts pin `0.8.26` | |
| H-1 side effect | Draining the pool under half its seed made observations non-strict and reset the team's unlock counters | Fixed by NEW-1: depth is read at the TWAP on the pool's invariant, and only a lasting drain reads shallow; a non-strict observation never resets on depth | `test_NEW1_*` |
| M-2 residue | Without a push feed (BNB Chain mainnet today) the first window's rates set the dollar reference | Accepted: a dip only counts if every honest strict poke in the window is front-run, and the BNB leg still needs the real multiple | |

## Server and agentic surface (handled by the agentic review)

| ID | Item | Status |
|---|---|---|
| A-1 | Unverified vault addresses listed and trusted; unlimited approvals to them | Server |
| A-2 | RPC URL (and key) in `/health`, 500 details and the web `/api/deployment` | Server |
| A-3 | Mainnet keeper signs with the anvil key and never falls back to a bare poke | Server |
| L-7 | Issuer agent's irreversible pay cut on manipulable spot | Server |
| L-8 | Unbounded API work, open CMC/Atlas proxies | Server |
| L-9 | Faucet trusts the first X-Forwarded-For hop; loopback treated as dev chain | Server |
| L-10 | Loopback URIs written on chain | Server |
| L-13 | MCP transaction builders marked `readOnlyHint` | Server |
| L-14 | Raw untrusted text to MCP clients; investor agent signs unchecked transactions | Server |

## Open findings (27 Nov 2026)

Found by a multi-agent review of the repository and the live testnet deployment (`aa061af`), and stated here so a
reviewer finds them disclosed, not hidden. R-1 and R-2 were fixed in the 27 Nov redeploy; R-3 and R-4 are open. None of
them moves funds.

| ID | Severity | Item | Status | Where |
|---|---|---|---|---|
| R-1 | Medium (mainnet) | Anyone could delay team unlocks indefinitely with a bare `poke` once per unlock window: with no Atlas push feed (BNB Chain mainnet), a poke without a signed report reset every tranche counter | Fixed by F4 and F5 (above): a reportless poke resets only the counters whose multiple it misses at the last verified rate, and it cannot block the keeper's report | `CovenantVault._observeTranches`, `CovenantOracle._observe`; `test_F4_*`, `test_F5_*` |
| R-2 | Low | Flap's vault panel listed a `tapAccrued` view the vault does not have, so that row on flap.sh failed to read | Fixed (the "UI" row above): the schema names `owedTeam` | `test_vaultUISchema_everyViewItNamesExists` |
| R-3 | Low | `burnSaleDust` counts stray tokens in `saleDustBurned`; once every sale token is claimed, `saleAmount - gone` underflows and the call reverts for good. No funds are at risk: it only stops the dust sweep | Fixed: `saleDustBurned` counts only sale dust; stray tax tokens are burned without counting against the sale, so a later stray still burns | `CovenantVault.burnSaleDust`; `test_dust_saleTokenRemainder_isBurned_neverAnUnclaimedAllocation` | `CovenantVault.burnSaleDust`, `CovenantVaultDisplay` |
| R-4 | Low | The Lite vault's form schema (what Four.meme's create page reads) allows `tapBps` up to 5000 and `tapPeriod` from 1 day, while the contract enforces at most 1000 and at least 30 days, so values the form accepts revert at creation | Open. Build the schema strings from the constants (needs a new template deploy) | `CovenantLiteVault.moduleEncodeSchema` |
| R-5 | Info | `CovenantVault` has 173 bytes of EIP-170 headroom (24,403 of 24,576, the `size` profile). The testnet Guardian address `0x00004d58290854c5E9880F4b5B1993c6Ad8b0000` has no code on chain 97, so no Guardian call can happen there today | Disclosed | `forge build --sizes`; `contracts/deployments/97.json` `guardian` |
| R-6 | Low (server) | The MCP server returned no events, and no token or pool, for the first testnet covenant CVT, and refused its token address: a covenant named in the deployment record never learned its token and pool, and publicnode answers log ranges older than a few hours with an empty list | Fixed: testnet logs come from a full-history RPC (`LOG_RPC_URL`), and known covenants read their token and pool from the launcher | `server/src/covenant/read.ts`; `server/test/unit/legacy-covenant.test.ts` |

## Platform commission

The production launcher factory names a platform commission receiver at deployment (`commissionReceiver`, immutable;
zero means none). Every launch passes it to Flap as `commissionReceiver`; Flap derives the rate from the launch's tax
rate and pays it in BNB while dispatching each tax swap, so it reduces the tax that reaches the vault. The vault's
`description()` discloses it and the receiver. Fork test: `test_fork_fullJourney_onTheLivePortal` (about 6% of the
dispatched tax on BNB Chain at the journey's terms).

## Other

- The Atlas pull-oracle consumer under `contracts/src/vendor/atlas` is BUSL-1.1 (see `contracts/VENDORED.md`); confirm
  terms with Atlas before a production deployment.
- Contract `version()` returns "1.0.0" while the packages are 0.1.0.
