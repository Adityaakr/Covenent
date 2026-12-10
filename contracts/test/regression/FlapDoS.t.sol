// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CovenantTestBase} from "test/utils/CovenantTestBase.sol";
import {Terms, State} from "src/vault/CovenantTypes.sol";
import {CovenantLauncher} from "src/launcher/CovenantLauncher.sol";
import {CovenantVault} from "src/vault/CovenantVault.sol";
import {CovenantLens} from "src/lens/CovenantLens.sol";
import {ITokenDock} from "src/flap/ILaunchVaultSpec.sol";

/// @notice Flap's D-1 scenario: the Portal's code replaced by one that burns all the gas it is given.
contract GasBurnerPortal {
    fallback() external payable {
        assembly {
            for {} 1 {} {}
        }
    }
}

/// @notice A hostile Portal that burns gas down to `keep`, then reverts with `size` bytes of revert data (a return
///         bomb aimed at the catch block that a starved launch leaves only 1/64 of the gas).
contract ReturnBombPortal {
    uint256 internal immutable keep;
    uint256 internal immutable size;

    constructor(uint256 keep_, uint256 size_) {
        keep = keep_;
        size = size_;
    }

    fallback() external payable {
        uint256 k = keep;
        uint256 n = size;
        assembly {
            for {} gt(gas(), k) {} {}
            revert(0, n)
        }
    }
}

/// @notice An identity registry that answers every call with one stray byte (malformed for any return type).
contract GarbageRegistry {
    fallback() external payable {
        assembly {
            mstore(0, 0x0100000000000000000000000000000000000000000000000000000000000000)
            return(0, 1)
        }
    }
}

