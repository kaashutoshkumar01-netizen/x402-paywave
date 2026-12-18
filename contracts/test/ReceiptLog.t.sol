// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ReceiptLog} from "../ReceiptLog.sol";

interface Vm { function prank(address) external; function expectRevert(bytes4) external; }

// Run: forge test --use <solc 0.8.28> --via-ir --evm-version cancun   (with ReceiptLog.sol in src/)
contract ReceiptLogTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    ReceiptLog log;
    address stranger = address(0xBAD);
    address buyer = address(0xB0B);

    function setUp() public { log = new ReceiptLog(); }

    function testOwnerRecordsAndPagedRead() public {
        for (uint256 i = 0; i < 5; i++) log.recordReceipt(buyer, "/v1/data/stats", 1000 + i, bytes32(i + 1));
        require(log.getReceiptCount() == 5);
        ReceiptLog.Receipt[] memory page = log.getReceipts(1, 2);
        require(page.length == 2 && page[0].amountMicroUsdc == 1001 && page[1].commitment == bytes32(uint256(3)));
        require(log.getReceipts(9, 3).length == 0);
        require(log.getReceipts(3, 100).length == 2);
    }

    function testOnlyOwnerCanRecord() public {
        vm.expectRevert(ReceiptLog.NotOwner.selector);
        vm.prank(stranger);
        log.recordReceipt(buyer, "/x", 1, bytes32(uint256(1)));
    }
}
