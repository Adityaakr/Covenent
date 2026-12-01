import { parseAbi, type Abi } from "viem";

// The reviewed contract surface of the Covenant Mini App. flap/scripts/sync-mini-app.mjs copies these signatures into
// manifest.json `walletContracts` with the addresses of the deployment record, so the manifest is the wallet policy
// Flap reviews and the component calls exactly these signatures. The block between `signatures = ` and ` as const`
// must stay plain JSON. flap/test/mini-app.test.mjs checks every signature against contracts/abi.
export const signatures = {
  "portal": {
    "allow": ["function newLauncher(address launcherFactory, bytes data) payable returns (address launcher)"],
    "read": ["function SALT_LOCK_FEE() view returns (uint256)"]
  },
  "lens": {
    "read": [
      "function list(address launcherFactory, uint256 offset, uint256 limit) view returns (address[] launchers, uint256 total)",
      "function statuses(address[] launchers) view returns ((address launcher, address vault, address token, address pair, uint8 state, uint256 committed, uint256 accepted, uint256 minRaise, uint256 cap, uint64 saleDeadline, uint256 contributorCount, uint256 treasury, uint256 owedTeam, uint256 bookValue, uint256 salePriceBnb, uint256 spotBnb, uint256 lastTwapBnb, int256 premiumBps, uint256 redeemableSupply, uint256 lockedTeam, uint256 totalRevenue, uint256 tapPaid, uint256 totalRedeemed, uint256 tapUsdPer30d, uint256 tapCapPer30d, uint256 lastBnbUsd, bool disclosurePaused, uint256 exitStreak, uint256 exitStreakNeeded, uint64 roundEnd, uint64 cooldownEnd, uint64 roundsOpened, uint64 lastHeartbeat, uint256 heartbeatDeadline, bool abandonable, uint64 lastObservedAt, uint256 nextPokeAt, bool lastTrusted, bool lastStrict, bool lastAtlas, bool lastDeep, uint256 usdSalePrice, (uint256 amount, uint256 multiple, uint256 progress, uint256 window, bool unlocked, uint256 targetUsd)[] tranches, address teamWallet, uint256 agentId)[] out)",
      "function downside(address vault, address holder, uint256 tokens) view returns ((uint256 tokens, uint256 redeemNow, uint256 atBookGross, uint256 atBookNet, uint256 bookValue, uint256 floorBpsOfSale, uint256 spendPer30d, uint256 runwayDays, uint256 floorIn12MonthsBpsOfSale) d)",
      "function issuer(address vault) view returns ((address teamWallet, uint256 agentId, address identityRegistry, address reputationRegistry, bool agentBound, address agentOwner, string agentURI, uint256 outcomesFromThisVault, uint64 lastHeartbeat, uint256 heartbeatDeadline, uint256 reportsPosted) i)"
    ]
  },
  "launcherFactory": {
    "read": [
      "function profile() view returns ((uint32 minSaleDuration, uint32 maxSaleDuration, uint32 minExitStreak, uint32 maxExitStreak, uint32 minRoundLength, uint32 minCooldown, uint32 minHeartbeat, uint32 maxHeartbeat, uint32 minUnlockWindow, uint32 maxCliff, uint32 minPokeGap, uint32 maxStep, uint32 staleAfter, uint32 antiFarmerDuration, bool requireGraduation, uint32 launchRetryWindow))",
      "function profileName() view returns (string)",
      "function commissionReceiver() view returns (address)",
      "function checkTerms((string name, string symbol, string meta, bytes32 salt, uint256 totalSupply, uint16 saleBps, uint16 poolBps, uint16[] trancheBps, uint16[] trancheMultiple, uint256 minRaise, uint256 cap, uint32 saleDuration, uint16 buyTaxBps, uint16 sellTaxBps, uint32 taxDuration, address teamWallet, uint256 tapUsdPer30d, uint16 tapCapBps, uint32 cliff, uint32 unlockWindow, uint32 exitStreak, uint32 roundLength, uint32 cooldown, uint16 exitFeeBps, uint32 heartbeat, uint256 agentId, address reportRelayer) t) view",
      "function minRaiseFor(uint256 totalSupply, uint16 saleBps, uint16 poolBps) view returns (uint256 minRaise, uint256 minSeed, uint256 floorUsd, uint256 quotePriceUsd, bool graduation, uint256 marginBps)"
    ]
  },
  "launcher": {
    "resolver": "function launcherAt(uint256 i) view returns (address)",
    "allow": ["function contribute() payable", "function finalize()", "function claimRefund()"],
    "read": [
      "function terms() view returns ((string name, string symbol, string meta, bytes32 salt, uint256 totalSupply, uint16 saleBps, uint16 poolBps, uint16[] trancheBps, uint16[] trancheMultiple, uint256 minRaise, uint256 cap, uint32 saleDuration, uint16 buyTaxBps, uint16 sellTaxBps, uint32 taxDuration, address teamWallet, uint256 tapUsdPer30d, uint16 tapCapBps, uint32 cliff, uint32 unlockWindow, uint32 exitStreak, uint32 roundLength, uint32 cooldown, uint16 exitFeeBps, uint32 heartbeat, uint256 agentId, address reportRelayer))",
      "function contributions(address account) view returns (uint256 amount)",
      "function refundOf(address account) view returns (uint256)",
      "function allocationOf(address account) view returns (uint256)",
      "function previewCommit(address account, uint256 amount) view returns (uint256 keep, uint256 tokens, uint256 refund)",
      "function launchRetryUntil() view returns (uint256)",
      "function expectedToken() view returns (address)",
      "function saleAmount() view returns (uint256)",
      "function poolAmount() view returns (uint256)",
      "function refunded(address account) view returns (bool done)"
    ]
  },
  "vaultFactory": {
    "read": ["function launcherFactory() view returns (address)"]
  },
  "vault": {
    "resolver": "function predictVault(address token) view returns (address)",
    "allow": ["function claimTokens()", "function declareAbandoned()"],
    "read": [
      "function launcher() view returns (address)",
      "function claimableTokens(address account) view returns (uint256)",
      "function description() view returns (string)"
    ]
  },
  "taxToken": {
    "read": ["function totalSupply() view returns (uint256)"]
  },
  "identity": {
    "read": ["function ownerOf(uint256 agentId) view returns (address)"]
  }
} as const;