/// @notice Flap's OOG/DoS check (1 Dec 2026, against bundle c1ce401), findings D-1, D-2 and D-3: each one's scenario,
///         now ending the way Flap asked, plus the boundaries that must not move.
contract FlapDoSTest is CovenantTestBase {
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint256 internal constant INTRINSIC = 21_064; // a plain finalize() transaction's intrinsic gas
    bytes32 internal constant LAUNCH_FAILED = keccak256("LaunchFailed(bytes)");

    // ═════════════════════════════════════════════════════════════════════
    // D-1: a launch that runs out of gas can no longer keep a raise RAISING forever
    // ═════════════════════════════════════════════════════════════════════

    function _raisedThenPortalBurnsAllGas(bytes32 seed) internal returns (CovenantLauncher l) {
        l = _create(prod, _terms(seed));
        _raiseOversubscribed(l);
        vm.warp(l.saleDeadline());
        vm.etch(address(portal), address(new GasBurnerPortal()).code);
    }

    /// @dev Flap's D-1 PoC reversed. Inside the retry window a 15M finalize still reverts `InsufficientGas` (the raise
    ///      waits for a retry); past the window the same 15M transaction ends the raise FAILED and refunds open, also
    ///      30 days later and at Flap's 30M and 70M.
    function test_D1_aPortalThatBurnsAllGas_failsTheRaiseAfterTheWindow_andRefundsOpen() public {
        CovenantLauncher l = _raisedThenPortalBurnsAllGas("d1-burn");
        uint256 full = l.FINALIZE_GAS_LIMIT() - INTRINSIC;

        vm.prank(keeper);
        vm.expectRevert(CovenantLauncher.InsufficientGas.selector);
        l.finalize{gas: full}();
        assertEq(uint8(l.state()), uint8(State.RAISING), "inside the window: still retryable");

        vm.warp(l.launchRetryUntil() + 30 days);
        uint256[3] memory gas_ = [full, 30_000_000, 70_000_000];
        for (uint256 i; i < gas_.length; ++i) {
            uint256 snap = vm.snapshot();
            vm.recordLogs();
            vm.prank(keeper);
            l.finalize{gas: gas_[i]}();
            assertEq(uint8(l.state()), uint8(State.FAILED), "past the window: FAILED");
            assertEq(l.accepted(), 0);
            assertFalse(l.launching());
            assertTrue(_sawLaunchFailed(vm.getRecordedLogs(), address(l)), "LaunchFailed emitted");
            vm.revertTo(snap);
        }

        vm.prank(keeper);
        l.finalize{gas: full}();
        address[4] memory who = [alice, bob, carol, whale];
        uint256 total;
        for (uint256 i; i < 4; ++i) {
            uint256 c = l.contributions(who[i]);
            assertEq(l.refundOf(who[i]), c, "full refund");
            uint256 before = who[i].balance;
            vm.prank(who[i]);
            l.claimRefund();
            assertEq(who[i].balance - before, c);
            total += c;
        }
        assertEq(total, l.committed());
        assertEq(address(l).balance, 0, "every wei refunded");
    }

    /// @dev The boundary that must not move: past the window, a call that brings less than `FAIL_GAS_FLOOR` cannot turn
    ///      an out-of-gas launch into FAILED; one wei of gas more at the check and it does.
    function test_D1_belowTheFailFloor_aStarvedCallStillCannotFailTheRaise() public {
        CovenantLauncher l = _raisedThenPortalBurnsAllGas("d1-floor");
        vm.warp(l.launchRetryUntil());
        assertEq(l.FAIL_GAS_FLOOR(), 14_000_000);
        // From the launch floor up to just under the fail floor at the check (finalize spends some gas before it).
        for (uint256 g = l.LAUNCH_GAS_FLOOR(); g < l.FAIL_GAS_FLOOR(); g += 250_000) {
            vm.prank(keeper);
            vm.expectRevert(CovenantLauncher.InsufficientGas.selector);
            l.finalize{gas: g}();
            assertEq(uint8(l.state()), uint8(State.RAISING), "a starved call changed nothing");
        }
        uint256 lo = _minGasThatFails(l);
        emit log_named_uint("least call gas that fails the raise past the window", lo);
        assertGt(lo, l.FAIL_GAS_FLOOR(), "the check sees less than the call brings");
        // The beacon proxy keeps 1/64 and finalize spends ~90k before the check: a 15M transaction (14.98M of call
        // gas) arrives with about 14.65M, 650k over the floor.
        assertLt(lo + 500_000, l.FINALIZE_GAS_LIMIT() - INTRINSIC, "a 15M transaction clears it with room");
    }

    /// @dev Binary search for the least call gas that ends the raise FAILED (each probe from the same state).
    function _minGasThatFails(CovenantLauncher l) internal returns (uint256 lo) {
        uint256 a = l.FAIL_GAS_FLOOR() - 200_000;
        uint256 b = l.FINALIZE_GAS_LIMIT();
        while (b - a > 1) {
            uint256 m = (a + b) / 2;
            uint256 snap = vm.snapshot();
            vm.prank(keeper);
            (bool ok,) = address(l).call{gas: m}(abi.encodeCall(CovenantLauncher.finalize, ()));
            bool failed = ok && l.state() == State.FAILED;
            vm.revertTo(snap);
            if (failed) b = m;
            else a = m;
        }
        return b;
    }

    /// @dev Inside the window nothing changed: at any gas, a starved launch reverts and a healthy one launches.
    function test_D1_insideTheWindow_noGasChoiceFailsAHealthyRaise() public {
        CovenantLauncher l = _create(prod, _terms("d1-healthy-in"));
        _raiseOversubscribed(l);
        vm.warp(l.saleDeadline());
        _sweepNeverFails(l);
    }

    /// @dev Past the window the same holds for a Portal that works: no gas choice ends a healthy raise FAILED.
    function test_D1_afterTheWindow_noGasChoiceFailsAHealthyRaise() public {
        CovenantLauncher l = _create(prod, _terms("d1-healthy-out"));
        _raiseOversubscribed(l);
        vm.warp(l.launchRetryUntil() + 1);
        _sweepNeverFails(l);
    }

    function _sweepNeverFails(CovenantLauncher l) internal {
        for (uint256 g = 200_000; g <= 30_000_000; g += 300_000) {
            vm.prank(keeper);
            (bool ok,) = address(l).call{gas: g}(abi.encodeCall(CovenantLauncher.finalize, ()));
            assertTrue(l.state() != State.FAILED, "a healthy raise never fails on gas");
            if (ok) {
                assertEq(uint8(l.state()), uint8(State.ACTIVE), "a call with enough gas launches");
                return;
            }
        }
        revert("never launched");
    }

    /// @dev A Portal that answers a starved launch with up to 256 KB of revert data cannot starve the catch block:
    ///      the launcher keeps at most 256 bytes of it, so the raise still ends FAILED past the window.
    function test_D1_aReturnBombCannotKeepTheRaiseOpen() public {
        uint256[4] memory sizes = [uint256(4_096), 32_768, 131_072, 262_144];
        for (uint256 i; i < sizes.length; ++i) {
            CovenantLauncher l = _create(prod, _terms(bytes32(uint256(keccak256("d1-bomb")) + i)));
            _raiseOversubscribed(l);
            uint256 words = (sizes[i] + 31) / 32;
            uint256 memCost = 3 * words + words * words / 512;
            bytes memory code = address(new ReturnBombPortal(memCost + 40_000, sizes[i])).code;
            bytes memory real = address(portal).code;
            vm.etch(address(portal), code);
            vm.warp(l.launchRetryUntil());
            vm.recordLogs();
            vm.prank(keeper);
            l.finalize{gas: l.FINALIZE_GAS_LIMIT() - INTRINSIC}();
            assertEq(uint8(l.state()), uint8(State.FAILED), "FAILED despite the bomb");
            bytes memory reason = _launchFailedReason(vm.getRecordedLogs(), address(l));
            assertLe(reason.length, 256, "at most 256 bytes kept");
            vm.etch(address(portal), real);
        }
    }

    function _sawLaunchFailed(Vm.Log[] memory logs, address l) internal pure returns (bool) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == l && logs[i].topics[0] == LAUNCH_FAILED) return true;
        }
        return false;
    }

    function _launchFailedReason(Vm.Log[] memory logs, address l) internal pure returns (bytes memory) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == l && logs[i].topics[0] == LAUNCH_FAILED) return abi.decode(logs[i].data, (bytes));
        }
        revert("LaunchFailed not found");
    }

    // ═════════════════════════════════════════════════════════════════════
    // D-2: no Token Dock call stands between holders and the exit
    // ═════════════════════════════════════════════════════════════════════

    function _liveClaimed(bytes32 seed) internal returns (CovenantLauncher l, CovenantVault v, IERC20 token) {
        (l, v, token) = _launchDefault(seed);
        _claimAll(l, v);
        _poke(v, BNB_USD);
    }

    /// @dev Flap's D-2: the Token Dock refuses every withdrawal. Abandonment still ends the covenant, holders redeem
    ///      at book, and the forfeited tranches burn once the dock works again, with R and book value unchanged.
    function test_D2_aRefusingTokenDock_doesNotBlockAbandonmentOrRedemption() public {
        (, CovenantVault v, IERC20 token) = _liveClaimed("d2-abandon");
        vm.warp(v.heartbeatDeadline() + 1);
        vm.mockCallRevert(chain.dockRouter, abi.encodeWithSelector(ITokenDock.withdraw.selector), bytes("dock paused"));

        uint256 r = v.redeemableSupply();
        vm.prank(stranger);
        v.declareAbandoned();
        assertEq(uint8(v.state()), uint8(State.WIND_DOWN), "the switch held");
        assertEq(v.lockedTeam(), 250_000_000 ether, "forfeited tranches stay out of R");
        assertEq(v.redeemableSupply(), r);

        _redeemAll(v, token, alice);

        vm.expectRevert(bytes("dock paused"));
        v.burnLockedTeam();
        vm.clearMockedCalls();
        uint256 r2 = v.redeemableSupply();
        uint256 b2 = v.bookValue();
        uint256 dead = token.balanceOf(DEAD);
        vm.prank(stranger);
        v.burnLockedTeam();
        assertEq(token.balanceOf(DEAD) - dead, 250_000_000 ether, "burned once the dock answers");
        assertEq(v.lockedTeam(), 0);
        assertEq(v.redeemableSupply(), r2, "R unchanged by the burn");
        assertEq(v.bookValue(), b2, "book value unchanged by the burn");
    }

    /// @dev The same for a team wind-down and for a wind-down past the heartbeat (an abandonment by another door).
    function test_D2_aRefusingTokenDock_doesNotBlockAWindDown() public {
        (, CovenantVault v, IERC20 token) = _liveClaimed("d2-wind");
        vm.mockCallRevert(chain.dockRouter, abi.encodeWithSelector(ITokenDock.withdraw.selector), bytes("dock paused"));
        vm.prank(team);
        v.windDown();
        assertEq(uint8(v.state()), uint8(State.WIND_DOWN));
        assertEq(v.windDownCause(), 1);
        _redeemAll(v, token, bob);
        vm.clearMockedCalls();

        (, CovenantVault v2, IERC20 token2) = _liveClaimed("d2-wind-late");
        vm.mockCallRevert(chain.dockRouter, abi.encodeWithSelector(ITokenDock.withdraw.selector), bytes("dock paused"));
        vm.warp(v2.heartbeatDeadline() + 1);
        vm.prank(team);
        v2.windDown();
        assertEq(v2.windDownCause(), 3, "past the heartbeat it is an abandonment");
        _redeemAll(v2, token2, carol);
    }

    /// @dev `burnLockedTeam` is the only way the forfeited tranches leave, and only after wind-down.
    function test_D2_burnLockedTeam_onlyAfterWindDown() public {
        (, CovenantVault v,) = _liveClaimed("d2-gate");
        vm.expectRevert(CovenantVault.NothingToClaim.selector);
        v.burnLockedTeam();
        vm.prank(team);
        v.windDown();
        v.burnLockedTeam();
        vm.expectRevert(CovenantVault.NothingToClaim.selector);
        v.burnLockedTeam();
    }

    function _redeemAll(CovenantVault v, IERC20 token, address who) internal {
        uint256 bal = token.balanceOf(who);
        uint256 b = v.bookValue();
        uint256 before = who.balance;
        vm.startPrank(who);
        token.approve(address(v), bal);
        uint256 out = v.redeem(bal, 0);
        vm.stopPrank();
        assertGt(out, 0, "the holder exited");
        assertEq(out, bal * b / 1e18, "at book, no fee");
        assertEq(who.balance - before, out);
    }

    // ═════════════════════════════════════════════════════════════════════
    // D-3: a vault the agent made its own operator is flagged, and its refused records counted
    // ═════════════════════════════════════════════════════════════════════

    function _agentVault(bytes32 seed) internal returns (CovenantVault va, uint256 id) {
        vm.prank(team);
        id = identity.register("ipfs://issuer-agent.json");
        Terms memory t = _terms(seed);
        t.agentId = id;
        CovenantLauncher la = _create(prod, t);
        _raiseOversubscribed(la);
        _finalize(la);
        va = CovenantVault(payable(la.vault()));
        _poke(va, BNB_USD);
    }

    /// @dev Flap's D-3: the team approves the vault as an operator of its agent. The registry then refuses the
    ///      abandonment record ("Self-feedback not allowed"); the switch still holds, the Lens flags the vault and
    ///      counts the refused record, and the vault's own description warns.
    function test_D3_anOperatorApprovedVault_isFlagged_andItsRefusedRecordCounted() public {
        (CovenantVault va, uint256 id) = _agentVault("d3-operator");
        CovenantLens.AgentRecord memory r0 = lens.agentRecord(address(va));
        assertFalse(r0.vaultIsOperator);
        assertFalse(_has(va.description(), "WARNING"), "no warning while the record works");

        vm.prank(team);
        identity.setApprovalForAll(address(va), true);
        CovenantLens.AgentRecord memory r1 = lens.agentRecord(address(va));
        assertTrue(r1.vaultIsOperator, "flagged");
        assertEq(r1.agentId, id);
        string memory d = va.description();
        emit log_string(d);
        assertTrue(_has(d, "WARNING: the team has made this vault an operator of ERC-8004 agent #"), "disclosed");

        vm.warp(va.heartbeatDeadline() + 1);
        vm.recordLogs();
        vm.prank(stranger);
        va.declareAbandoned();
        assertEq(uint8(va.state()), uint8(State.WIND_DOWN), "the rule held");
        assertFalse(_outcomeOk(vm.getRecordedLogs()), "the registry refused the record");
        assertEq(reputation.getLastIndex(id, address(va)), 0, "nothing on the agent's record");

        CovenantLens.AgentRecord memory r2 = lens.agentRecord(address(va));
        assertEq(r2.attempted, 1);
        assertEq(r2.recorded, 0);
        assertEq(r2.refused, 1, "the refused record is counted");
    }

    /// @dev A single-agent approval (`approve`) is an operator too; revoking it clears the flag.
    function test_D3_aSingleAgentApproval_isFlaggedToo_andRevokingClearsIt() public {
        (CovenantVault va, uint256 id) = _agentVault("d3-approve");
        vm.prank(team);
        identity.approve(address(va), id);
        assertTrue(lens.agentRecord(address(va)).vaultIsOperator);
        vm.prank(team);
        identity.approve(address(0), id);
        assertFalse(lens.agentRecord(address(va)).vaultIsOperator);
        vm.prank(team);
        va.windDown();
        CovenantLens.AgentRecord memory r = lens.agentRecord(address(va));
        assertEq(r.attempted, 1);
        assertEq(r.recorded, 1);
        assertEq(r.refused, 0, "recorded once the approval is gone");
    }

    /// @dev The flag is read defensively: a registry that reverts or answers malformed data never breaks the vault's
    ///      description or the Lens; it just reads as "not an operator".
    function test_D3_aRegistryThatAnswersBadly_neverBreaksTheDescriptionOrTheLens() public {
        (CovenantVault va,) = _agentVault("d3-garbage");
        vm.etch(chain.identity, address(new GarbageRegistry()).code);
        assertFalse(_has(va.description(), "WARNING"));
        assertFalse(lens.agentRecord(address(va)).vaultIsOperator);
        vm.etch(chain.identity, address(new GasBurnerPortal()).code); // reverts by running out of gas
        assertFalse(_has(va.description(), "WARNING"));
        assertFalse(lens.agentRecord(address(va)).vaultIsOperator);
    }

    /// @dev D-2 in the disclosure: after wind-down the description says the tranches are forfeited until burned.
    function test_D2_theDescriptionSaysForfeitedUntilBurned() public {
        (, CovenantVault v,) = _liveClaimed("d2-text");
        vm.prank(team);
        v.windDown();
        assertTrue(
            _has(
                v.description(),
                "Team tokens: 250000000 forfeited, out of the redeemable supply until anyone burns them (burnLockedTeam)"
            )
        );
        v.burnLockedTeam();
        assertTrue(_has(v.description(), "Team tokens: none left locked."));
    }

    /// @dev A human team (agent id 0) has nothing to flag.
    function test_D3_aHumanTeam_hasNoAgentRecord() public {
        (, CovenantVault v,) = _launchDefault("d3-human");
        CovenantLens.AgentRecord memory r = lens.agentRecord(address(v));
        assertEq(r.agentId, 0);
        assertFalse(r.vaultIsOperator);
        assertEq(r.attempted, 0);
    }

    function _outcomeOk(Vm.Log[] memory logs) internal pure returns (bool ok) {
        for (uint256 k; k < logs.length; ++k) {
            if (logs[k].topics[0] == CovenantVault.OutcomeRecorded.selector) {
                (,, ok) = abi.decode(logs[k].data, (int128, string, bool));
                return ok;
            }
        }
        revert("OutcomeRecorded not found");
    }

    function _has(string memory haystack, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(haystack);
        bytes memory n = bytes(needle);
        if (n.length > h.length) return false;
        for (uint256 i; i + n.length <= h.length; ++i) {
            bool m = true;
            for (uint256 j; j < n.length; ++j) {
                if (h[i + j] != n[j]) {
                    m = false;
                    break;
                }
            }
            if (m) return true;
        }
        return false;
    }
}
