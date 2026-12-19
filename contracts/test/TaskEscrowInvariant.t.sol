// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {TaskEscrow} from "../TaskEscrow.sol";

interface IVm { function prank(address) external; function warp(uint256) external; }

contract InvToken {
    mapping(address => uint256) public balanceOf; mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { require(balanceOf[msg.sender] >= a); balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) { require(balanceOf[f] >= a && allowance[f][msg.sender] >= a); allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true; }
}

/// Random sequences of honest and dishonest actions. Reverts are expected and ignored; the invariants must hold after EVERY sequence.
contract EscrowHandler {
    IVm constant vm = IVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    TaskEscrow public esc; InvToken public tok;
    address public verifier; address[2] public buyers; address[2] public providers; address public stranger = address(0xBAD);
    bytes32[6] public ids;
    uint8[6] public last;          // last seen status per id
    bool public badTransition;     // a status change that the state machine forbids
    uint256 public calls; uint256 public okCalls;

    constructor(TaskEscrow e, InvToken t, address v, address[2] memory b, address[2] memory p) {
        esc = e; tok = t; verifier = v; buyers = b; providers = p;
        for (uint256 i = 0; i < 6; i++) ids[i] = keccak256(abi.encode("id", i));
    }
    function _id(uint256 s) internal view returns (bytes32) { return ids[s % 6]; }
    function _who(uint256 s) internal view returns (address) { // buyer, provider, verifier or a stranger
        uint256 k = s % 7; return k < 2 ? buyers[k] : k < 4 ? providers[k - 2] : k == 4 ? verifier : stranger;
    }
    function _track() internal {
        for (uint256 i = 0; i < 6; i++) {
            uint8 now_ = uint8(esc.getTask(ids[i]).status); uint8 was = last[i];
            if (now_ != was) {
                bool legal = (was == 0 && now_ == 1) || (was == 1 && (now_ == 2 || now_ == 5)) || (was == 2 && (now_ == 3 || now_ == 4)) || (was == 3 && (now_ == 4 || now_ == 5));
                if (!legal) badTransition = true;
                last[i] = now_;
            }
        }
    }
    function _done(bool ok) internal { calls++; if (ok) okCalls++; _track(); }

    function open(uint256 idS, uint256 buyerS, uint256 provS, uint256 amount, uint256 dur) external {
        address b = buyers[buyerS % 2];
        vm.prank(b);
        try esc.open(_id(idS), providers[provS % 2], address(tok), 1 + amount % 1e9, uint64(block.timestamp + 1 + dur % 30 days)) { _done(true); } catch { _done(false); }
    }
    function confirm(uint256 idS, uint256 whoS) external { vm.prank(_who(whoS)); try esc.confirmDelivery(_id(idS), keccak256(abi.encode(idS, calls))) { _done(true); } catch { _done(false); } }
    function release(uint256 idS, uint256 whoS) external { vm.prank(_who(whoS)); try esc.release(_id(idS)) { _done(true); } catch { _done(false); } }
    function dispute(uint256 idS, uint256 whoS) external { vm.prank(_who(whoS)); try esc.dispute(_id(idS)) { _done(true); } catch { _done(false); } }
    function resolve(uint256 idS, uint256 whoS, uint256 split) external {
        bytes32 id = _id(idS); uint256 amt = esc.getTask(id).amount;
        vm.prank(_who(whoS)); try esc.resolve(id, amt == 0 ? split : split % (amt + 2)) { _done(true); } catch { _done(false); } // sometimes above the amount on purpose
    }
    function refund(uint256 idS, uint256 whoS) external { vm.prank(_who(whoS)); try esc.refund(_id(idS)) { _done(true); } catch { _done(false); } }
    function providerRefund(uint256 idS, uint256 whoS) external { vm.prank(_who(whoS)); try esc.providerRefund(_id(idS)) { _done(true); } catch { _done(false); } }
    function wait(uint256 secs) external { vm.warp(block.timestamp + secs % 20 days); _done(false); }
    function idAt(uint256 i) external view returns (bytes32) { return ids[i]; }
}

/// Run: cd contracts && forge test --match-contract TaskEscrowInvariant   (runs/depth in foundry.toml)
contract TaskEscrowInvariant {
    IVm constant vm = IVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    TaskEscrow esc; InvToken tok; EscrowHandler h;
    address[2] buyers = [address(0xB0B), address(0xB0B2)]; address[2] providers = [address(0xA11CE), address(0xA11CE2)];
    address constant VERIFIER = address(0xFE41F1E4); uint256 constant MINT = 1e15; uint256 minted;

    function setUp() public {
        vm.warp(1_000_000);
        esc = new TaskEscrow(VERIFIER, 1 days); tok = new InvToken();
        for (uint256 i = 0; i < 2; i++) { tok.mint(buyers[i], MINT); minted += MINT; vm.prank(buyers[i]); tok.approve(address(esc), type(uint256).max); }
        h = new EscrowHandler(esc, tok, VERIFIER, buyers, providers);
    }
    /// forge fuzzes ONLY the handler (no StdInvariant needed: forge reads this selector).
    function targetContracts() public view returns (address[] memory a) { a = new address[](1); a[0] = address(h); }

    function _held() internal view returns (uint256 sum) {
        for (uint256 i = 0; i < 6; i++) { TaskEscrow.Task memory t = esc.getTask(h.idAt(i)); if (t.status == TaskEscrow.Status.Open || t.status == TaskEscrow.Status.Delivered || t.status == TaskEscrow.Status.Disputed) sum += t.amount; }
    }

    /// Solvency: the escrow holds exactly the money of the tasks that are still unsettled. No more (stuck), no less (insolvent).
    function invariant_escrowBalanceEqualsUnsettledTasks() public view { require(tok.balanceOf(address(esc)) == _held(), "escrow balance != unsettled tasks"); }

    /// Conservation: no token is created or destroyed.
    function invariant_totalTokensConserved() public view {
        uint256 sum = tok.balanceOf(address(esc)) + tok.balanceOf(address(0xBAD)) + tok.balanceOf(VERIFIER);
        for (uint256 i = 0; i < 2; i++) sum += tok.balanceOf(buyers[i]) + tok.balanceOf(providers[i]);
        require(sum == minted, "tokens created or lost");
    }

    /// Only legal status changes ever happen; Released and Refunded are final.
    function invariant_onlyLegalStatusTransitions() public view { require(!h.badTransition(), "illegal status transition"); }

    /// A delivered task always carries a receipt hash and a delivery time; no task ever holds a zero amount.
    function invariant_taskRecordsAreConsistent() public view {
        for (uint256 i = 0; i < 6; i++) {
            TaskEscrow.Task memory t = esc.getTask(h.idAt(i));
            if (t.status == TaskEscrow.Status.None) continue;
            require(t.amount > 0 && t.buyer != address(0) && t.provider != address(0), "bad record");
            if (t.status == TaskEscrow.Status.Delivered) require(t.receiptHash != bytes32(0) && t.deliveredAt != 0, "delivered without a receipt");
            if (t.status == TaskEscrow.Status.Disputed) require(t.disputedAt != 0, "disputed without a time");
        }
    }

    /// Strangers and the verifier never end up with money they were not given (the verifier only decides; the stranger only calls).
    function invariant_outsidersNeverHoldTokens() public view { require(tok.balanceOf(address(0xBAD)) == 0 && tok.balanceOf(VERIFIER) == 0, "an outsider got tokens"); }
}