export const portalAbi = parseAbi([...signatures.portal.allow, ...signatures.portal.read]);
// Parsed as plain strings: abitype's type-level parser cannot read the nested tuple array of `statuses` (its runtime
// parser can), so the lens ABI is typed as Abi and its reads name their result types.
export const lensAbi: Abi = parseAbi(signatures.lens.read as readonly string[]);
export const launcherFactoryAbi = parseAbi(signatures.launcherFactory.read);
export const launcherAbi = parseAbi([...signatures.launcher.allow, ...signatures.launcher.read]);
export const vaultFactoryAbi = parseAbi(signatures.vaultFactory.read);
export const vaultAbi = parseAbi([...signatures.vault.allow, ...signatures.vault.read]);
export const taxTokenAbi = parseAbi(signatures.taxToken.read);
export const identityAbi = parseAbi(signatures.identity.read);

/** The launcher factory's creation event, decoded from the newLauncher receipt to find the new launcher. */
export const createdEventAbi = parseAbi([
  "event CovenantCreated(address indexed launcher, address indexed creator, address indexed teamWallet, uint256 agentId, bytes32 salt)",
]);

/** Custom errors of the launcher factory, the terms bounds, the launcher and the vault, to name a refusal. */
export const covenantErrorsAbi = parseAbi([
  "error AgentNotFound(uint256 agentId)",
  "error AgentNotOwnedByTeam(uint256 agentId, address owner, address teamWallet)",
  "error AgentRegistryMissing()",
  "error BadExit()",
  "error BadHeartbeat(uint256 got)",
  "error BadRaise(uint256 minRaise, uint256 cap)",
  "error BadRelayer()",
  "error BadSaleDuration(uint256 got)",
  "error BadSplit(uint256 saleBps, uint256 poolBps, uint256 teamBps)",
  "error BadSupply(uint256 supply)",
  "error BadTap()",
  "error BadTax()",
  "error BadTaxDuration(uint256 got)",
  "error BadTeamWallet()",
  "error BadText()",
  "error BadTranches()",
  "error BadUnlock()",
  "error InvalidData()",
  "error NameOrSymbolBlocked(string word)",
  "error NameScreenUnavailable()",
  "error PoolSeedBelowFlapFloor(uint256 seed, uint256 minSeed, uint256 minRaise, bool graduation)",
  "error QuoteNotEnabled()",
  "error InsufficientGas()",
  "error InvalidConfig()",
  "error LaunchInProgress()",
  "error NotRaising()",
  "error NothingToRefund()",
  "error RefundUnavailable()",
  "error SaleClosed()",
  "error SaleOpen()",
  "error ZeroContribution()",
  "error Ended()",
  "error NotAbandoned(uint256 deadline)",
  "error NotLive()",
  "error NothingToClaim()",
]);
