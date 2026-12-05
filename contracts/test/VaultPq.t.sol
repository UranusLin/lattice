// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {console} from "forge-std/Test.sol";
import {PqTestBase} from "./pq/PqTestBase.sol";
import {Vault} from "../src/Vault.sol";
import {IPqVerifier} from "../src/IPqVerifier.sol";
import {MlDsaVerifierAdapter} from "../src/pq/MlDsaVerifierAdapter.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockRouter} from "./mocks/MockRouter.sol";

/// Integration: Vault + real MlDsaVerifierAdapter + real ZKNOX verifier + sealed MlDsaKeyStore, with noble
/// signatures over the vault's own digests. The vault and the token sit at fixed addresses so the digests are
/// constant and the signatures can be committed (test/fixtures/*.json, from script/gen-fixtures/gen.ts, which
/// mirrors every constant below). If a constant or the digest encoding changes, the digest asserts fail first:
/// regenerate with `cd script/gen-fixtures && node gen.ts`.
contract VaultPqTest is PqTestBase {
    uint256 constant HBAR = 1e8; // tinybars
    uint256 constant T0 = 1_765_000_000;
    address constant VAULT = 0x1a77000000000000000000000000000000000001;
    address constant TOKEN = 0x1A77000000000000000000000000000000000002;
    address constant AGENT = 0x1a77000000000000000000000000000000000003;
    uint64 constant AGENT_EXPIRY = uint64(T0 + 30 days);
    uint24 constant TOKEN_FEE = 1500;
    uint256 constant TOKEN_MAX_IN = 1000e6; // token units (6 decimals)
    uint256 constant TOKEN_DAILY_IN = 1500e6;

    address owner = makeAddr("owner");
    address whbar = makeAddr("whbar");

    /// allowToken at nonce 0 with the committed fixture signature (owner prank active).
    function _allowToken(Vault vault, string memory file) internal {
        string memory j = vm.readFile(string.concat("test/fixtures/", file));
        assertEq(
            vault.allowTokenDigest(TOKEN, TOKEN_FEE, TOKEN_MAX_IN, TOKEN_DAILY_IN),
            vm.parseJsonBytes32(j, ".allowTokenDigest"),
            "allowToken digest drifted: regenerate"
        );
        Vault.TokenConfig memory cfg = Vault.TokenConfig({
            allowed: true, fee: TOKEN_FEE, maxInPerTrade: TOKEN_MAX_IN, dailyInLimit: TOKEN_DAILY_IN
        });
        vault.allowToken(TOKEN, cfg, vm.parseJsonBytes(j, ".allowTokenSignature"));
    }

    function _run(uint256 level, string memory file) internal {
        vm.chainId(31337);
        vm.warp(T0);
        Fx memory f = _fx(file);
        MlDsaVerifierAdapter adapter = _deployAdapter(level);
        address key = address(_sealedStore(f));

        MockRouter router = new MockRouter(whbar);
        deployCodeTo("MockERC20.sol:MockERC20", abi.encode("Test", "TST", uint8(6)), TOKEN);
        Vault.Policy memory p =
            Vault.Policy({maxPerTrade: 100 * HBAR, dailyLimit: 250 * HBAR, maxSlippageBps: 100, cooldown: 600});
        deployCodeTo(
            "Vault.sol:Vault", abi.encode(owner, IPqVerifier(address(adapter)), key, address(router), whbar, p), VAULT
        );
        Vault vault = Vault(payable(VAULT));
        MockERC20(TOKEN).mint(address(router), 1_000_000e6);
        vm.deal(address(router), 1_000_000 * HBAR);
        vm.deal(VAULT, 10_000 * HBAR);

        vm.startPrank(owner);
        _allowToken(vault, file);
        assertEq(vault.setAgentDigest(AGENT, AGENT_EXPIRY), f.setAgentDigest, "setAgent digest drifted: regenerate");
        vault.setAgent(AGENT, AGENT_EXPIRY, f.setAgentSignature);
        vm.stopPrank();

        Vault.Trade memory t = Vault.Trade({
            tokenIn: address(0),
            tokenOut: TOKEN,
            fee: 1500,
            amountIn: 500 * HBAR,
            minOut: 500 * HBAR,
            deadline: uint64(T0 + 2 hours)
        });
        vm.prank(AGENT);
        uint256 id = vault.propose(t, keccak256("prop"));
        assertEq(id, 1);
        assertEq(vault.approveDigest(id), f.approveDigest, "approve digest drifted: regenerate");

        // a signature over another digest is refused
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.approve(id, f.setAgentSignature);

        vm.prank(owner);
        uint256 g = gasleft();
        vault.approve(id, f.approveSignature);
        console.log("Vault.approve gas (call frame), ML-DSA level", level, g - gasleft());

        assertEq(uint8(vault.getProposal(id).status), uint8(Vault.Status.Executed));
        assertEq(vault.pqNonce(), 3);
        assertEq(MockERC20(TOKEN).balanceOf(VAULT), 500 * HBAR);

        // replay at the next nonce fails
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.ProposalNotPending.selector, id));
        vault.approve(id, f.approveSignature);
    }

    function test_approve_mldsa65() public {
        _run(65, "mldsa65.json");
    }

    function test_approve_mldsa44() public {
        _run(44, "mldsa44.json");
    }
}
