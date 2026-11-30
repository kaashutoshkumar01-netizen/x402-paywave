// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title TaskEscrow
/// @notice Holds a buyer's USDC for one Paywave task until delivery is confirmed.
/// Flow: buyer open() -> verifier confirmDelivery(receiptHash) -> challenge window -> anyone release() pays the provider.
/// The buyer can dispute() inside the window; the verifier then resolve()s with a split. Nothing here can be stuck forever:
/// - no delivery by the deadline            -> buyer refund()
/// - provider gives up                      -> providerRefund()
/// - verifier never resolves a dispute      -> buyer refund() after RESOLVE_TIMEOUT
/// Trust note: the verifier (the Paywave operator key) decides disputes. That is a deliberate, visible centralisation for a course
/// project; a production version would use a multi-sig or an arbitration protocol.
contract TaskEscrow {
    enum Status { None, Open, Delivered, Disputed, Released, Refunded }

    struct Task {
        address buyer;
        address provider;
        address token;
        uint256 amount;
        uint64 deadline;     // provider must deliver by then
        uint64 deliveredAt;
        uint64 disputedAt;
        Status status;
        bytes32 receiptHash; // hash of the signed delivery receipt (see src/delivery.ts receiptDigest)
    }

    uint64 public constant MAX_DURATION = 30 days;
    uint64 public constant RESOLVE_TIMEOUT = 14 days;
    address public immutable verifier;
    uint64 public immutable challengeWindow;
    mapping(bytes32 => Task) private tasks;
    uint256 private lock = 1;

    error NotVerifier(); error NotBuyer(); error NotProvider(); error BadState(); error BadInput(); error TooEarly(); error TooLate(); error TransferFailed(); error Reentrant();

    event Opened(bytes32 indexed taskId, address indexed buyer, address indexed provider, address token, uint256 amount, uint64 deadline);
    event Delivered(bytes32 indexed taskId, bytes32 receiptHash);
    event Disputed(bytes32 indexed taskId);
    event Released(bytes32 indexed taskId, uint256 toProvider);
    event Refunded(bytes32 indexed taskId, uint256 toBuyer);
    event Resolved(bytes32 indexed taskId, uint256 toProvider, uint256 toBuyer);

    constructor(address _verifier, uint64 _challengeWindow) {
        if (_verifier == address(0) || _challengeWindow == 0 || _challengeWindow > 7 days) revert BadInput();
        verifier = _verifier;
        challengeWindow = _challengeWindow;
    }

    modifier nonReentrant() { if (lock != 1) revert Reentrant(); lock = 2; _; lock = 1; }

    function getTask(bytes32 id) external view returns (Task memory) { return tasks[id]; }

    function open(bytes32 id, address provider, address token, uint256 amount, uint64 deadline) external nonReentrant {
        if (tasks[id].status != Status.None) revert BadState();
        if (provider == address(0) || token == address(0) || amount == 0) revert BadInput();
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_DURATION) revert BadInput();
        tasks[id] = Task(msg.sender, provider, token, amount, deadline, 0, 0, Status.Open, bytes32(0));
        _pull(token, msg.sender, amount);
        emit Opened(id, msg.sender, provider, token, amount, deadline);
    }

    function confirmDelivery(bytes32 id, bytes32 receiptHash) external {
        if (msg.sender != verifier) revert NotVerifier();
        Task storage t = tasks[id];
        if (t.status != Status.Open) revert BadState();
        if (block.timestamp > t.deadline) revert TooLate();
        if (receiptHash == bytes32(0)) revert BadInput();
        t.status = Status.Delivered; t.deliveredAt = uint64(block.timestamp); t.receiptHash = receiptHash;
        emit Delivered(id, receiptHash);
    }

    /// Pays the provider once the buyer's challenge window has passed. Anyone may call.
    function release(bytes32 id) external nonReentrant {
        Task storage t = tasks[id];
        if (t.status != Status.Delivered) revert BadState();
        if (block.timestamp < t.deliveredAt + challengeWindow) revert TooEarly();
        t.status = Status.Released;
        _push(t.token, t.provider, t.amount);
        emit Released(id, t.amount);
    }

    function dispute(bytes32 id) external {
        Task storage t = tasks[id];
        if (msg.sender != t.buyer) revert NotBuyer();
        if (t.status != Status.Delivered) revert BadState();
        if (block.timestamp >= t.deliveredAt + challengeWindow) revert TooLate();
        t.status = Status.Disputed; t.disputedAt = uint64(block.timestamp);
        emit Disputed(id);
    }

    /// Verifier splits a disputed task. toProvider 0 = full refund, amount = full payment.
    function resolve(bytes32 id, uint256 toProvider) external nonReentrant {
        if (msg.sender != verifier) revert NotVerifier();
        Task storage t = tasks[id];
        if (t.status != Status.Disputed) revert BadState();
        if (toProvider > t.amount) revert BadInput();
        uint256 toBuyer = t.amount - toProvider;
        t.status = toProvider == 0 ? Status.Refunded : Status.Released;
        if (toProvider > 0) _push(t.token, t.provider, toProvider);
        if (toBuyer > 0) _push(t.token, t.buyer, toBuyer);
        emit Resolved(id, toProvider, toBuyer);
    }

    /// Buyer gets everything back if nothing was delivered by the deadline, or if a dispute was left unresolved for RESOLVE_TIMEOUT.
    function refund(bytes32 id) external nonReentrant {
        Task storage t = tasks[id];
        if (msg.sender != t.buyer) revert NotBuyer();
        if (t.status == Status.Open) { if (block.timestamp <= t.deadline) revert TooEarly(); }
        else if (t.status == Status.Disputed) { if (block.timestamp < t.disputedAt + RESOLVE_TIMEOUT) revert TooEarly(); }
        else revert BadState();
        t.status = Status.Refunded;
        _push(t.token, t.buyer, t.amount);
        emit Refunded(id, t.amount);
    }

    /// The provider can hand the money back before delivering.
    function providerRefund(bytes32 id) external nonReentrant {
        Task storage t = tasks[id];
        if (msg.sender != t.provider) revert NotProvider();
        if (t.status != Status.Open) revert BadState();
        t.status = Status.Refunded;
        _push(t.token, t.buyer, t.amount);
        emit Refunded(id, t.amount);
    }

    function _pull(address token, address from, uint256 amount) private {
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20.transferFrom, (from, address(this), amount)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }
    function _push(address token, address to, uint256 amount) private {
        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }
}
