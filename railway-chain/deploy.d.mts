export type Rpc = (method: string, params?: unknown[]) => Promise<any>;

export function rpcCall(url: string): Rpc;

export function deployMockUsdc(
  rpc: Rpc,
  deployer: string,
  mintTo: string,
  mintMicro?: bigint
): Promise<string>;
