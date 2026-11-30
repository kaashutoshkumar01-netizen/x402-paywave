// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// OPTIONAL stretch: an on-chain log of paid API calls.
/// Patterns taken from the Pick A Side course: custom errors, checks-then-effects, events for the UI.
/// The seller server (owner) records a receipt after each paid call; anyone can read them.
contract ReceiptLog {
    struct Receipt {
        address buyer;
        string route;
        uint256 amountMicroUsdc; // USDC has 6 decimals: 1000 = $0.001
        bytes32 commitment;      // SHA-256(nonce || response body); proves what was delivered without revealing it
        uint256 timestamp;
    }

    error NotOwner();

    address public immutable owner;
    Receipt[] public receipts;

    event ReceiptRecorded(
        uint256 indexed index,
        address indexed buyer,
        string route,
        uint256 amountMicroUsdc,
        bytes32 commitment,
        uint256 timestamp
    );

    constructor() {
        owner = msg.sender;
    }

    function recordReceipt(address buyer, string calldata route, uint256 amountMicroUsdc, bytes32 commitment) external {
        if (msg.sender != owner) revert NotOwner();
        uint256 index = receipts.length;
        receipts.push(Receipt(buyer, route, amountMicroUsdc, commitment, block.timestamp));
        emit ReceiptRecorded(index, buyer, route, amountMicroUsdc, commitment, block.timestamp);
    }

    /// Paged read (Pick A Side getPolls pattern): one call returns up to `limit` receipts.
    function getReceipts(uint256 offset, uint256 limit) external view returns (Receipt[] memory page) {
        uint256 total = receipts.length;
        if (offset >= total) return new Receipt[](0);
        uint256 end = offset + limit > total ? total : offset + limit;
        page = new Receipt[](end - offset);
        for (uint256 i = offset; i < end; i++) page[i - offset] = receipts[i];
    }

    function getReceiptCount() external view returns (uint256) {
        return receipts.length;
    }
}
