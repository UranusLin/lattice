// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPqVerifier} from "./IPqVerifier.sol";
import {ISwapRouter} from "./interfaces/ISwapRouter.sol";

interface IERC20Min {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

/// @title Lattice vault
/// @notice Holds HBAR and HTS tokens for one owner. An agent trades within a policy; anything larger needs the
/// owner's wallet and the owner's post-quantum key. All HBAR amounts are tinybars (8 decimals).
contract Vault {
    // ---------------------------------------------------------------- types

    struct Policy {
        uint256 maxPerTrade; // tinybars of HBAR value
        uint256 dailyLimit; // tinybars of HBAR value
        uint16 maxSlippageBps;
        uint32 cooldown; // seconds between agent rebalances
    }

    /// @dev Per-token limits are in the token's own units; `fee` pins the SaucerSwap pool used for this token.
    struct TokenConfig {
        bool allowed;
        uint24 fee;
        uint256 maxInPerTrade;
        uint256 dailyInLimit;
    }

    struct Trade {
        address tokenIn; // address(0) = HBAR
        address tokenOut; // address(0) = HBAR
        uint24 fee;
        uint256 amountIn;
        uint256 minOut;
        uint64 deadline;
    }

    enum Status {
        None,
        Pending,
        Executed,
        Rejected
    }

    struct Proposal {
        Trade trade;
        bytes32 recordHash;
        uint64 expiresAt;
        Status status;
    }

    // ---------------------------------------------------------------- constants

    bytes32 public constant TAG_APPROVE = keccak256("LATTICE_APPROVE");
    bytes32 public constant TAG_SET_POLICY = keccak256("LATTICE_SET_POLICY");
    bytes32 public constant TAG_SET_AGENT = keccak256("LATTICE_SET_AGENT");
    bytes32 public constant TAG_WITHDRAW = keccak256("LATTICE_WITHDRAW");
    bytes32 public constant TAG_UNPAUSE = keccak256("LATTICE_UNPAUSE");
    bytes32 public constant TAG_ALLOW_TOKEN = keccak256("LATTICE_ALLOW_TOKEN");

    address public constant HTS = address(0x167);
    int64 internal constant HTS_SUCCESS = 22;
    int64 internal constant HTS_ALREADY_ASSOCIATED = 194;
    uint64 public constant PROPOSAL_TTL = 1 hours;

    // ---------------------------------------------------------------- state

    address public immutable owner;
    IPqVerifier public immutable verifier;
    ISwapRouter public immutable router;
    address public immutable whbar;
    address public immutable ownerPqKey;

    address public agent;
    uint64 public agentExpiry;
    bool public paused;
    uint256 public pqNonce;
    uint256 public lastRebalanceAt;
    uint256 public proposalCount;

    Policy internal _policy;
    /// @notice Owner-set config per token (allowlist, pinned pool fee, agent sell caps in token units).
    mapping(address token => TokenConfig) public tokenConfig;
    mapping(address token => mapping(uint256 day => uint256 used)) public tokenDailyUsed;
    mapping(uint256 day => uint256 used) public dailyUsed;
    mapping(uint256 id => Proposal) internal _proposals;

    uint256 private _lock = 1;

    // ---------------------------------------------------------------- events

    event Executed(
        bytes32 indexed recordHash,
        uint256 indexed proposalId,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        bool viaApproval
    );
    event Proposed(uint256 indexed id, bytes32 indexed recordHash, Trade trade, uint64 expiresAt);
    event Approved(uint256 indexed id);
    event Rejected(uint256 indexed id);
    event PolicySet(Policy p);
    event AgentSet(address indexed agent, uint64 expiry);
    event Withdrawn(address indexed token, uint256 amount, address indexed to);
    event PauseSet(bool paused);
    event TokenAllowed(address indexed token, uint24 fee, uint256 maxInPerTrade, uint256 dailyInLimit);
    event TokenDisallowed(address indexed token);

    // ---------------------------------------------------------------- errors

    error NotOwner();
    error NotAgent();
    error AgentExpired();
    error Paused();
    error Reentrancy();
    error UnsupportedPair();
    error TokenNotAllowed(address token);
    error ZeroMinOut();
    error OverTradeLimit(uint256 value, uint256 max);
    error OverDailyLimit(uint256 wouldUse, uint256 limit);
    error Cooldown(uint256 readyAt);
    error DeadlinePassed();
    error InsufficientOutput();
    error ProposalNotPending(uint256 id);
    error ProposalExpired(uint256 id);
    error BadPqSignature();
    error AssociateFailed(int64 code);
    error TransferFailed();
    error WrongFee(uint24 given, uint24 expected);
    error OverTokenTradeLimit(address token, uint256 amountIn, uint256 max);
    error OverTokenDailyLimit(address token, uint256 wouldUse, uint256 limit);

    // ---------------------------------------------------------------- modifiers

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        if (block.timestamp >= agentExpiry) revert AgentExpired();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    constructor(
        address owner_,
        IPqVerifier verifier_,
        address ownerPqKey_,
        address router_,
        address whbarToken_,
        Policy memory policy_
    ) {
        owner = owner_;
        verifier = verifier_;
        ownerPqKey = ownerPqKey_;
        router = ISwapRouter(router_);
        whbar = whbarToken_;
        _policy = policy_;
        emit PolicySet(policy_);
    }

    /// @notice Accepts HBAR deposits and the router's unwrapped HBAR.
    receive() external payable {}

    // ---------------------------------------------------------------- agent

    /// @notice Executes a trade within the policy limits. HBAR-in is charged `amountIn` against the HBAR limits.
    /// Token-in must fit the token's own caps (token units) AND is charged the HBAR actually received against the
    /// HBAR limits (pre-checked with `minOut`, re-checked after the swap).
    function rebalance(Trade calldata t, bytes32 recordHash) external nonReentrant onlyAgent whenNotPaused {
        uint256 value = _validate(t);
        Policy memory p = _policy;
        uint256 day = block.timestamp / 1 days;
        uint256 usedBefore = dailyUsed[day];
        _checkLimits(value, usedBefore, p);
        if (lastRebalanceAt != 0 && block.timestamp < lastRebalanceAt + p.cooldown) {
            revert Cooldown(lastRebalanceAt + p.cooldown);
        }
        if (t.tokenIn != address(0)) _consumeTokenCap(t.tokenIn, t.amountIn, day);
        dailyUsed[day] = usedBefore + value;
        lastRebalanceAt = block.timestamp;
        uint256 received = _execute(t, recordHash, 0, false);
        if (t.tokenOut == address(0)) {
            _checkLimits(received, usedBefore, p);
            dailyUsed[day] = usedBefore + received;
        }
    }

    /// @notice Stores a trade above the limits for the owner to approve within one hour.
    function propose(Trade calldata t, bytes32 recordHash) external onlyAgent whenNotPaused returns (uint256 id) {
        _validate(t);
        id = ++proposalCount;
        uint64 expiresAt = uint64(block.timestamp) + PROPOSAL_TTL;
        _proposals[id] = Proposal({trade: t, recordHash: recordHash, expiresAt: expiresAt, status: Status.Pending});
        emit Proposed(id, recordHash, t, expiresAt);
    }

    // ---------------------------------------------------------------- owner

    /// @notice Executes a pending proposal; needs the owner's PQ signature. Limits are not applied.
    function approve(uint256 id, bytes calldata pqSig) external nonReentrant onlyOwner whenNotPaused {
        Proposal storage pr = _proposals[id];
        if (pr.status != Status.Pending) revert ProposalNotPending(id);
        if (block.timestamp >= pr.expiresAt) revert ProposalExpired(id);
        Trade memory t = pr.trade;
        _checkPq(approveDigest(id), pqSig);
        pr.status = Status.Executed;
        _validate(t);
        emit Approved(id);
        _execute(t, pr.recordHash, id, true);
    }

    /// @notice Rejects a pending proposal. No PQ signature: rejecting moves no money.
    function reject(uint256 id) external onlyOwner {
        Proposal storage pr = _proposals[id];
        if (pr.status != Status.Pending) revert ProposalNotPending(id);
        pr.status = Status.Rejected;
        emit Rejected(id);
    }

    /// @notice Replaces the policy; needs the owner's PQ signature.
    function setPolicy(Policy calldata p, bytes calldata pqSig) external onlyOwner {
        _checkPq(setPolicyDigest(p), pqSig);
        _policy = p;
        emit PolicySet(p);
    }

    /// @notice Sets the agent and its expiry; needs the owner's PQ signature.
    function setAgent(address agent_, uint64 expiry, bytes calldata pqSig) external onlyOwner {
        _checkPq(setAgentDigest(agent_, expiry), pqSig);
        agent = agent_;
        agentExpiry = expiry;
        emit AgentSet(agent_, expiry);
    }

    /// @notice Sends `amount` of `token` (address(0) = HBAR) to `to`; needs the owner's PQ signature.
    function withdraw(address token, uint256 amount, address payable to, bytes calldata pqSig)
        external
        nonReentrant
        onlyOwner
    {
        _checkPq(withdrawDigest(token, amount, to), pqSig);
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            _callToken(token, abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        }
        emit Withdrawn(token, amount, to);
    }

    /// @notice Stops agent and approved trades immediately.
    function pause() external onlyOwner {
        paused = true;
        emit PauseSet(true);
    }

    /// @notice Resumes trading; needs the owner's PQ signature.
    function unpause(bytes calldata pqSig) external onlyOwner {
        _checkPq(unpauseDigest(), pqSig);
        paused = false;
        emit PauseSet(false);
    }

    /// @notice Associates the vault with an HTS token through the system contract and allows it with `cfg`;
    /// needs the owner's PQ signature over allowTokenDigest (cfg.allowed is ignored).
    function associate(address token, TokenConfig calldata cfg, bytes calldata pqSig) external onlyOwner {
        _checkPq(allowTokenDigest(token, cfg.fee, cfg.maxInPerTrade, cfg.dailyInLimit), pqSig);
        (bool ok, bytes memory ret) =
            HTS.call(abi.encodeWithSignature("associateToken(address,address)", address(this), token));
        int64 code = ok && ret.length >= 32 ? abi.decode(ret, (int64)) : int64(-1);
        if (code != HTS_SUCCESS && code != HTS_ALREADY_ASSOCIATED) revert AssociateFailed(code);
        _allow(token, cfg);
    }

    /// @notice Allows a token that needs no HTS association, with `cfg`; needs the owner's PQ signature.
    function allowToken(address token, TokenConfig calldata cfg, bytes calldata pqSig) external onlyOwner {
        _checkPq(allowTokenDigest(token, cfg.fee, cfg.maxInPerTrade, cfg.dailyInLimit), pqSig);
        _allow(token, cfg);
    }

    /// @notice Removes a token from the allowlist. No PQ signature: it only narrows what can be traded.
    function disallowToken(address token) external onlyOwner {
        tokenConfig[token].allowed = false;
        emit TokenDisallowed(token);
    }

    // ---------------------------------------------------------------- views

    /// @notice Current policy.
    function policy() external view returns (Policy memory) {
        return _policy;
    }

    /// @notice A stored proposal (status None if it does not exist).
    function getProposal(uint256 id) external view returns (Proposal memory) {
        return _proposals[id];
    }

    /// @notice HBAR value (tinybars) the agent has used today.
    function usedToday() external view returns (uint256) {
        return dailyUsed[block.timestamp / 1 days];
    }

    /// @notice Whether `token` is in the allowlist.
    function isTokenAllowed(address token) external view returns (bool) {
        return tokenConfig[token].allowed;
    }

    /// @notice Amount of `token` (token units) the agent has sold today.
    function tokenUsedToday(address token) external view returns (uint256) {
        return tokenDailyUsed[token][block.timestamp / 1 days];
    }

    /// @notice Digest the owner signs to allow `token` with this config at the current nonce.
    function allowTokenDigest(address token, uint24 fee, uint256 maxInPerTrade, uint256 dailyInLimit)
        public
        view
        returns (bytes32)
    {
        return _digest(TAG_ALLOW_TOKEN, keccak256(abi.encode(token, fee, maxInPerTrade, dailyInLimit)));
    }

    /// @notice Digest the owner signs to approve proposal `id` at the current nonce.
    function approveDigest(uint256 id) public view returns (bytes32) {
        Trade memory t = _proposals[id].trade;
        return _digest(TAG_APPROVE, keccak256(abi.encode(id, keccak256(abi.encode(t)))));
    }

    /// @notice Digest the owner signs to set policy `p` at the current nonce.
    function setPolicyDigest(Policy calldata p) public view returns (bytes32) {
        return _digest(TAG_SET_POLICY, keccak256(abi.encode(p)));
    }

    /// @notice Digest the owner signs to set the agent at the current nonce.
    function setAgentDigest(address agent_, uint64 expiry) public view returns (bytes32) {
        return _digest(TAG_SET_AGENT, keccak256(abi.encode(agent_, expiry)));
    }

    /// @notice Digest the owner signs to withdraw at the current nonce.
    function withdrawDigest(address token, uint256 amount, address to) public view returns (bytes32) {
        return _digest(TAG_WITHDRAW, keccak256(abi.encode(token, amount, to)));
    }

    /// @notice Digest the owner signs to unpause at the current nonce.
    function unpauseDigest() public view returns (bytes32) {
        return _digest(TAG_UNPAUSE, keccak256(abi.encode()));
    }

    // ---------------------------------------------------------------- internal

    function _digest(bytes32 tag, bytes32 payloadHash) internal view returns (bytes32) {
        return keccak256(abi.encode(tag, block.chainid, address(this), pqNonce, payloadHash));
    }

    function _checkPq(bytes32 digest, bytes calldata sig) internal {
        if (!verifier.verify(ownerPqKey, digest, sig)) revert BadPqSignature();
        pqNonce++;
    }

    function _allow(address token, TokenConfig calldata cfg) internal {
        tokenConfig[token] = TokenConfig({
            allowed: true, fee: cfg.fee, maxInPerTrade: cfg.maxInPerTrade, dailyInLimit: cfg.dailyInLimit
        });
        emit TokenAllowed(token, cfg.fee, cfg.maxInPerTrade, cfg.dailyInLimit);
    }

    /// @dev Agent sell caps for a token on the input side, in token units; consumed on success.
    function _consumeTokenCap(address token, uint256 amountIn, uint256 day) internal {
        TokenConfig storage c = tokenConfig[token];
        if (amountIn > c.maxInPerTrade) revert OverTokenTradeLimit(token, amountIn, c.maxInPerTrade);
        uint256 wouldUse = tokenDailyUsed[token][day] + amountIn;
        if (wouldUse > c.dailyInLimit) revert OverTokenDailyLimit(token, wouldUse, c.dailyInLimit);
        tokenDailyUsed[token][day] = wouldUse;
    }

    /// @dev Checks pair shape, allowlist, minOut and deadline; returns the trade's HBAR value in tinybars.
    /// maxSlippageBps is advisory for the agent and dashboard: there is no on-chain oracle on testnet, so the
    /// contract only enforces minOut > 0.
    function _validate(Trade memory t) internal view returns (uint256 value) {
        bool hbarIn = t.tokenIn == address(0);
        bool hbarOut = t.tokenOut == address(0);
        if (hbarIn == hbarOut) revert UnsupportedPair();
        address token = hbarIn ? t.tokenOut : t.tokenIn;
        TokenConfig storage c = tokenConfig[token];
        if (!c.allowed) revert TokenNotAllowed(token);
        if (t.fee != c.fee) revert WrongFee(t.fee, c.fee);
        if (t.minOut == 0) revert ZeroMinOut();
        if (block.timestamp > t.deadline) revert DeadlinePassed();
        value = hbarIn ? t.amountIn : t.minOut;
    }

    function _checkLimits(uint256 value, uint256 usedBefore, Policy memory p) internal pure {
        if (value > p.maxPerTrade) revert OverTradeLimit(value, p.maxPerTrade);
        if (usedBefore + value > p.dailyLimit) revert OverDailyLimit(usedBefore + value, p.dailyLimit);
    }

    /// @dev Swaps through the router with the vault as final recipient; returns the output received (balance delta).
    function _execute(Trade memory t, bytes32 recordHash, uint256 proposalId, bool viaApproval)
        internal
        returns (uint256 amountOut)
    {
        if (t.tokenIn == address(0)) {
            uint256 before = IERC20Min(t.tokenOut).balanceOf(address(this));
            bytes[] memory calls = new bytes[](2);
            calls[0] = abi.encodeCall(
                ISwapRouter.exactInput,
                (ISwapRouter.ExactInputParams({
                        path: abi.encodePacked(whbar, t.fee, t.tokenOut),
                        recipient: address(this),
                        deadline: t.deadline,
                        amountIn: t.amountIn,
                        amountOutMinimum: t.minOut
                    }))
            );
            calls[1] = abi.encodeCall(ISwapRouter.refundETH, ());
            router.multicall{value: t.amountIn}(calls);
            amountOut = IERC20Min(t.tokenOut).balanceOf(address(this)) - before;
        } else {
            uint256 before = address(this).balance;
            _callToken(t.tokenIn, abi.encodeWithSignature("approve(address,uint256)", address(router), t.amountIn));
            bytes[] memory calls = new bytes[](2);
            calls[0] = abi.encodeCall(
                ISwapRouter.exactInput,
                (ISwapRouter.ExactInputParams({
                        path: abi.encodePacked(t.tokenIn, t.fee, whbar),
                        recipient: address(router),
                        deadline: t.deadline,
                        amountIn: t.amountIn,
                        amountOutMinimum: t.minOut
                    }))
            );
            calls[1] = abi.encodeCall(ISwapRouter.unwrapWHBAR, (t.minOut, address(this)));
            router.multicall(calls);
            amountOut = address(this).balance - before;
            if (IERC20Min(t.tokenIn).allowance(address(this), address(router)) != 0) {
                _callToken(t.tokenIn, abi.encodeWithSignature("approve(address,uint256)", address(router), 0));
            }
        }
        if (amountOut < t.minOut) revert InsufficientOutput();
        emit Executed(recordHash, proposalId, t.tokenIn, t.tokenOut, t.amountIn, amountOut, viaApproval);
    }

    /// @dev Calls an ERC-20 function that returns a bool or nothing; reverts on failure or `false`.
    function _callToken(address token, bytes memory data) internal {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }
}
