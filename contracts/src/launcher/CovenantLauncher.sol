// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";
import {LibString} from "solady/utils/LibString.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

import {IPortalTypes, IPortal} from "src/flap/IPortal.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {LauncherDescription, LauncherHelper} from "src/flap/LauncherHelper.sol";

import {Terms, Profile, State} from "src/vault/CovenantTypes.sol";
import {CovenantTermsLib} from "src/launcher/CovenantTermsLib.sol";
import {FlapChain} from "src/launcher/IFlapPreflight.sol";

/// @notice Local stand-in Portals name their token implementation (Flap's chains use `FlapChain.TAX_TOKEN_IMPL`).
interface ICommissionSource {
    function commissionReceiver() external view returns (address);
}

interface ITokenImplSource {
    function tokenImpl() external view returns (address);
}

interface ICovenantVaultFunding {
    function fundTreasury(address pool) external payable;
    function depositRevenue(bytes32 tag) external payable;
}

string constant COVENANT_TITLE_ZH = unicode"契约发射";
string constant COVENANT_TITLE_EN = "Covenant raise";
string constant COVENANT_SUMMARY_ZH =
    unicode"公开募资，设有最低额与上限，超额部分按比例退还。未达最低额时全额退款。募集资金的大部分存入金库：团队每月只能领取有上限的预算；团队代币只在价格达到倍数后解锁；价格连续三天低于每枚代币的金库价值时，任何持有人都可以按该价值赎回；团队或代理停止运作后金库向持有人开放。";
string constant COVENANT_SUMMARY_EN =
    "A capped public raise with pro rata refunds above the cap and full refunds below the minimum. Most of the raise sits in a vault under fixed rules: the team draws a capped monthly budget, team tokens unlock only at price multiples, any holder can redeem at treasury value per token once the price has been below it for three days, and the treasury opens to holders if the team or agent stops.";

