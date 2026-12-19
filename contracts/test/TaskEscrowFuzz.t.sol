// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TaskEscrow} from "../TaskEscrow.sol";

interface FVm { function prank(address) external; function warp(uint256) external; }

contract FuzzToken {
    mapping(address => uint256) public balanceOf; mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { require(balanceOf[msg.sender] >= a); balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) { require(balanceOf[f] >= a && allowance[f][msg.sender] >= a); allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true; }
}

/// Property (fuzz) tests for TaskEscrow. forge feeds random inputs (1000 runs per test, see foundry.toml).
/// Run: cd contracts && forge test --match-contract TaskEscrowFuzz
contract TaskEscrowFuzz {
    FVm constant vm = FVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    TaskEscrow esc; FuzzToken tok;
    address constant VERIFIER = address(0xFE41F1E4); address constant BUYER = address(0xB0B); address constant PROVIDER = address(0xA11CE);
    bytes32 constant ID = keccak256("task"); bytes32 constant RH = keccak256("receipt");
    uint64 constant WIN = 1 days; uint256 constant START = 1_000_000;

    function setUp() public {
        vm.warp(START);
        esc = new TaskEscrow(VERIFIER, WIN); tok = new FuzzToken();
        tok.mint(BUYER, type(uint128).max);
        vm.prank(BUYER); tok.approve(address(esc), type(uint256).max);
    }

    function _b(uint256 x, uint256 lo, uint256 hi) internal pure returns (uint256) { return lo + (x % (hi - lo + 1)); }
    function _open(uint256 amount) internal { vm.prank(BUYER); esc.open(ID, PROVIDER, address(tok), amount, uint64(block.timestamp + 1 hours)); }
    function _deliver(uint256 amount) internal { _open(amount); vm.prank(VERIFIER); esc.confirmDelivery(ID, RH); }
    function _ok(bytes memory data) internal returns (bool ok) { (ok,) = address(esc).call(data); }
    function _asOk(address who, bytes memory data) internal returns (bool ok) { vm.prank(who); ok = _ok(data); }

    function testFuzz_openHoldsExactlyTheAmount(uint256 a) public {
        uint256 amount = _b(a, 1, 1e15); uint256 before = tok.balanceOf(BUYER);
        _open(amount);
        require(tok.balanceOf(address(esc)) == amount && tok.balanceOf(BUYER) == before - amount);
        require(esc.getTask(ID).status == TaskEscrow.Status.Open && esc.getTask(ID).amount == amount);
    }

    function testFuzz_releasePaysProviderTheFullAmount(uint256 a, uint256 extra) public {
        uint256 amount = _b(a, 1, 1e15); _deliver(amount);
        vm.warp(block.timestamp + WIN + _b(extra, 0, 365 days));
        esc.release(ID); // anyone may call
        require(tok.balanceOf(PROVIDER) == amount && tok.balanceOf(address(esc)) == 0 && esc.getTask(ID).status == TaskEscrow.Status.Released);
    }

    function testFuzz_releaseBeforeTheWindowReverts(uint256 a, uint256 dt) public {
        _deliver(_b(a, 1, 1e15));
        vm.warp(block.timestamp + _b(dt, 0, WIN - 1));
        require(!_ok(abi.encodeCall(TaskEscrow.release, (ID))), "released too early");
    }

    function testFuzz_disputeOnlyInsideTheWindowAndOnlyByTheBuyer(uint256 a, uint256 dt, address who) public {
        _deliver(_b(a, 1, 1e15));
        uint256 t = _b(dt, 0, 2 * WIN);
        vm.warp(block.timestamp + t);
        bool ok = _asOk(who, abi.encodeCall(TaskEscrow.dispute, (ID)));
        require(ok == (who == BUYER && t < WIN), "dispute rule broken");
    }

    function testFuzz_resolveSplitConservesEveryToken(uint256 a, uint256 s) public {
        uint256 amount = _b(a, 1, 1e15); uint256 toProvider = _b(s, 0, amount);
        _deliver(amount); vm.prank(BUYER); esc.dispute(ID);
        uint256 buyerBefore = tok.balanceOf(BUYER);
        vm.prank(VERIFIER); esc.resolve(ID, toProvider);
        require(tok.balanceOf(PROVIDER) == toProvider, "provider share");
        require(tok.balanceOf(BUYER) == buyerBefore + (amount - toProvider), "buyer share");
        require(tok.balanceOf(address(esc)) == 0, "dust left in escrow");
        require(esc.getTask(ID).status == (toProvider == 0 ? TaskEscrow.Status.Refunded : TaskEscrow.Status.Released));
    }

    function testFuzz_resolveAboveTheAmountReverts(uint256 a, uint256 over) public {
        uint256 amount = _b(a, 1, 1e15); _deliver(amount); vm.prank(BUYER); esc.dispute(ID);
        require(!_asOk(VERIFIER, abi.encodeCall(TaskEscrow.resolve, (ID, amount + _b(over, 1, type(uint128).max)))), "paid out more than held");
    }

    function testFuzz_strangersCannotMoveMoney(address who, uint256 a, uint256 split) public {
        require(who != BUYER && who != PROVIDER && who != VERIFIER);
        uint256 amount = _b(a, 1, 1e15); _deliver(amount);
        require(!_asOk(who, abi.encodeCall(TaskEscrow.confirmDelivery, (ID, RH))), "stranger confirmed");
        require(!_asOk(who, abi.encodeCall(TaskEscrow.dispute, (ID))), "stranger disputed");
        require(!_asOk(who, abi.encodeCall(TaskEscrow.resolve, (ID, _b(split, 0, amount)))), "stranger resolved");
        require(!_asOk(who, abi.encodeCall(TaskEscrow.refund, (ID))), "stranger refunded");
        require(!_asOk(who, abi.encodeCall(TaskEscrow.providerRefund, (ID))), "stranger provider-refunded");
        require(tok.balanceOf(address(esc)) == amount, "escrow balance moved");
    }

    function testFuzz_verifierAndProviderCannotTakeTheBuyersRefund(uint256 a) public {
        _open(_b(a, 1, 1e15)); vm.warp(block.timestamp + 2 hours);
        require(!_asOk(VERIFIER, abi.encodeCall(TaskEscrow.refund, (ID))), "verifier refunded");
        require(!_asOk(PROVIDER, abi.encodeCall(TaskEscrow.refund, (ID))), "provider took refund path");
    }

    function testFuzz_deadlineMustBeInTheFutureAndWithin30Days(uint64 dl) public {
        vm.prank(BUYER);
        (bool ok,) = address(esc).call(abi.encodeCall(TaskEscrow.open, (ID, PROVIDER, address(tok), 1000, dl)));
        require(ok == (dl > block.timestamp && dl <= block.timestamp + 30 days), "deadline rule broken");
    }

    function testFuzz_noDeliveryByTheDeadlineGivesTheBuyerEverythingBack(uint256 a, uint256 late) public {
        uint256 amount = _b(a, 1, 1e15); uint256 before = tok.balanceOf(BUYER); _open(amount);
        vm.warp(block.timestamp + 1 hours + _b(late, 1, 100 days));
        vm.prank(BUYER); esc.refund(ID);
        require(tok.balanceOf(BUYER) == before && tok.balanceOf(address(esc)) == 0 && esc.getTask(ID).status == TaskEscrow.Status.Refunded);
    }

    function testFuzz_afterSettlementNothingMovesAgain(uint256 a, uint256 pick) public {
        uint256 amount = _b(a, 1, 1e15); _deliver(amount);
        vm.warp(block.timestamp + WIN); esc.release(ID);
        uint256 provider = tok.balanceOf(PROVIDER);
        uint256 which = pick % 5;
        bool ok;
        if (which == 0) ok = _ok(abi.encodeCall(TaskEscrow.release, (ID)));
        else if (which == 1) ok = _asOk(BUYER, abi.encodeCall(TaskEscrow.refund, (ID)));
        else if (which == 2) ok = _asOk(VERIFIER, abi.encodeCall(TaskEscrow.resolve, (ID, amount)));
        else if (which == 3) ok = _asOk(PROVIDER, abi.encodeCall(TaskEscrow.providerRefund, (ID)));
        else ok = _asOk(BUYER, abi.encodeCall(TaskEscrow.dispute, (ID)));
        require(!ok, "a settled task moved again");
        require(tok.balanceOf(PROVIDER) == provider && tok.balanceOf(address(esc)) == 0);
    }

    function testFuzz_unresolvedDisputeLetsTheBuyerRefundOnlyAfter14Days(uint256 a, uint256 dt) public {
        uint256 amount = _b(a, 1, 1e15); _deliver(amount); vm.prank(BUYER); esc.dispute(ID);
        uint256 t = _b(dt, 0, 30 days); vm.warp(block.timestamp + t);
        bool ok = _asOk(BUYER, abi.encodeCall(TaskEscrow.refund, (ID)));
        require(ok == (t >= 14 days), "refund timing rule broken");
    }
}
