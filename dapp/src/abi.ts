import { parseAbi } from "viem";

export const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

// Matches contracts/ReceiptLog.sol
export const receiptLogAbi = parseAbi([
  "function getReceiptCount() view returns (uint256)",
  "function getReceipts(uint256 offset, uint256 limit) view returns ((address buyer, string route, uint256 amountMicroUsdc, bytes32 commitment, uint256 timestamp)[])",
  "event ReceiptRecorded(uint256 indexed index, address indexed buyer, string route, uint256 amountMicroUsdc, bytes32 commitment, uint256 timestamp)",
]);