/// @title CovenantLauncher
/// @notice The raise half of a covenant. Holds commitments, settles pro rata, launches once on Flap's Pool Launch
///         Portal, forwards the treasury to the paired vault and pays refunds.
///
///         Raise math (design doc, "The raise"):
///           Q = min(C, cap), q_i = floor(c_i * Q / C), a_i = floor(A * q_i / Q), refund_i = c_i - q_i.
///           Pool seed Q_pool = Q * P / A, so the pool opens at the sale price Q / A.
///           Treasury T0 = Q - Q_pool, less a dust buffer of one wei per contributor so that the floors in q_i can
///           never leave the refunds short. Once every refund has been claimed, anyone can sweep what is left of
///           the buffer into the vault treasury (`sweepDust`); refunds themselves stay claimable forever.
///         Below the minimum, or if the Portal call reverts for any reason, the state is FAILED and every
///         commitment refunds in full. A failed launch never traps funds: inside the retry window a launch that
///         ran out of gas reverts the call (a griefer cannot fail a healthy raise by starving it), and past the window
///         any failure, out of gas included, ends the raise FAILED once a call brings `FAIL_GAS_FLOOR` (Flap DoS
///         check D-1), so a Portal that burns all gas cannot keep the raise RAISING forever.
///         Commitments are not capped per account, by design: an oversubscribed raise settles pro rata and the
///         excess refunds. Refunds are pull payments (`claimRefund`), never pushed.
/// @dev Deployed by `CovenantLauncherFactory` as an ERC1967 beacon proxy. Upgrades: Flap's Guardian only, via the
///      factory's beacon. An upgrade replaces this contract's logic, so the BNB it holds for refunds is only as safe
///      as the Guardian (Flap's Pool Launch spec: the Guardian is the single upgrade authority).
contract CovenantLauncher is LauncherBase, Initializable, ReentrancyGuard {
    using SafeTransferLib for address;

    address public hub;
    address public creator;
    address public factory;
    address public vaultFactory;

    Terms internal _terms;
    Profile internal _profile;
    State internal _state;

    uint64 public saleDeadline;
    uint256 public saleAmount; // A
    uint256 public poolAmount; // P
    uint256 public teamAmount; // E

    uint256 public committed; // C
    uint256 public contributorCount;
    mapping(address account => uint256 amount) public contributions;
    mapping(address account => bool done) public refunded;

    uint256 public accepted; // Q (0 unless launched)
    uint256 public poolQuote; // Q_pool (0 unless launched)
    uint256 public treasuryForwarded; // T0

    /// @notice Gas `finalize` needs left before it tries the launch: well above what a Pool Launch costs (the whole
    ///         finalize measured 6.95M gas against Flap's live Portal on a BNB Chain fork, 5.5M on BNB testnet), so the
    ///         launch can never run out of gas and the try/catch only ever sees a real refusal. A launch that does run
    ///         out leaves at most 1/64 of this behind, under the `g / 8` test after the catch, so a starved call
    ///         reverts outright instead of failing the raise. A wallet's gas estimate does not see this check, so
    ///         every caller sets the gas limit explicitly: `FINALIZE_GAS_LIMIT`.
    uint256 public constant LAUNCH_GAS_FLOOR = 12_000_000;

    /// @notice The gas limit to send `finalize` with: 15,000,000, the most Flap's vault SDK and flap.sh send on BNB
    ///         Chain. A transaction with exactly this limit has about 14.65M left at the check (the beacon proxy keeps
    ///         1/64), 2.65M over the floor.
    ///         Only the gas used is paid. The app, the API and MCP (`gas` field), the keeper, the agents and the
    ///         scripts all send this limit; it is also in `description()` as `finalizeGasLimit`.
    uint256 public constant FINALIZE_GAS_LIMIT = 15_000_000;

    /// @notice Flap DoS check D-1. Past `launchRetryUntil()`, a `finalize` that still has this much gas at the check
    ///         ends the raise FAILED on any launch failure, out of gas included, so refunds always open. A launch costs
    ///         about 7.0M (7.57M in the worst case Flap built), and a call with 14M at the check gives the launch
    ///         63/64 of it, 13.78M: a launch that runs out there would have run out at any gas a wallet can send, so
    ///         the failure is real, not a griefer's choice. A `FINALIZE_GAS_LIMIT` transaction has about 14.65M at the
    ///         check (measured: the least call gas that fails the raise is about 14.31M of the 14.98M it brings).
    ///         Inside the window, and below this gas, a starved launch still reverts `InsufficientGas` and changes
    ///         nothing.
    uint256 public constant FAIL_GAS_FLOOR = 14_000_000;

    /// @dev The most revert data `finalize` copies from a failed launch: past this a hostile Portal's revert data
    ///      could cost more memory gas than the 1/64 a starved launch leaves for the catch (a return bomb).
    uint256 internal constant MAX_REASON = 256;

    /// @notice True only while the Portal launch call runs. The paired vault factory reads it.
    bool public launching;

    address public token;
    address public pool;
    address public vault;

    /// @notice How many contributors have claimed a refund. When it reaches `contributorCount`, nothing is owed.
    uint256 public refundsClaimed;
    /// @notice Buffer dust moved to the vault treasury by `sweepDust`.
    uint256 public dustSwept;

    uint256[28] private __gap;

    event Contributed(address indexed account, uint256 amount, uint256 total, uint256 committed);
    event Finalized(State state, uint256 committed, uint256 accepted, uint256 poolQuote, uint256 treasury);
    event Launched(address indexed token, address indexed pool, address indexed vault);
    event LaunchFailed(bytes reason);
    /// @notice The Portal refused the launch inside the retry window: the raise stays RAISING; retry `finalize`.
    event LaunchRefused(bytes reason, uint256 retryUntil);
    event Refunded(address indexed account, uint256 amount);
    event DustSwept(address indexed vault, uint256 amount);

    error InvalidConfig();
    error SaleClosed();
    error SaleOpen();
    error ZeroContribution();
    error LaunchInProgress();
    error NotRaising();
    error NotSelf();
    error InsufficientGas();
    error RefundUnavailable();
    error NothingToRefund();
    error WrongVault(address vault, address factory);
    error RefundsOutstanding(uint256 claimed, uint256 contributors);
    error NothingToSweep();
    error NotLaunched();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Called once by the factory. Stores the terms and locks the salt from this address, because Flap
    ///         requires the locker to be the Launcher. `msg.value` must be exactly `SALT_LOCK_FEE`.
    /// @param hub_ Flap's Portal
    /// @param creator_ the account that called `Portal.newLauncher`
    /// @param vaultFactory_ the paired CovenantVaultFactory
    /// @param t the covenant's terms (units in `Terms`)
    /// @param p the factory's profile
    function initialize(address hub_, address creator_, address vaultFactory_, Terms calldata t, Profile calldata p)
        external
        payable
        initializer
    {
        if (hub_ == address(0) || creator_ == address(0) || vaultFactory_ == address(0)) revert InvalidConfig();
        hub = hub_;
        creator = creator_;
        factory = msg.sender;
        vaultFactory = vaultFactory_;
        _terms = t;
        _profile = p;
        _state = State.RAISING;
        saleDeadline = uint64(block.timestamp + t.saleDuration);

        CovenantTermsLib.Split memory s = CovenantTermsLib.split(t);
        saleAmount = s.sale;
        poolAmount = s.pool;
        teamAmount = s.team;

        uint256 fee = IPortal(hub_).SALT_LOCK_FEE();
        if (msg.value != fee) revert InvalidConfig();
        IPortal(hub_).lockSalt{value: fee}(t.salt, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Views
    // ─────────────────────────────────────────────────────────────────────────

    function terms() external view returns (Terms memory) {
        return _terms;
    }

    function profile() external view returns (Profile memory) {
        return _profile;
    }

    /// @notice The minimum raise, BNB in wei (also in `terms()`; flat for Flap's UI).
    function minRaise() external view returns (uint256) {
        return _terms.minRaise;
    }

    /// @notice The raise cap, BNB in wei (also in `terms()`; flat for Flap's UI).
    function cap() external view returns (uint256) {
        return _terms.cap;
    }

    /// @notice The token address this launch produces, known before the launch: the Portal deploys Flap's tax token
    ///         as an EIP-1167 clone of its implementation with the salt this launcher locked. Equal to `token` once
    ///         launched (fork-tested against the live Portal on both chains). Zero on a local chain whose stand-in
    ///         Portal does not name its implementation.
    /// @return the token address, ending in 7777
    function expectedToken() external view returns (address) {
        address impl = FlapChain.taxTokenImpl();
        if (impl == address(0)) {
            try ITokenImplSource(hub).tokenImpl() returns (address i) {
                impl = i;
            } catch {
                return address(0);
            }
        }
        return Clones.predictDeterministicAddress(impl, _terms.salt, hub);
    }

    /// @notice RAISING, FAILED or ACTIVE (launched). After launch the vault carries the covenant's state.
    function state() external view returns (State) {
        return _state;
    }

    function launched() external view returns (bool) {
        return _state == State.ACTIVE;
    }

    function version() external pure virtual returns (string memory) {
        return "1.0.0";
    }

    /// @notice q_i: the part of `account`'s commitment the sale kept.
    /// @param account the contributor
    /// @return q_i, BNB in wei kept in the sale (0 unless launched)
    function acceptedOf(address account) public view returns (uint256) {
        if (_state != State.ACTIVE) return 0;
        return contributions[account] * accepted / committed;
    }

    /// @notice a_i: the sale tokens `account` can claim from the vault.
    /// @param account the contributor
    /// @return a_i, sale tokens (18 decimals) claimable from the vault (0 unless launched)
    function allocationOf(address account) public view returns (uint256) {
        if (_state != State.ACTIVE) return 0;
        return saleAmount * acceptedOf(account) / accepted;
    }

    /// @notice What `account` can take back right now (0 once taken).
    /// @param account the contributor
    /// @return BNB in wei `claimRefund` pays now (0 once taken or while RAISING)
    function refundOf(address account) public view returns (uint256) {
        uint256 c = contributions[account];
        if (c == 0 || refunded[account]) return 0;
        if (_state == State.FAILED) return c;
        if (_state == State.ACTIVE) return c - acceptedOf(account);
        return 0;
    }

    /// @notice What a commitment of `amount` more from `account` would keep and receive if the sale closed now.
    /// @param account the contributor
    /// @param amount extra BNB in wei it would commit
    /// @return keep BNB in wei it would keep if the sale closed now
    /// @return tokens sale tokens (18 decimals) it would receive
    /// @return refund BNB in wei it would get back
    function previewCommit(address account, uint256 amount)
        external
        view
        returns (uint256 keep, uint256 tokens, uint256 refund)
    {
        uint256 c = contributions[account] + amount;
        uint256 total = committed + amount;
        if (total == 0) return (0, 0, 0);
        uint256 q = total < _terms.cap ? total : _terms.cap;
        keep = c * q / total;
        tokens = saleAmount * keep / q;
        refund = c - keep;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Raise
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Commit BNB while the sale is open. Commitments are not capped; the raise can be oversubscribed.
    /// @dev `msg.value` is the commitment, in wei; at least 1 wei. Reverts after `saleDeadline`.
    function contribute() external payable {
        if (launching) revert LaunchInProgress();
        if (_state != State.RAISING || block.timestamp >= saleDeadline) revert SaleClosed();
        if (msg.value == 0) revert ZeroContribution();
        uint256 c = contributions[msg.sender];
        if (c == 0) ++contributorCount;
        c += msg.value;
        contributions[msg.sender] = c;
        committed += msg.value;
        emit Contributed(msg.sender, msg.value, c, committed);
    }

    /// @notice Anyone, after the deadline. Below the minimum: FAILED. Otherwise settles, launches through the
    ///         Portal and forwards the treasury to the vault in one transaction. If the Portal refuses the launch,
    ///         the raise stays RAISING until `saleDeadline + launchRetryWindow` (L-5: a transient refusal, such as a
    ///         factory Flap has not enabled yet, must not fail it for good) and anyone may retry; a refusal after
    ///         that window ends in FAILED and every commitment refunds in full. Past the window that includes a launch
    ///         that ran out of gas, when the call brought `FAIL_GAS_FLOOR` (D-1). Send with `FINALIZE_GAS_LIMIT` (15M).
    function finalize() external nonReentrant {
        if (_state != State.RAISING) revert NotRaising();
        if (block.timestamp < saleDeadline) revert SaleOpen();

        uint256 c = committed;
        if (c < _terms.minRaise) {
            _state = State.FAILED;
            emit Finalized(State.FAILED, c, 0, 0, 0);
            return;
        }

        uint256 q = c < _terms.cap ? c : _terms.cap;
        uint256 qPool = q * poolAmount / saleAmount;
        uint256 rest = q - qPool;
        // Oversubscribed: each floor in q_i can lose < 1 wei, so keep one wei per contributor back for refunds.
        uint256 buffer = c > q ? contributorCount : 0;
        if (buffer > rest) buffer = rest;
        uint256 treasury = rest - buffer;

        accepted = q;
        poolQuote = qPool;
        launching = true;

        // Enough gas for the whole launch, so the catch below only ever sees a real refusal by the Portal.
        uint256 g = gasleft();
        if (g < LAUNCH_GAS_FLOOR) revert InsufficientGas();
        try this.launchAndFund(treasury) returns (address t, address pl, address v) {
            token = t;
            pool = pl;
            vault = v;
            treasuryForwarded = treasury;
            _state = State.ACTIVE;
            emit Launched(t, pl, v);
        } catch {
            // The revert data, at most MAX_REASON bytes, so a return bomb cannot starve this block.
            bytes memory reason;
            assembly ("memory-safe") {
                let n := returndatasize()
                if gt(n, MAX_REASON) { n := MAX_REASON }
                reason := mload(0x40)
                mstore(reason, n)
                returndatacopy(add(reason, 0x20), 0, n)
                mstore(0x40, add(add(reason, 0x20), and(add(n, 31), not(31))))
            }
            uint256 retryUntil = uint256(saleDeadline) + _profile.launchRetryWindow;
            bool expired = block.timestamp >= retryUntil;
            // A launch that ran out of gas must not be mistaken for one the Portal refused: an attacker could
            // otherwise pick a gas limit that fails a healthy raise. A starved launch leaves only the 1/64 shares
            // each nested frame keeps back; a refusal leaves most of `g`, which is several times the launch cost.
            // D-1: past the retry window, a call that brought FAIL_GAS_FLOOR gave the launch about twice what it
            // costs, so even an out-of-gas failure is final there and the raise fails with refunds open.
            if (gasleft() < g / 8 && !(expired && g >= FAIL_GAS_FLOOR)) revert InsufficientGas();
            accepted = 0;
            poolQuote = 0;
            if (!expired) {
                launching = false;
                emit LaunchRefused(reason, retryUntil);
                return;
            }
            _state = State.FAILED;
            emit LaunchFailed(reason);
        }
        launching = false;
        emit Finalized(_state, c, accepted, poolQuote, treasuryForwarded);
    }

    /// @notice Until when a refused launch can be retried (sale deadline + the profile's retry window), seconds.
    /// @return unix seconds
    function launchRetryUntil() external view returns (uint256) {
        return uint256(saleDeadline) + _profile.launchRetryWindow;
    }

    /// @dev External so `finalize` can wrap launch and funding in one try/catch: if either reverts, both unwind.
    /// @param treasury BNB in wei forwarded to the vault after the launch
    /// @return t the launched token
    /// @return pl the PancakeSwap V2 pool
    /// @return v the covenant vault
    function launchAndFund(uint256 treasury) external returns (address t, address pl, address v) {
        if (msg.sender != address(this)) revert NotSelf();
        IPortalTypes.CreateTaxTokenParams memory p = _buildParams();
        Distribution memory dist = Distribution({
            target: DistributionTarget.VAULT,
            strategy: address(0),
            amount: uint128(saleAmount + teamAmount),
            configData: ""
        });
        IPortalTypes.CreatorBuyParams memory noBuy;
        (t, pl) = IPortal(hub).launchTaxTokenV2{value: poolQuote}(p, dist, noBuy);
        address vf;
        (v, vf) = IPortal(hub).getLaunchVault(t);
        if (v == address(0) || vf != vaultFactory) revert WrongVault(v, vf);
        ICovenantVaultFunding(v).fundTreasury{value: treasury}(pl);
    }

    /// @notice Full commitment back if FAILED; the unaccepted part if launched. Pull payment, once.
    function claimRefund() external nonReentrant {
        if (_state == State.RAISING) revert RefundUnavailable();
        uint256 amount = refundOf(msg.sender);
        if (amount == 0) revert NothingToRefund();
        refunded[msg.sender] = true;
        ++refundsClaimed;
        msg.sender.safeTransferETH(amount);
        emit Refunded(msg.sender, amount);
    }

    /// @notice What `sweepDust` would move now: the launcher's balance once nothing is owed to any contributor,
    ///         else 0. Nothing is owed when the raise was not oversubscribed (every refund is 0) or when every
    ///         contributor has claimed (oversubscribed, every refund is at least 1 wei, so every contributor claims).
    /// @return BNB in wei `sweepDust` would move now
    function sweepable() public view returns (uint256) {
        if (_state != State.ACTIVE) return 0;
        if (committed > accepted && refundsClaimed < contributorCount) return 0;
        return address(this).balance;
    }

    /// @notice Anyone, after launch: move the leftover rounding buffer (at most one wei per contributor) into the
    ///         vault treasury, where it raises book value. Only once every refund is out, so it never touches one.
    function sweepDust() external nonReentrant {
        if (_state != State.ACTIVE) revert NotLaunched();
        if (committed > accepted && refundsClaimed < contributorCount) {
            revert RefundsOutstanding(refundsClaimed, contributorCount);
        }
        uint256 amount = address(this).balance;
        if (amount == 0) revert NothingToSweep();
        dustSwept += amount;
        ICovenantVaultFunding(vault).depositRevenue{value: amount}("launcher-dust");
        emit DustSwept(vault, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Launch parameters
    // ─────────────────────────────────────────────────────────────────────────

    function _buildParams() internal view returns (IPortalTypes.CreateTaxTokenParams memory p) {
        Terms storage t = _terms;
        p.name = t.name;
        p.symbol = t.symbol;
        p.meta = t.meta;
        p.totalSupply = t.totalSupply;
        p.salt = t.salt;
        p.quoteToken = address(0);
        p.dexId = 0;
        p.poolQuote = poolQuote;
        p.poolToken = poolAmount;
        p.buyTaxRate = t.buyTaxBps;
        p.sellTaxRate = t.sellTaxBps;
        p.taxDuration = t.taxDuration;
        p.antiFarmerDuration = _profile.antiFarmerDuration;
        p.feeConfigs = new IPortalTypes.FeeConfig[](1);
        // The single fee slot: VAULT at 10000 bps, vaultData = abi.encode(launcher).
        p.feeConfigs[0] = IPortalTypes.FeeConfig({
            feeType: IPortalTypes.FeeSlotType.VAULT,
            bps: 10_000,
            configData: abi.encode(
                IPortalTypes.FeeConfigVault({vaultFactory: vaultFactory, vaultData: abi.encode(address(this))})
            )
        });
        p.exemptAddrs = new address[](0);
        // The platform commission named by this launcher's factory (zero = none); Flap pays it from the tax.
        p.commissionReceiver = ICommissionSource(factory).commissionReceiver();
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Display
    // ─────────────────────────────────────────────────────────────────────────

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _description() internal view override returns (LauncherDescription memory d) {
        d.name = _terms.name;
        d.symbol = _terms.symbol;
        d.quoteToken = address(0);
        d.targetRaise = _terms.cap;
        d.poolTokenRatio = uint256(_terms.poolBps) * 1e18 / 10_000;
        d.titleZh = COVENANT_TITLE_ZH;
        d.titleEn = COVENANT_TITLE_EN;
        d.summaryZh = COVENANT_SUMMARY_ZH;
        d.summaryEn = COVENANT_SUMMARY_EN;
    }

    /// @notice Flap's v1 JSON with covenant keys appended (consumers ignore unknown keys). Under 4 KB: name and
    ///         symbol are capped at 64 and 16 bytes by the factory.
    function description() external view override returns (string memory) {
        bytes memory base = bytes(LauncherHelper.toJson(_description()));
        assembly ("memory-safe") {
            mstore(base, sub(mload(base), 1)) // drop the closing brace
        }
        Terms storage t = _terms;
        string memory a = string.concat(
            ',"covenant":"1","minRaise":"',
            LibString.toString(t.minRaise),
            '","cap":"',
            LibString.toString(t.cap),
            '","saleDeadline":"',
            LibString.toString(saleDeadline),
            '","saleBps":"',
            LibString.toString(t.saleBps),
            '","teamWallet":"',
            LibString.toHexString(t.teamWallet)
        );
        string memory b = string.concat(
            '","agentId":"',
            LibString.toString(t.agentId),
            '","tapUsdPer30d":"',
            LibString.toString(t.tapUsdPer30d),
            '","tapCapBps":"',
            LibString.toString(t.tapCapBps),
            '","exitStreak":"',
            LibString.toString(t.exitStreak),
            '","exitFeeBps":"',
            LibString.toString(t.exitFeeBps),
            '","heartbeat":"',
            LibString.toString(t.heartbeat),
            '","finalizeGasLimit":"',
            LibString.toString(FINALIZE_GAS_LIMIT),
            '"}'
        );
        return string.concat(string(base), a, b);
    }
}
