// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vault} from "../src/Vault.sol";
import {IPqVerifier} from "../src/IPqVerifier.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPqVerifier} from "./mocks/MockPqVerifier.sol";
import {MockRouter} from "./mocks/MockRouter.sol";

contract VaultTest is Test {
    // Units: HBAR inside contracts is tinybars (8 decimals). Never `ether`.
    uint256 constant HBAR = 1e8;
    uint256 constant TOK = 1e6; // test token has 6 decimals

    uint256 constant MAX_TRADE = 100 * HBAR;
    uint256 constant DAILY = 250 * HBAR;
    uint32 constant COOLDOWN = 10 minutes;
    uint256 constant T0 = 1_765_000_000;
    uint24 constant FEE = 1500;
    uint256 constant MAX_IN = 1000 * TOK; // token units
    uint256 constant DAILY_IN = 1500 * TOK; // token units

    address owner = makeAddr("owner");
    address agentAddr = makeAddr("agent");
    address pqKey = makeAddr("ownerPqKey");
    address whbar = makeAddr("whbar");
    address constant HTS = address(0x167);

    MockPqVerifier verifier;
    MockRouter router;
    MockERC20 token;
    Vault vault;

    event Executed(
        bytes32 indexed recordHash,
        uint256 indexed proposalId,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        bool viaApproval
    );
    event Proposed(uint256 indexed id, bytes32 indexed recordHash, Vault.Trade trade, uint64 expiresAt);
    event Approved(uint256 indexed id);
    event Rejected(uint256 indexed id);
    event TokenAllowed(address indexed token, uint24 fee, uint256 maxInPerTrade, uint256 dailyInLimit);
    event TokenDisallowed(address indexed token);

    function setUp() public {
        vm.warp(T0);
        verifier = new MockPqVerifier(pqKey);
        router = new MockRouter(whbar);
        token = new MockERC20("Test", "TST", 6);
        vault = _newVault(pqKey);

        // liquidity for the mock router
        token.mint(address(router), 1_000_000 * TOK);
        vm.deal(address(router), 1_000_000 * HBAR);
        // vault funds
        vm.deal(address(vault), 10_000 * HBAR);
        token.mint(address(vault), 10_000 * TOK);

        vm.startPrank(owner);
        vault.allowToken(address(token), _cfg(), _allowSig(vault, address(token), _cfg()));
        vault.setAgent(agentAddr, uint64(T0 + 30 days), _sig(vault.setAgentDigest(agentAddr, uint64(T0 + 30 days))));
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- helpers

    function _policy() internal pure returns (Vault.Policy memory) {
        return Vault.Policy({maxPerTrade: MAX_TRADE, dailyLimit: DAILY, maxSlippageBps: 100, cooldown: COOLDOWN});
    }

    function _cfg() internal pure returns (Vault.TokenConfig memory) {
        return Vault.TokenConfig({allowed: true, fee: FEE, maxInPerTrade: MAX_IN, dailyInLimit: DAILY_IN});
    }

    function _allowSig(Vault v, address tkn, Vault.TokenConfig memory c) internal view returns (bytes memory) {
        return _sig(v.allowTokenDigest(tkn, c.fee, c.maxInPerTrade, c.dailyInLimit));
    }

    function _allowToken(Vault v, address tkn, Vault.TokenConfig memory c) internal {
        bytes memory s = _allowSig(v, tkn, c);
        vm.prank(owner);
        v.allowToken(tkn, c, s);
    }

    function _associate(address tkn) internal {
        bytes memory s = _allowSig(vault, tkn, _cfg());
        vm.prank(owner);
        vault.associate(tkn, _cfg(), s);
    }

    function _newVault(address key) internal returns (Vault) {
        return new Vault(owner, IPqVerifier(address(verifier)), key, address(router), whbar, _policy());
    }

    function _sig(bytes32 digest) internal pure returns (bytes memory) {
        return abi.encodePacked(digest);
    }

    /// HBAR -> token at rate 1 tinybar : 1 token unit
    function _buy(uint256 amountIn) internal view returns (Vault.Trade memory) {
        return Vault.Trade({
            tokenIn: address(0),
            tokenOut: address(token),
            fee: 1500,
            amountIn: amountIn,
            minOut: amountIn,
            deadline: uint64(block.timestamp + 300)
        });
    }

    /// token -> HBAR, valued by minOut
    function _sell(uint256 amountIn, uint256 minOut) internal view returns (Vault.Trade memory) {
        return Vault.Trade({
            tokenIn: address(token),
            tokenOut: address(0),
            fee: 1500,
            amountIn: amountIn,
            minOut: minOut,
            deadline: uint64(block.timestamp + 300)
        });
    }

    function _rebalance(Vault.Trade memory t) internal {
        vm.prank(agentAddr);
        vault.rebalance(t, keccak256("rec"));
    }

    function _propose(Vault.Trade memory t) internal returns (uint256 id) {
        vm.prank(agentAddr);
        id = vault.propose(t, keccak256("prop"));
    }

    function _approve(uint256 id) internal {
        bytes memory s = _sig(vault.approveDigest(id));
        vm.prank(owner);
        vault.approve(id, s);
    }

    function _setAgent(Vault v, address a, uint64 exp) internal {
        bytes memory s = _sig(v.setAgentDigest(a, exp));
        vm.prank(owner);
        v.setAgent(a, exp, s);
    }

    function _manualDigest(Vault v, bytes32 tag, uint256 nonce, bytes32 payloadHash) internal view returns (bytes32) {
        return keccak256(abi.encode(tag, block.chainid, address(v), nonce, payloadHash));
    }

    // ---------------------------------------------------------------- construction & views

    function test_constructorAndViews() public view {
        assertEq(vault.owner(), owner);
        assertEq(address(vault.verifier()), address(verifier));
        assertEq(vault.ownerPqKey(), pqKey);
        assertEq(address(vault.router()), address(router));
        assertEq(vault.whbar(), whbar);
        Vault.Policy memory p = vault.policy();
        assertEq(p.maxPerTrade, MAX_TRADE);
        assertEq(p.dailyLimit, DAILY);
        assertEq(p.maxSlippageBps, 100);
        assertEq(p.cooldown, COOLDOWN);
        assertEq(vault.agent(), agentAddr);
        assertTrue(vault.isTokenAllowed(address(token)));
        assertFalse(vault.isTokenAllowed(address(0xdead)));
        assertEq(vault.usedToday(), 0);
        assertEq(vault.pqNonce(), 2); // allowToken + setAgent in setUp
        (bool allowed, uint24 fee, uint256 maxIn, uint256 dailyIn) = vault.tokenConfig(address(token));
        assertTrue(allowed);
        assertEq(fee, FEE);
        assertEq(maxIn, MAX_IN);
        assertEq(dailyIn, DAILY_IN);
        assertEq(vault.tokenUsedToday(address(token)), 0);
    }

    // ---------------------------------------------------------------- swaps: shape and recipient

    function test_hbarIn_sendsValueAndVaultIsRecipient() public {
        uint256 amt = 40 * HBAR;
        Vault.Trade memory t = _buy(amt);
        uint256 hbarBefore = address(vault).balance;
        uint256 tokBefore = token.balanceOf(address(vault));

        vm.expectEmit(address(vault));
        emit Executed(keccak256("rec"), 0, address(0), address(token), amt, amt, false);
        _rebalance(t);

        assertEq(router.lastValue(), amt, "value == amountIn (tinybars, unchanged)");
        assertEq(router.lastAmountIn(), amt);
        assertEq(router.lastMinOut(), amt);
        assertEq(router.lastRecipient(), address(vault), "output recipient is the vault");
        assertEq(router.lastDeadline(), t.deadline);
        assertEq(router.lastPath(), abi.encodePacked(whbar, uint24(1500), address(token)));
        assertEq(router.multicallCount(), 1, "documented multicall form");
        assertEq(router.refundCount(), 1, "refundETH included");
        assertEq(address(vault).balance, hbarBefore - amt);
        assertEq(token.balanceOf(address(vault)), tokBefore + amt);
        assertEq(vault.usedToday(), amt);
        assertEq(vault.lastRebalanceAt(), block.timestamp);
    }

    function test_tokenIn_approvesExactlyAndUnwrapsToVault() public {
        uint256 amtIn = 30 * TOK;
        router.setRate(2 * HBAR, TOK); // 1 token = 2 HBAR
        uint256 minOut = 55 * HBAR;
        Vault.Trade memory t = _sell(amtIn, minOut);
        uint256 hbarBefore = address(vault).balance;
        uint256 tokBefore = token.balanceOf(address(vault));

        vm.expectEmit(address(vault));
        emit Executed(keccak256("rec"), 0, address(token), address(0), amtIn, 60 * HBAR, false);
        _rebalance(t);

        assertEq(router.multicallCount(), 1);
        assertEq(router.lastAllowanceSeen(), amtIn, "approves exactly amountIn");
        assertEq(token.allowance(address(vault), address(router)), 0, "no allowance left");
        assertEq(router.lastValue(), 0);
        assertEq(router.lastRecipient(), address(router), "WHBAR stays in router for unwrap");
        assertEq(router.lastUnwrapRecipient(), address(vault), "unwrapped HBAR goes to the vault");
        assertEq(router.lastUnwrapMin(), minOut);
        assertEq(router.lastPath(), abi.encodePacked(address(token), uint24(1500), whbar));
        assertEq(address(vault).balance, hbarBefore + 60 * HBAR);
        assertEq(token.balanceOf(address(vault)), tokBefore - amtIn);
        assertEq(vault.usedToday(), 60 * HBAR, "token-in charged the HBAR actually received");
    }

    function test_hbarIn_partialSpendIsRefunded() public {
        router.setMode(MockRouter.Mode.PartialSpend);
        uint256 amt = 40 * HBAR;
        Vault.Trade memory t = _buy(amt);
        t.minOut = amt / 2;
        uint256 hbarBefore = address(vault).balance;
        _rebalance(t);
        assertEq(router.lastValue(), amt);
        assertEq(address(vault).balance, hbarBefore - amt / 2, "unspent HBAR came back");
        assertEq(router.unspentHbar(), 0);
        assertEq(vault.usedToday(), amt, "HBAR-in charged amountIn");
    }

    function test_tokenIn_leftoverAllowanceResetToZero() public {
        router.setMode(MockRouter.Mode.PartialSpend);
        router.setRate(HBAR, TOK);
        uint256 amtIn = 30 * TOK;
        Vault.Trade memory t = _sell(amtIn, 10 * HBAR);
        _rebalance(t);
        assertEq(router.lastAllowanceSeen(), amtIn);
        assertEq(router.lastSpent(), amtIn / 2);
        assertEq(token.allowance(address(vault), address(router)), 0, "leftover allowance reset");
    }

    function test_tokenIn_approveReturningFalseReverts() public {
        token.setApproveReturnsFalse(true);
        vm.prank(agentAddr);
        vm.expectRevert(Vault.TransferFailed.selector);
        vault.rebalance(_sell(TOK, 1), bytes32(0));
    }

    // Review focus 5: output going anywhere but the vault is caught by the balance delta.
    function test_misdirectedOutput_hbarIn_reverts() public {
        router.setMode(MockRouter.Mode.Misdirect);
        vm.prank(agentAddr);
        vm.expectRevert(Vault.InsufficientOutput.selector);
        vault.rebalance(_buy(10 * HBAR), bytes32(0));
    }

    function test_misdirectedOutput_tokenIn_reverts() public {
        router.setMode(MockRouter.Mode.Misdirect);
        vm.prank(agentAddr);
        vm.expectRevert(Vault.InsufficientOutput.selector);
        vault.rebalance(_sell(10 * TOK, 10 * TOK), bytes32(0));
    }

    function test_underDelivery_bothDirections_revert() public {
        router.setMode(MockRouter.Mode.UnderDeliver);
        vm.startPrank(agentAddr);
        vm.expectRevert(Vault.InsufficientOutput.selector);
        vault.rebalance(_buy(10 * HBAR), bytes32(0));
        vm.expectRevert(Vault.InsufficientOutput.selector);
        vault.rebalance(_sell(10 * TOK, 10 * TOK), bytes32(0));
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- validation

    function test_unsupportedPair() public {
        Vault.Trade memory t = _buy(HBAR);
        t.tokenOut = address(0); // HBAR -> HBAR
        vm.prank(agentAddr);
        vm.expectRevert(Vault.UnsupportedPair.selector);
        vault.rebalance(t, bytes32(0));

        MockERC20 other = new MockERC20("O", "O", 6);
        _allowToken(vault, address(other), _cfg());
        t = _sell(TOK, 1);
        t.tokenOut = address(other); // token -> token
        vm.prank(agentAddr);
        vm.expectRevert(Vault.UnsupportedPair.selector);
        vault.rebalance(t, bytes32(0));
        vm.prank(agentAddr);
        vm.expectRevert(Vault.UnsupportedPair.selector);
        vault.propose(t, bytes32(0));
    }

    function test_tokenNotAllowed() public {
        address bad = address(new MockERC20("B", "B", 6));
        Vault.Trade memory t = _buy(HBAR);
        t.tokenOut = bad;
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.TokenNotAllowed.selector, bad));
        vault.rebalance(t, bytes32(0));
        t = _sell(TOK, 1);
        t.tokenIn = bad;
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.TokenNotAllowed.selector, bad));
        vault.propose(t, bytes32(0));
    }

    function test_zeroMinOut() public {
        vm.startPrank(agentAddr);
        vm.expectRevert(Vault.ZeroMinOut.selector);
        vault.rebalance(_sell(TOK, 0), bytes32(0));
        vm.expectRevert(Vault.ZeroMinOut.selector);
        vault.propose(_sell(TOK, 0), bytes32(0));
        vm.stopPrank();
    }

    function test_deadlinePassed() public {
        Vault.Trade memory t = _buy(HBAR);
        t.deadline = uint64(block.timestamp - 1);
        vm.prank(agentAddr);
        vm.expectRevert(Vault.DeadlinePassed.selector);
        vault.rebalance(t, bytes32(0));
        t.deadline = uint64(block.timestamp); // inclusive
        _rebalance(t);
    }

    // ---------------------------------------------------------------- limits

    function test_maxPerTrade_boundary() public {
        _rebalance(_buy(MAX_TRADE));
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.OverTradeLimit.selector, MAX_TRADE + 1, MAX_TRADE));
        vault.rebalance(_buy(MAX_TRADE + 1), bytes32(0));
    }

    // Review focus 1: a token-in trade is measured in HBAR tinybars, never in token units.
    function test_maxPerTrade_tokenIn_preCheckOnMinOut() public {
        router.setRate(1000 * HBAR, TOK);
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.OverTradeLimit.selector, MAX_TRADE + 1, MAX_TRADE));
        vault.rebalance(_sell(TOK, MAX_TRADE + 1), bytes32(0));
    }

    // minOut = 1 must not let a large sale slip under the limits: the actual HBAR received is charged.
    function test_maxPerTrade_tokenIn_minOutOneLargeSaleReverts() public {
        router.setRate(HBAR, TOK);
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.OverTradeLimit.selector, 500 * HBAR, MAX_TRADE));
        vault.rebalance(_sell(500 * TOK, 1), bytes32(0));
        assertEq(vault.tokenUsedToday(address(token)), 0);
        assertEq(vault.usedToday(), 0);
        assertEq(vault.lastRebalanceAt(), 0);
    }

    function test_dailyLimit_tokenIn_chargedOnReceived() public {
        _rebalance(_buy(100 * HBAR));
        vm.warp(block.timestamp + COOLDOWN);
        _rebalance(_buy(100 * HBAR));
        vm.warp(block.timestamp + COOLDOWN);
        router.setRate(HBAR, TOK);
        // minOut passes the pre-check (200 + 1 <= 250) but 60 HBAR received breaks the daily limit
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.OverDailyLimit.selector, 260 * HBAR, DAILY));
        vault.rebalance(_sell(60 * TOK, 1), bytes32(0));
        // within limits: charged the received amount, not minOut
        _rebalance(_sell(50 * TOK, 1));
        assertEq(vault.usedToday(), DAILY);
    }

    function test_dailyLimit_boundaryAndRollover() public {
        _rebalance(_buy(100 * HBAR));
        vm.warp(block.timestamp + COOLDOWN);
        _rebalance(_buy(100 * HBAR));
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.OverDailyLimit.selector, 251 * HBAR, DAILY));
        vault.rebalance(_buy(51 * HBAR), bytes32(0));
        _rebalance(_buy(50 * HBAR)); // exactly the limit
        assertEq(vault.usedToday(), DAILY);

        vm.warp((block.timestamp / 1 days + 1) * 1 days); // first second of next day
        assertEq(vault.usedToday(), 0);
        _rebalance(_buy(100 * HBAR));
        assertEq(vault.usedToday(), 100 * HBAR);
        assertEq(vault.dailyUsed(T0 / 1 days), DAILY, "yesterday's bucket kept");
    }

    function test_cooldown() public {
        _rebalance(_buy(HBAR));
        uint256 readyAt = block.timestamp + COOLDOWN;
        vm.warp(readyAt - 1);
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.Cooldown.selector, readyAt));
        vault.rebalance(_buy(HBAR), bytes32(0));
        vm.warp(readyAt);
        _rebalance(_buy(HBAR));
    }

    function test_failedRebalanceConsumesNothing() public {
        router.setMode(MockRouter.Mode.UnderDeliver);
        vm.prank(agentAddr);
        vm.expectRevert(Vault.InsufficientOutput.selector);
        vault.rebalance(_buy(10 * HBAR), bytes32(0));
        assertEq(vault.usedToday(), 0);
        assertEq(vault.lastRebalanceAt(), 0);
    }

    function testFuzz_limits(uint256 a, uint256 b) public {
        a = bound(a, 1, 2 * MAX_TRADE);
        b = bound(b, 1, 2 * MAX_TRADE);
        vm.startPrank(agentAddr);
        if (a > MAX_TRADE) {
            vm.expectRevert(abi.encodeWithSelector(Vault.OverTradeLimit.selector, a, MAX_TRADE));
            vault.rebalance(_buy(a), bytes32(0));
            return;
        }
        vault.rebalance(_buy(a), bytes32(0));
        vm.warp(block.timestamp + COOLDOWN);
        if (b > MAX_TRADE) {
            vm.expectRevert(abi.encodeWithSelector(Vault.OverTradeLimit.selector, b, MAX_TRADE));
        } else if (a + b > DAILY) {
            vm.expectRevert(abi.encodeWithSelector(Vault.OverDailyLimit.selector, a + b, DAILY));
        }
        vault.rebalance(_buy(b), bytes32(0));
        vm.stopPrank();
        uint256 expected = (b <= MAX_TRADE && a + b <= DAILY) ? a + b : a;
        if (block.timestamp / 1 days == T0 / 1 days) assertEq(vault.usedToday(), expected);
    }

    function testFuzz_tokenInChargedOnReceived(uint256 amountIn, uint256 minOut) public {
        amountIn = bound(amountIn, 1, 300 * TOK);
        router.setRate(HBAR, TOK); // received = amountIn * 100 tinybars
        uint256 received = amountIn * HBAR / TOK;
        minOut = bound(minOut, 1, received);
        vm.prank(agentAddr);
        if (minOut > MAX_TRADE) {
            vm.expectRevert(abi.encodeWithSelector(Vault.OverTradeLimit.selector, minOut, MAX_TRADE));
        } else if (received > MAX_TRADE) {
            vm.expectRevert(abi.encodeWithSelector(Vault.OverTradeLimit.selector, received, MAX_TRADE));
        }
        vault.rebalance(_sell(amountIn, minOut), bytes32(0));
        assertEq(vault.usedToday(), received > MAX_TRADE ? 0 : received);
    }

    // ---------------------------------------------------------------- auth, expiry, pause

    function test_notAgent() public {
        vm.prank(owner);
        vm.expectRevert(Vault.NotAgent.selector);
        vault.rebalance(_buy(HBAR), bytes32(0));
        vm.expectRevert(Vault.NotAgent.selector);
        vault.propose(_buy(HBAR), bytes32(0));
    }

    function test_agentExpiry_boundary() public {
        vm.warp(T0 + 30 days - 1);
        _rebalance(_buy(HBAR));
        vm.warp(T0 + 30 days);
        vm.startPrank(agentAddr);
        vm.expectRevert(Vault.AgentExpired.selector);
        vault.rebalance(_buy(HBAR), bytes32(0));
        vm.expectRevert(Vault.AgentExpired.selector);
        vault.propose(_buy(HBAR), bytes32(0));
        vm.stopPrank();
    }

    function test_notOwner() public {
        vm.startPrank(agentAddr);
        vm.expectRevert(Vault.NotOwner.selector);
        vault.approve(1, "");
        vm.expectRevert(Vault.NotOwner.selector);
        vault.reject(1);
        vm.expectRevert(Vault.NotOwner.selector);
        vault.setPolicy(_policy(), "");
        vm.expectRevert(Vault.NotOwner.selector);
        vault.setAgent(agentAddr, 0, "");
        vm.expectRevert(Vault.NotOwner.selector);
        vault.withdraw(address(0), 1, payable(agentAddr), "");
        vm.expectRevert(Vault.NotOwner.selector);
        vault.pause();
        vm.expectRevert(Vault.NotOwner.selector);
        vault.unpause("");
        vm.expectRevert(Vault.NotOwner.selector);
        vault.associate(address(token), _cfg(), "");
        vm.expectRevert(Vault.NotOwner.selector);
        vault.allowToken(address(token), _cfg(), "");
        vm.expectRevert(Vault.NotOwner.selector);
        vault.disallowToken(address(token));
        vm.stopPrank();
    }

    function test_pauseBlocksEverythingThatTrades() public {
        uint256 id = _propose(_buy(500 * HBAR));
        vm.prank(owner);
        vault.pause();
        assertTrue(vault.paused());

        vm.startPrank(agentAddr);
        vm.expectRevert(Vault.Paused.selector);
        vault.rebalance(_buy(HBAR), bytes32(0));
        vm.expectRevert(Vault.Paused.selector);
        vault.propose(_buy(HBAR), bytes32(0));
        vm.stopPrank();

        bytes memory s = _sig(vault.approveDigest(id));
        vm.prank(owner);
        vm.expectRevert(Vault.Paused.selector);
        vault.approve(id, s);

        // unpause needs a valid PQ signature
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.unpause(hex"01");
        s = _sig(vault.unpauseDigest());
        vm.prank(owner);
        vault.unpause(s);
        assertFalse(vault.paused());
        _rebalance(_buy(HBAR));
    }

    // ---------------------------------------------------------------- proposals

    function test_propose_storesAndEmits() public {
        Vault.Trade memory t = _buy(500 * HBAR); // above limits: allowed as a proposal
        uint64 exp = uint64(block.timestamp + 1 hours);
        vm.expectEmit(address(vault));
        emit Proposed(1, keccak256("prop"), t, exp);
        uint256 id = _propose(t);
        assertEq(id, 1, "ids start at 1");
        Vault.Proposal memory p = vault.getProposal(id);
        assertEq(p.trade.amountIn, t.amountIn);
        assertEq(p.trade.tokenOut, t.tokenOut);
        assertEq(p.recordHash, keccak256("prop"));
        assertEq(p.expiresAt, exp);
        assertEq(uint8(p.status), uint8(Vault.Status.Pending));
        assertEq(vault.usedToday(), 0, "propose consumes no daily usage");
        assertEq(_propose(t), 2);
    }

    function test_approve_executesWithoutLimitsOrCooldown() public {
        _rebalance(_buy(100 * HBAR)); // starts cooldown
        Vault.Trade memory t = _buy(500 * HBAR); // over maxPerTrade and daily
        t.deadline = uint64(block.timestamp + 2 hours);
        uint256 id = _propose(t);
        uint256 nonce = vault.pqNonce();

        vm.expectEmit(address(vault));
        emit Approved(id);
        vm.expectEmit(address(vault));
        emit Executed(keccak256("prop"), id, address(0), address(token), 500 * HBAR, 500 * HBAR, true);
        _approve(id);

        assertEq(uint8(vault.getProposal(id).status), uint8(Vault.Status.Executed));
        assertEq(vault.usedToday(), 100 * HBAR, "approval consumes no daily usage");
        assertEq(vault.lastRebalanceAt(), T0, "approval does not touch cooldown");
        assertEq(vault.pqNonce(), nonce + 1);
        assertEq(router.lastRecipient(), address(vault));
    }

    function test_approve_tokenIn() public {
        router.setRate(HBAR, TOK);
        uint256 id = _propose(_sell(1000 * TOK, 900 * HBAR));
        uint256 before = address(vault).balance;
        _approve(id);
        assertEq(address(vault).balance, before + 1000 * HBAR);
        assertEq(router.lastUnwrapRecipient(), address(vault));
    }

    function test_approve_twiceReverts() public {
        uint256 id = _propose(_buy(500 * HBAR));
        _approve(id);
        bytes memory s = _sig(vault.approveDigest(id));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.ProposalNotPending.selector, id));
        vault.approve(id, s);
    }

    function test_approve_afterRejectReverts() public {
        uint256 id = _propose(_buy(500 * HBAR));
        vm.expectEmit(address(vault));
        emit Rejected(id);
        vm.prank(owner);
        vault.reject(id);
        assertEq(uint8(vault.getProposal(id).status), uint8(Vault.Status.Rejected));
        bytes memory s = _sig(vault.approveDigest(id));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.ProposalNotPending.selector, id));
        vault.approve(id, s);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.ProposalNotPending.selector, id));
        vault.reject(id);
    }

    function test_approve_nonexistentReverts() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.ProposalNotPending.selector, 7));
        vault.approve(7, "");
    }

    function test_approve_expiryBoundary() public {
        Vault.Trade memory t = _buy(500 * HBAR);
        t.deadline = uint64(block.timestamp + 2 hours);
        uint256 id1 = _propose(t);
        uint256 id2 = _propose(t);
        uint64 exp = vault.getProposal(id1).expiresAt;

        vm.warp(exp);
        bytes memory s = _sig(vault.approveDigest(id1));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.ProposalExpired.selector, id1));
        vault.approve(id1, s);

        vm.warp(exp - 1);
        _approve(id2);
    }

    function test_approve_failedSwapLeavesPending() public {
        uint256 id = _propose(_buy(500 * HBAR));
        router.setMode(MockRouter.Mode.UnderDeliver);
        bytes memory s = _sig(vault.approveDigest(id));
        vm.prank(owner);
        vm.expectRevert(Vault.InsufficientOutput.selector);
        vault.approve(id, s);
        assertEq(uint8(vault.getProposal(id).status), uint8(Vault.Status.Pending));
        assertEq(vault.pqNonce(), 2, "nonce not consumed by a reverted approve");
    }

    function test_approve_worksAfterAgentExpires() public {
        Vault.Trade memory t = _buy(500 * HBAR);
        t.deadline = uint64(block.timestamp + 2 hours);
        uint256 id = _propose(t);
        vm.warp(T0 + 30 minutes);
        _setAgent(vault, agentAddr, uint64(block.timestamp));
        _approve(id);
    }

    // ---------------------------------------------------------------- reentrancy

    function test_reentrancyFromRouterDuringApprove() public {
        uint256 id = _propose(_buy(500 * HBAR));
        // make the router the agent, so only the guard can stop it
        uint64 exp = uint64(block.timestamp + 1 days);
        _setAgent(vault, address(router), exp);
        router.setReenterTrade(_buy(HBAR));
        router.setMode(MockRouter.Mode.Reenter);

        bytes memory s = _sig(vault.approveDigest(id));
        vm.prank(owner);
        vm.expectRevert(Vault.Reentrancy.selector);
        vault.approve(id, s);
    }

    function test_reentrancyFromRouterDuringRebalance() public {
        uint64 exp = uint64(block.timestamp + 1 days);
        _setAgent(vault, address(router), exp);
        router.setReenterTrade(_buy(HBAR));
        router.setMode(MockRouter.Mode.Reenter);
        vm.prank(address(router));
        vm.expectRevert(Vault.Reentrancy.selector);
        vault.rebalance(_buy(HBAR), bytes32(0));
    }

    // ---------------------------------------------------------------- PQ digests

    function test_digestHelpersMatchSpecEncoding() public {
        uint256 n = vault.pqNonce();
        Vault.Policy memory p = _policy();
        assertEq(
            vault.setPolicyDigest(p), _manualDigest(vault, keccak256("LATTICE_SET_POLICY"), n, keccak256(abi.encode(p)))
        );
        assertEq(
            vault.setAgentDigest(agentAddr, 123),
            _manualDigest(vault, keccak256("LATTICE_SET_AGENT"), n, keccak256(abi.encode(agentAddr, uint64(123))))
        );
        assertEq(
            vault.withdrawDigest(address(token), 5, owner),
            _manualDigest(vault, keccak256("LATTICE_WITHDRAW"), n, keccak256(abi.encode(address(token), 5, owner)))
        );
        assertEq(vault.unpauseDigest(), _manualDigest(vault, keccak256("LATTICE_UNPAUSE"), n, keccak256(abi.encode())));
        assertEq(
            vault.allowTokenDigest(address(token), FEE, MAX_IN, DAILY_IN),
            _manualDigest(
                vault,
                keccak256("LATTICE_ALLOW_TOKEN"),
                n,
                keccak256(abi.encode(address(token), uint256(FEE), MAX_IN, DAILY_IN))
            )
        );

        Vault.Trade memory t = _buy(500 * HBAR);
        uint256 id = _propose(t);
        assertEq(
            vault.approveDigest(id),
            _manualDigest(vault, keccak256("LATTICE_APPROVE"), n, keccak256(abi.encode(id, keccak256(abi.encode(t)))))
        );
    }

    function test_pq_nonceReplay() public {
        Vault.Policy memory p = _policy();
        p.maxPerTrade = 1;
        bytes memory s = _sig(vault.setPolicyDigest(p));
        vm.startPrank(owner);
        vault.setPolicy(p, s);
        assertEq(vault.policy().maxPerTrade, 1);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.setPolicy(p, s);
        vm.stopPrank();
    }

    function test_pq_chainBinding() public {
        Vault.Policy memory p = _policy();
        bytes memory s = _sig(vault.setPolicyDigest(p));
        vm.chainId(1);
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.setPolicy(p, s);
    }

    function test_pq_vaultBinding() public {
        Vault other = _newVault(pqKey);
        // bring other vault to the same nonce
        _allowToken(other, address(token), _cfg());
        _setAgent(other, agentAddr, uint64(T0 + 30 days));
        assertEq(other.pqNonce(), vault.pqNonce());

        bytes memory s = _sig(vault.unpauseDigest());
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        other.unpause(s);
    }

    function test_pq_keyBinding() public {
        Vault other = _newVault(makeAddr("someoneElsesKey"));
        bytes memory s = _sig(other.unpauseDigest());
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        other.unpause(s);
    }

    function test_pq_tagBinding() public {
        // an unpause signature at nonce n cannot authorize a different action at nonce n
        bytes memory s = _sig(vault.unpauseDigest());
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.setPolicy(_policy(), s);
    }

    function test_pq_approveBindsId() public {
        Vault.Trade memory t = _buy(500 * HBAR);
        uint256 id1 = _propose(t);
        uint256 id2 = _propose(t); // identical trade
        bytes memory s1 = _sig(vault.approveDigest(id1));
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.approve(id2, s1);
    }

    function test_pq_approveBindsTrade() public {
        Vault.Trade memory t = _buy(500 * HBAR);
        uint256 id = _propose(t);
        Vault.Trade memory other = t;
        other.minOut = 1; // the owner signed a different trade under the same id
        bytes32 d = _manualDigest(
            vault,
            keccak256("LATTICE_APPROVE"),
            vault.pqNonce(),
            keccak256(abi.encode(id, keccak256(abi.encode(other))))
        );
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.approve(id, _sig(d));
    }

    function test_pq_setAgentAndWithdrawBindArgs() public {
        bytes memory s = _sig(vault.setAgentDigest(agentAddr, 999));
        vm.prank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.setAgent(owner, 999, s);

        s = _sig(vault.withdrawDigest(address(0), HBAR, owner));
        vm.startPrank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.withdraw(address(0), 2 * HBAR, payable(owner), s);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.withdraw(address(0), HBAR, payable(agentAddr), s);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- owner admin

    function test_setPolicyAndSetAgent() public {
        Vault.Policy memory p = Vault.Policy({maxPerTrade: 7, dailyLimit: 8, maxSlippageBps: 9, cooldown: 10});
        address a2 = makeAddr("agent2");
        vm.startPrank(owner);
        vault.setPolicy(p, _sig(vault.setPolicyDigest(p)));
        vault.setAgent(a2, 42, _sig(vault.setAgentDigest(a2, 42)));
        vm.stopPrank();
        Vault.Policy memory q = vault.policy();
        assertEq(q.maxPerTrade, 7);
        assertEq(q.dailyLimit, 8);
        assertEq(q.maxSlippageBps, 9);
        assertEq(q.cooldown, 10);
        assertEq(vault.agent(), a2);
        assertEq(vault.agentExpiry(), 42);
    }

    function test_withdraw_hbarAndToken() public {
        address payable to = payable(makeAddr("to"));
        vm.startPrank(owner);
        vault.withdraw(address(0), 3 * HBAR, to, _sig(vault.withdrawDigest(address(0), 3 * HBAR, to)));
        vault.withdraw(address(token), 4 * TOK, to, _sig(vault.withdrawDigest(address(token), 4 * TOK, to)));
        vm.stopPrank();
        assertEq(to.balance, 3 * HBAR);
        assertEq(token.balanceOf(to), 4 * TOK);
    }

    function test_withdraw_hbarToRejectingReceiverReverts() public {
        address payable to = payable(address(token)); // no receive()
        bytes memory s = _sig(vault.withdrawDigest(address(0), HBAR, to));
        vm.prank(owner);
        vm.expectRevert(Vault.TransferFailed.selector);
        vault.withdraw(address(0), HBAR, to, s);
    }

    function test_receiveHbar() public {
        uint256 before = address(vault).balance;
        vm.deal(address(this), HBAR);
        (bool ok,) = address(vault).call{value: HBAR}("");
        assertTrue(ok);
        assertEq(address(vault).balance, before + HBAR);
    }

    // ---------------------------------------------------------------- HTS association

    function _mockHts(address tkn, int64 code) internal {
        vm.etch(HTS, hex"00");
        vm.mockCall(
            HTS, abi.encodeWithSignature("associateToken(address,address)", address(vault), tkn), abi.encode(code)
        );
    }

    function test_associate_success() public {
        address tkn = makeAddr("hts");
        _mockHts(tkn, 22);
        vm.expectCall(HTS, abi.encodeWithSignature("associateToken(address,address)", address(vault), tkn));
        vm.expectEmit(address(vault));
        emit TokenAllowed(tkn, FEE, MAX_IN, DAILY_IN);
        _associate(tkn);
        assertTrue(vault.isTokenAllowed(tkn));
    }

    function test_associate_alreadyAssociated() public {
        address tkn = makeAddr("hts");
        _mockHts(tkn, 194);
        _associate(tkn);
        assertTrue(vault.isTokenAllowed(tkn));
    }

    function test_associate_failureCode() public {
        address tkn = makeAddr("hts");
        _mockHts(tkn, 167);
        bytes memory s = _allowSig(vault, tkn, _cfg());
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.AssociateFailed.selector, int64(167)));
        vault.associate(tkn, _cfg(), s);
        assertFalse(vault.isTokenAllowed(tkn));
    }

    function test_associate_systemContractReverts() public {
        address tkn = makeAddr("hts");
        vm.etch(HTS, hex"00");
        vm.mockCallRevert(HTS, abi.encodeWithSignature("associateToken(address,address)", address(vault), tkn), "nope");
        bytes memory s = _allowSig(vault, tkn, _cfg());
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.AssociateFailed.selector, int64(-1)));
        vault.associate(tkn, _cfg(), s);
    }

    function test_associate_badPqSignature() public {
        address tkn = makeAddr("hts");
        _mockHts(tkn, 22);
        bytes memory wrong = _allowSig(vault, tkn, Vault.TokenConfig(true, FEE, MAX_IN + 1, DAILY_IN));
        vm.startPrank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.associate(tkn, _cfg(), "");
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.associate(tkn, _cfg(), wrong);
        vm.stopPrank();
        assertFalse(vault.isTokenAllowed(tkn));
    }

    // ---------------------------------------------------------------- per-token config

    // PoC from review: a compromised agent sells the whole token balance for 1 tinybar via a bad pool.
    function test_poc_dumpWholeBalanceForOneTinybar_reverts() public {
        uint256 bal = token.balanceOf(address(vault));
        router.setRate(1, bal); // the pool pays 1 tinybar for the whole balance
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.OverTokenTradeLimit.selector, address(token), bal, MAX_IN));
        vault.rebalance(_sell(bal, 1), bytes32(0));
        assertEq(token.balanceOf(address(vault)), bal);
    }

    function test_tokenCaps_exactLimitDailyAndRollover() public {
        router.setRate(1, TOK); // 1 tinybar per token: HBAR limits never bind here
        _rebalance(_sell(MAX_IN, 1)); // exactly maxInPerTrade
        assertEq(vault.tokenUsedToday(address(token)), MAX_IN);
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.OverTokenTradeLimit.selector, address(token), MAX_IN + 1, MAX_IN));
        vault.rebalance(_sell(MAX_IN + 1, 1), bytes32(0));
        _rebalance(_sell(DAILY_IN - MAX_IN, 1)); // exactly dailyInLimit
        assertEq(vault.tokenUsedToday(address(token)), DAILY_IN);
        vm.warp(block.timestamp + COOLDOWN);
        vm.prank(agentAddr);
        vm.expectRevert(
            abi.encodeWithSelector(Vault.OverTokenDailyLimit.selector, address(token), DAILY_IN + 1, DAILY_IN)
        );
        vault.rebalance(_sell(1, 1), bytes32(0));

        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        assertEq(vault.tokenUsedToday(address(token)), 0);
        _rebalance(_sell(MAX_IN, 1));
        assertEq(vault.tokenUsedToday(address(token)), MAX_IN);
        assertEq(vault.tokenDailyUsed(address(token), T0 / 1 days), DAILY_IN, "yesterday's bucket kept");
    }

    function test_tokenCap_notConsumedOnRevert() public {
        router.setRate(HBAR, TOK);
        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.OverTradeLimit.selector, 200 * HBAR, MAX_TRADE));
        vault.rebalance(_sell(200 * TOK, 1), bytes32(0)); // token cap ok, HBAR received too high
        assertEq(vault.tokenUsedToday(address(token)), 0);
    }

    function test_hbarIn_doesNotTouchTokenCaps() public {
        _rebalance(_buy(50 * HBAR));
        assertEq(vault.tokenUsedToday(address(token)), 0);
    }

    function test_wrongFee_rebalanceProposeApprove() public {
        Vault.Trade memory t = _buy(HBAR);
        t.fee = 3000;
        vm.startPrank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.WrongFee.selector, uint24(3000), FEE));
        vault.rebalance(t, bytes32(0));
        vm.expectRevert(abi.encodeWithSelector(Vault.WrongFee.selector, uint24(3000), FEE));
        vault.propose(t, bytes32(0));
        t = _sell(TOK, 1);
        t.fee = 500;
        vm.expectRevert(abi.encodeWithSelector(Vault.WrongFee.selector, uint24(500), FEE));
        vault.rebalance(t, bytes32(0));
        vm.stopPrank();

        // a proposal made under fee 1500; the owner then re-pins the pool to 3000
        uint256 id = _propose(_buy(500 * HBAR));
        _allowToken(vault, address(token), Vault.TokenConfig(true, 3000, MAX_IN, DAILY_IN));
        bytes memory s = _sig(vault.approveDigest(id));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.WrongFee.selector, FEE, uint24(3000)));
        vault.approve(id, s);
    }

    function test_allowToken_setsConfigAndIgnoresAllowedFlag() public {
        address tkn = address(new MockERC20("N", "N", 18));
        Vault.TokenConfig memory c = Vault.TokenConfig({allowed: false, fee: 3000, maxInPerTrade: 7, dailyInLimit: 9});
        vm.expectEmit(address(vault));
        emit TokenAllowed(tkn, 3000, 7, 9);
        _allowToken(vault, tkn, c);
        (bool allowed, uint24 fee, uint256 maxIn, uint256 dailyIn) = vault.tokenConfig(tkn);
        assertTrue(allowed);
        assertEq(fee, 3000);
        assertEq(maxIn, 7);
        assertEq(dailyIn, 9);
    }

    function test_allowToken_badPqSignature() public {
        address tkn = address(new MockERC20("N", "N", 18));
        Vault.TokenConfig memory c = _cfg();
        bytes memory forOther = _allowSig(vault, address(0xdead), c);
        bytes memory higherCap = _allowSig(vault, tkn, Vault.TokenConfig(true, FEE, MAX_IN * 10, DAILY_IN));
        vm.startPrank(owner);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.allowToken(tkn, c, "");
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.allowToken(tkn, c, forOther);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.allowToken(tkn, c, higherCap);
        vm.stopPrank();
        assertFalse(vault.isTokenAllowed(tkn));
    }

    function test_allowToken_replayFails() public {
        address tkn = address(new MockERC20("N", "N", 18));
        bytes memory s = _allowSig(vault, tkn, _cfg());
        vm.startPrank(owner);
        vault.allowToken(tkn, _cfg(), s);
        vault.disallowToken(tkn);
        vm.expectRevert(Vault.BadPqSignature.selector);
        vault.allowToken(tkn, _cfg(), s); // same signature, nonce has moved
        vm.stopPrank();
        assertFalse(vault.isTokenAllowed(tkn));
    }

    function test_disallowToken_blocksTradesAndPendingApprovals() public {
        uint256 id = _propose(_buy(500 * HBAR));
        vm.expectEmit(address(vault));
        emit TokenDisallowed(address(token));
        vm.prank(owner);
        vault.disallowToken(address(token));
        assertFalse(vault.isTokenAllowed(address(token)));

        vm.prank(agentAddr);
        vm.expectRevert(abi.encodeWithSelector(Vault.TokenNotAllowed.selector, address(token)));
        vault.rebalance(_buy(HBAR), bytes32(0));

        bytes memory s = _sig(vault.approveDigest(id));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Vault.TokenNotAllowed.selector, address(token)));
        vault.approve(id, s);
        assertEq(uint8(vault.getProposal(id).status), uint8(Vault.Status.Pending));
    }

    function test_approve_aboveTokenCapSucceeds() public {
        router.setRate(1, TOK);
        uint256 amt = 5 * MAX_IN;
        uint256 id = _propose(_sell(amt, 1));
        uint256 before = token.balanceOf(address(vault));
        _approve(id);
        assertEq(token.balanceOf(address(vault)), before - amt);
        assertEq(vault.tokenUsedToday(address(token)), 0, "approval consumes no token cap");
    }
}
