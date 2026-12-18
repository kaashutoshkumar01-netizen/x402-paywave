// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TaskEscrow} from "../TaskEscrow.sol";

interface Vm { function prank(address) external; function warp(uint256) external; function expectRevert(bytes4) external; }

contract MockUSDC {
    mapping(address => uint256) public balanceOf; mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { require(balanceOf[msg.sender] >= a); balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) { require(balanceOf[f] >= a && allowance[f][msg.sender] >= a); allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true; }
}

// Run: forge test --use /tmp/solc/solc --via-ir --evm-version cancun   (TaskEscrow.sol in src/, this file in test/)
contract TaskEscrowTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    TaskEscrow esc; MockUSDC usdc;
    address verifier = address(0xFE41F1E4); address buyer = address(0xB0B); address provider = address(0xA11CE); address stranger = address(0xBAD);
    bytes32 constant ID = keccak256("task-1"); bytes32 constant RH = keccak256("receipt");
    uint256 constant AMT = 10_000; uint64 constant WIN = 1 days;

    function setUp() public {
        vm.warp(1_000_000);
        esc = new TaskEscrow(verifier, WIN); usdc = new MockUSDC();
        usdc.mint(buyer, 1_000_000);
        vm.prank(buyer); usdc.approve(address(esc), type(uint256).max);
    }
    function _open() internal { vm.prank(buyer); esc.open(ID, provider, address(usdc), AMT, uint64(block.timestamp + 1 hours)); }
    function _deliver() internal { _open(); vm.prank(verifier); esc.confirmDelivery(ID, RH); }
    function _status() internal view returns (TaskEscrow.Status) { return esc.getTask(ID).status; }

    function testOpenHoldsFunds() public { _open(); require(usdc.balanceOf(address(esc)) == AMT && usdc.balanceOf(buyer) == 1_000_000 - AMT); require(_status() == TaskEscrow.Status.Open); }
    function testHappyPathReleaseAfterWindow() public {
        _deliver();
        vm.warp(block.timestamp + WIN);
        vm.prank(stranger); esc.release(ID);
        require(usdc.balanceOf(provider) == AMT && usdc.balanceOf(address(esc)) == 0 && _status() == TaskEscrow.Status.Released);
        require(esc.getTask(ID).receiptHash == RH);
    }
    function testReleaseTooEarlyReverts() public { _deliver(); vm.expectRevert(TaskEscrow.TooEarly.selector); esc.release(ID); }
    function testReleaseTwiceReverts() public { _deliver(); vm.warp(block.timestamp + WIN); esc.release(ID); vm.expectRevert(TaskEscrow.BadState.selector); esc.release(ID); }
    function testOnlyVerifierConfirms() public { _open(); vm.prank(stranger); vm.expectRevert(TaskEscrow.NotVerifier.selector); esc.confirmDelivery(ID, RH); }
    function testConfirmAfterDeadlineReverts() public { _open(); vm.warp(block.timestamp + 2 hours); vm.prank(verifier); vm.expectRevert(TaskEscrow.TooLate.selector); esc.confirmDelivery(ID, RH); }
    function testZeroReceiptHashReverts() public { _open(); vm.prank(verifier); vm.expectRevert(TaskEscrow.BadInput.selector); esc.confirmDelivery(ID, bytes32(0)); }
    function testDoubleOpenReverts() public { _open(); vm.prank(buyer); vm.expectRevert(TaskEscrow.BadState.selector); esc.open(ID, provider, address(usdc), AMT, uint64(block.timestamp + 1 hours)); }
    function testBadOpenInputs() public {
        vm.prank(buyer); vm.expectRevert(TaskEscrow.BadInput.selector); esc.open(ID, provider, address(usdc), 0, uint64(block.timestamp + 1 hours));
        vm.prank(buyer); vm.expectRevert(TaskEscrow.BadInput.selector); esc.open(ID, provider, address(usdc), AMT, uint64(block.timestamp));
        vm.prank(buyer); vm.expectRevert(TaskEscrow.BadInput.selector); esc.open(ID, provider, address(usdc), AMT, uint64(block.timestamp + 31 days));
        vm.prank(buyer); vm.expectRevert(TaskEscrow.BadInput.selector); esc.open(ID, address(0), address(usdc), AMT, uint64(block.timestamp + 1 hours));
    }
    function testOpenWithoutFundsReverts() public { vm.prank(stranger); vm.expectRevert(TaskEscrow.TransferFailed.selector); esc.open(ID, provider, address(usdc), AMT, uint64(block.timestamp + 1 hours)); }

    function testDisputeThenSplit() public {
        _deliver(); vm.prank(buyer); esc.dispute(ID); require(_status() == TaskEscrow.Status.Disputed);
        vm.prank(verifier); esc.resolve(ID, 4_000);
        require(usdc.balanceOf(provider) == 4_000 && usdc.balanceOf(buyer) == 1_000_000 - AMT + 6_000 && usdc.balanceOf(address(esc)) == 0);
    }
    function testResolveFullRefundMarksRefunded() public { _deliver(); vm.prank(buyer); esc.dispute(ID); vm.prank(verifier); esc.resolve(ID, 0); require(_status() == TaskEscrow.Status.Refunded && usdc.balanceOf(buyer) == 1_000_000); }
    function testResolveCannotExceedAmount() public { _deliver(); vm.prank(buyer); esc.dispute(ID); vm.prank(verifier); vm.expectRevert(TaskEscrow.BadInput.selector); esc.resolve(ID, AMT + 1); }
    function testOnlyVerifierResolves() public { _deliver(); vm.prank(buyer); esc.dispute(ID); vm.prank(buyer); vm.expectRevert(TaskEscrow.NotVerifier.selector); esc.resolve(ID, 0); }
    function testOnlyBuyerDisputes() public { _deliver(); vm.prank(stranger); vm.expectRevert(TaskEscrow.NotBuyer.selector); esc.dispute(ID); }
    function testDisputeAfterWindowReverts() public { _deliver(); vm.warp(block.timestamp + WIN); vm.prank(buyer); vm.expectRevert(TaskEscrow.TooLate.selector); esc.dispute(ID); }
    function testDisputedCannotBeReleased() public { _deliver(); vm.prank(buyer); esc.dispute(ID); vm.warp(block.timestamp + 10 days); vm.expectRevert(TaskEscrow.BadState.selector); esc.release(ID); }

    function testRefundAfterDeadlineWhenUndelivered() public {
        _open(); vm.prank(buyer); vm.expectRevert(TaskEscrow.TooEarly.selector); esc.refund(ID);
        vm.warp(block.timestamp + 1 hours + 1); vm.prank(buyer); esc.refund(ID);
        require(usdc.balanceOf(buyer) == 1_000_000 && _status() == TaskEscrow.Status.Refunded);
    }
    function testOnlyBuyerRefunds() public { _open(); vm.warp(block.timestamp + 2 hours); vm.prank(stranger); vm.expectRevert(TaskEscrow.NotBuyer.selector); esc.refund(ID); }
    function testDeliveredCannotBeRefunded() public { _deliver(); vm.warp(block.timestamp + 5 days); vm.prank(buyer); vm.expectRevert(TaskEscrow.BadState.selector); esc.refund(ID); }
    function testUnresolvedDisputeEscapeHatch() public {
        _deliver(); vm.prank(buyer); esc.dispute(ID);
        vm.warp(block.timestamp + 13 days); vm.prank(buyer); vm.expectRevert(TaskEscrow.TooEarly.selector); esc.refund(ID);
        vm.warp(block.timestamp + 2 days); vm.prank(buyer); esc.refund(ID);
        require(usdc.balanceOf(buyer) == 1_000_000);
    }
    function testProviderCanRefundBeforeDelivery() public { _open(); vm.prank(provider); esc.providerRefund(ID); require(usdc.balanceOf(buyer) == 1_000_000); }
    function testProviderRefundNotAfterDelivery() public { _deliver(); vm.prank(provider); vm.expectRevert(TaskEscrow.BadState.selector); esc.providerRefund(ID); }
    function testStrangerCannotProviderRefund() public { _open(); vm.prank(stranger); vm.expectRevert(TaskEscrow.NotProvider.selector); esc.providerRefund(ID); }
    function testConstructorGuards() public { vm.expectRevert(TaskEscrow.BadInput.selector); new TaskEscrow(address(0), WIN); vm.expectRevert(TaskEscrow.BadInput.selector); new TaskEscrow(verifier, 8 days); }
}
