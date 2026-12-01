// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

import {CovenantLiteVault} from "src/openfour/CovenantLiteVault.sol";
import {ForwardVault} from "src/vendor/openfour/taxvault/vaults/ForwardVault.sol";

interface IForwardVaultLike {
    function initialize(address, address, address, address[] calldata, bytes calldata) external;
    function clonedVault() external view returns (address);
}

/// @notice The Four.meme path: CovenantLiteVault behind Four.meme's live ForwardVault implementation on BNB Chain.
///         Kept apart from the Flap fork suite (Covenant.BSC.fork.t.sol) so that suite builds without the Lite vault.
///         Needs BSC_RPC_URL; skipped without it.
contract LiteVaultBSCForkTest is Test {
    address internal constant WBNB = 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c;
    address internal constant FORWARD_VAULT_IMPL = 0xD3917AA849ec5122a4C0D48e054fa3B5514C47e4;

    // Plain accounts with no code on BNB Chain (Flap's fork notes: makeAddr can collide with live accounts).
    address internal team = address(uint160(0xC0DE1001));

    function setUp() public {
        string memory rpc = vm.envOr("BSC_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        require(block.chainid == 56, "the RPC is not BNB Chain");
    }

    /// @dev CovenantLiteVault behind Four.meme's live ForwardVault implementation on BNB Chain.
    function test_fork_liteVault_behindTheLiveForwardVault() public {
        if (FORWARD_VAULT_IMPL.code.length == 0) vm.skip(true);
        address author = address(uint160(0xC0DE10A0));
        address tokenStandIn = address(uint160(0xC0DE10A1));
        CovenantLiteVault template = new CovenantLiteVault(author);
        address fv = Clones.clone(FORWARD_VAULT_IMPL);
        IForwardVaultLike(fv)
            .initialize(
                tokenStandIn,
                WBNB,
                team,
                new address[](0),
                // ForwardVault decodes a struct (address template, bytes initData): tuple-wrapped, not flat.
                abi.encode(
                    ForwardVault.InitParams(
                        address(template), abi.encode(uint16(400), uint32(30 days), uint32(45 days), uint16(100))
                    )
                )
            );
        CovenantLiteVault lite = CovenantLiteVault(payable(IForwardVaultLike(fv).clonedVault()));
        assertEq(lite.owner(), team);
        assertEq(lite.taxVaultToken(), tokenStandIn);

        vm.deal(tokenStandIn, 10 ether);
        vm.prank(tokenStandIn);
        (bool ok,) = fv.call{value: 10 ether}("");
        assertTrue(ok);
        assertEq(IERC20(WBNB).balanceOf(author), 0.6 ether, "6% royalty to the template author as WBNB");
        assertEq(address(lite).balance, 9.4 ether);
    }
}
