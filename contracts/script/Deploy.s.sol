// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MockUSDC} from "../MockUSDC.sol";
import {ReceiptLog} from "../ReceiptLog.sol";
import {TaskEscrow} from "../TaskEscrow.sol";

interface ScriptVm {
    function envUint(string calldata) external returns (uint256);
    function envOr(string calldata, uint256) external returns (uint256);
    function envOr(string calldata, address) external returns (address);
    function envOr(string calldata, bool) external returns (bool);
    function envOr(string calldata, string calldata) external returns (string memory);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// Foundry deploy script for Paywave (testnet / local only).
///   forge script script/Deploy.s.sol --rpc-url <url> --private-key <key> --broadcast
/// Env (all optional unless noted):
///   DEPLOY_MOCK_USDC=true   deploy a MockUSDC (local chain or a rehearsal). On a public testnet use the real Circle USDC instead.
///   MOCK_HOLDER=<addr>      first holder of the mock tokens (required with DEPLOY_MOCK_USDC)
///   MOCK_SUPPLY=<micro>     default 1_000_000 USDC (1e12 micro)
///   MOCK_NAME / MOCK_SYMBOL default "USDC" / "USDC"
///   DEPLOY_RECEIPT_LOG=true (default) | DEPLOY_ESCROW=true (default)
///   ESCROW_VERIFIER=<addr>  the dedicated verifier address for TaskEscrow (required when DEPLOY_ESCROW=true)
///   ESCROW_WINDOW=<sec>     challenge window, default 3600
/// Refuses to run on a mainnet chain id.
contract DeployPaywave {
    ScriptVm constant vm = ScriptVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    event Deployed(string what, address at);

    function run() external {
        uint256 id = block.chainid;
        require(id != 1 && id != 10 && id != 56 && id != 137 && id != 8453 && id != 42161 && id != 43114, "mainnet chain id: Paywave contracts are testnet only");

        bool mock = vm.envOr("DEPLOY_MOCK_USDC", false);
        bool log = vm.envOr("DEPLOY_RECEIPT_LOG", true);
        bool escrow = vm.envOr("DEPLOY_ESCROW", true);
        // The broadcaster (--private-key) becomes the deployer and the MockUSDC minter.
        vm.startBroadcast();
        if (mock) {
            address holder = vm.envOr("MOCK_HOLDER", address(0));
            require(holder != address(0), "set MOCK_HOLDER (who receives the mock tokens)");
            uint256 supply = vm.envOr("MOCK_SUPPLY", uint256(1_000_000_000_000));
            MockUSDC t = new MockUSDC(vm.envOr("MOCK_NAME", "USDC"), vm.envOr("MOCK_SYMBOL", "USDC"), holder, supply);
            emit Deployed("MockUSDC", address(t));
        }
        if (log) { ReceiptLog r = new ReceiptLog(); emit Deployed("ReceiptLog", address(r)); }
        if (escrow) {
            address verifier = vm.envOr("ESCROW_VERIFIER", address(0));
            require(verifier != address(0), "set ESCROW_VERIFIER (a dedicated verifier address)");
            TaskEscrow e = new TaskEscrow(verifier, uint64(vm.envOr("ESCROW_WINDOW", uint256(3600))));
            emit Deployed("TaskEscrow", address(e));
        }
        vm.stopBroadcast();
    }
}
