import { useEffect, useMemo, useState } from "react";
import { useAccount, useConnect, useDisconnect, useReadContract, useSignMessage, useSwitchChain, useWalletClient, useWatchContractEvent } from "wagmi";
import { baseSepolia } from "wagmi/chains";
import { formatUnits } from "viem";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402HTTPClient } from "@x402/fetch";
import { erc20Abi, receiptLogAbi } from "./abi";
import { RECEIPT_LOG, SELLER_URL, USDC } from "./wagmi";

type PriceRow = { path: string; micro: number };
const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
const usd = (m: number | bigint) => `$${(Number(m) / 1e6).toFixed(4)}`;

export function App() {
  const { address, isConnected, chainId } = useAccount();
  const { connectors, connect, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const [toast, setToast] = useState("");
  const wrongChain = isConnected && chainId !== baseSepolia.id;

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(""), 4000); return () => clearTimeout(t); }, [toast]);

  return (
    <>
      <header>
        <div><h1>Paywave wallet</h1><p className="sub">wagmi + viem · Base Sepolia testnet · pay per request with x402</p></div>
        {isConnected ? (
          <div className="row"><span className="mono">{short(address!)}</span><button onClick={() => disconnect()}>Disconnect</button></div>
        ) : (
          <button className="primary" disabled={isPending} onClick={() => connect({ connector: connectors[0] })}>{isPending ? "Connecting…" : "Connect MetaMask"}</button>
        )}
      </header>
      <main>
        {wrongChain && <div className="card"><span className="no">Wrong network.</span> <button className="primary" onClick={() => switchChain({ chainId: baseSepolia.id })}>Switch to Base Sepolia</button></div>}
        {!isConnected && <div className="card"><h2>Welcome</h2><p className="muted">Use a throwaway TEST wallet only. Get free test USDC at faucet.circle.com (Base Sepolia) and test ETH from any Base Sepolia faucet. Never use a wallet that holds real funds, and never share your recovery phrase.</p></div>}
        {isConnected && !wrongChain && <><Balance address={address!} /><Pay address={address!} onToast={setToast} /><Refund onToast={setToast} /></>}
        {RECEIPT_LOG && <Receipts log={RECEIPT_LOG} onToast={setToast} />}
      </main>
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function Balance({ address }: { address: `0x${string}` }) {
  const { data, refetch } = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [address], query: { refetchInterval: 15_000 } });
  return (
    <section className="card"><h2>Test USDC balance</h2>
      <p style={{ fontSize: "1.5rem", color: "var(--gold)", fontWeight: 700 }}>{data === undefined ? "…" : `$${formatUnits(data, 6)}`}</p>
      <div className="row"><button onClick={() => refetch()}>Refresh</button><a href="https://faucet.circle.com" target="_blank" rel="noreferrer">Get test USDC</a></div>
      <p className="muted">No gas needed to pay: you sign a USDC authorization (EIP-3009) and the facilitator submits it.</p>
    </section>
  );
}

// Example inputs so every built-in service can be called from the page.
const EXAMPLE_QUERY: Record<string, string> = { "/v1/data/validate": "?type=email&value=ada@example.com", "/v1/finance/convert": "?amount=100&from=USD&to=INR", "/v1/ai/analyze": "?text=Paywave+is+great+and+fast", "/v1/maps/distance": "?lat1=12.97&lng1=77.59&lat2=28.61&lng2=77.2", "/v1/data/stats": "?values=4,8,15,16,23,42", "/v1/dev/inspect": "?kind=json&input=%7B%22a%22:1%7D","/v1/maps/geocode": "?q=Bengaluru","/v1/data/process": "?csv=name,score%0AAda,90%0ABo,70","/v1/automation/run": "?input=%20Hello%20World%20&steps=trim,slug","/v1/weather/current": "?city=Bengaluru","/v1/media/analyze": "?url=https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png","/v1/documents/analyze": "?text=Paywave+lets+any+API+owner+charge+per+request.","/v1/translate": "?text=Thank+you&to=es&from=en" };

// Pay for a call. The wallet only SIGNS (EIP-712); the x402 client retries the request with the PAYMENT-SIGNATURE header.
function Pay({ address, onToast }: { address: `0x${string}`; onToast: (s: string) => void }) {
  const { data: walletClient } = useWalletClient();
  const [prices, setPrices] = useState<PriceRow[]>([]);
  const [tier, setTier] = useState("");
  const [route, setRoute] = useState("/v1/data/stats");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ body?: unknown; tx?: string; commitment?: string; error?: string } | null>(null);

  useEffect(() => {
    fetch(`${SELLER_URL}/price`).then((r) => r.json()).then((d: { tier: string; prices: PriceRow[] }) => {
      setTier(d.tier);
      setPrices(d.prices);
    }).catch(() => setOut({ error: "Cannot reach the seller. Is `npm run seller` running?" }));
  }, []);

  const price = useMemo(() => prices.find((p) => p.path === route)?.micro, [prices, route]);

  async function pay() {
    if (!walletClient) return;
    setBusy(true); setOut(null);
    try {
      // Adapter: the x402 scheme needs { address, signTypedData }. wagmi's wallet client provides both.
      const signer = { address, signTypedData: (m: any) => walletClient.signTypedData(m) };
      const client = x402Client.fromConfig({
        schemes: [{ network: "eip155:*", client: new ExactEvmScheme(signer as any) }],
        spendControls: { maxAmountPerPayment: "$0.05" }, // browser safety cap per call
      });
      const fetchPaid = wrapFetchWithPayment(fetch, client);
      const res = await fetchPaid(`${SELLER_URL}${route}${EXAMPLE_QUERY[route] ?? ""}`);
      if (!res.ok) throw new Error(`Seller answered ${res.status}`);
      let tx: string | undefined;
      try { const r: any = await new x402HTTPClient(client).processResponse(res.clone()); tx = r?.header?.transaction || undefined; } catch { /* settlement header optional */ }
      const commitment = res.headers.get("X-Receipt-Commitment") ?? undefined;
      setOut({ body: await res.json(), tx, commitment });
      onToast("Paid and received data");
    } catch (e: any) {
      const m = String(e?.shortMessage ?? e?.message ?? e);
      setOut({ error: /reject|denied/i.test(m) ? "You rejected the signature in your wallet. Nothing was paid." : m });
    } finally { setBusy(false); }
  }

  return (
    <section className="card"><h2>Pay for a call</h2>
      <div className="row">
        <select value={route} onChange={(e) => setRoute(e.target.value)} aria-label="Route">{prices.map((p) => <option key={p.path} value={p.path}>{p.path}</option>)}</select>
        <span>{price !== undefined ? usd(price) : ""}</span><span className="muted">demand tier: {tier || "…"}</span>
        <button className="primary" disabled={busy || !price} onClick={pay}>{busy ? "Waiting for wallet…" : "Pay and call"}</button>
      </div>
      {out?.error && <p className="no">{out.error}</p>}
      {out?.tx && <p className="ok">Settled on-chain: <a href={`https://sepolia.basescan.org/tx/${out.tx}`} target="_blank" rel="noreferrer">{short(out.tx)}</a></p>}
      {out?.commitment && <p className="muted">Receipt commitment: <span className="mono">{out.commitment}</span></p>}
      {out?.body !== undefined && <pre>{JSON.stringify(out.body, null, 2)}</pre>}
    </section>
  );
}

// Ask for a refund: sign "paywave-refund:<entryId>:<commitment>" so the seller can check you are the payer.
function Refund({ onToast }: { onToast: (s: string) => void }) {
  const { signMessageAsync } = useSignMessage();
  const [entryId, setEntryId] = useState("");
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  async function request() {
    setMsg("");
    try {
      const p = await fetch(`${SELLER_URL}/ledger/proof/${entryId}`);
      if (!p.ok) return setMsg("Entry not found, or not in a block yet. Wait for the next block.");
      const { entry } = (await p.json()) as { entry: { id: number; commitment: string } };
      const signature = await signMessageAsync({ message: `paywave-refund:${entry.id}:${entry.commitment}` });
      const res = await fetch(`${SELLER_URL}/refunds/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ entryId: entry.id, reason, signature }) });
      const d = await res.json();
      setMsg(res.ok ? `Refund #${d.id} requested. The seller owner will review it.` : d.error ?? `Error ${res.status}`);
      if (res.ok) onToast("Refund requested");
    } catch (e: any) { setMsg(String(e?.shortMessage ?? e?.message ?? e)); }
  }
  return (
    <section className="card"><h2>Ask for a refund</h2>
      <p className="muted">Entry numbers are shown on the Blockchain page of the seller. Only the wallet that paid can ask.</p>
      <div className="row"><input placeholder="Entry #" value={entryId} onChange={(e) => setEntryId(e.target.value)} style={{ width: "6rem" }} /><input placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} style={{ flex: 1, minWidth: "10rem" }} /><button disabled={!entryId || reason.trim().length < 3} onClick={request}>Sign and request</button></div>
      {msg && <p>{msg}</p>}
    </section>
  );
}

// On-chain receipts: paged read (getReceipts) plus a live event watcher, as in the course's frontend lesson.
function Receipts({ log, onToast }: { log: `0x${string}`; onToast: (s: string) => void }) {
  const { data: count, refetch: refetchCount } = useReadContract({ address: log, abi: receiptLogAbi, functionName: "getReceiptCount" });
  const total = count === undefined ? 0 : Number(count);
  const offset = BigInt(Math.max(0, total - 10));
  const { data: page, refetch } = useReadContract({ address: log, abi: receiptLogAbi, functionName: "getReceipts", args: [offset, 10n], query: { enabled: count !== undefined } });
  useWatchContractEvent({ address: log, abi: receiptLogAbi, eventName: "ReceiptRecorded", onLogs: (logs) => { onToast(`New on-chain receipt #${String(logs[0].args.index)}`); refetchCount(); refetch(); } });
  const rows = page ? [...page].reverse() : [];
  return (
    <section className="card"><h2>Receipts on-chain ({total})</h2>
      <table><thead><tr><th>Time</th><th>Route</th><th>Buyer</th><th>Paid</th><th>Commitment</th></tr></thead>
        <tbody>{rows.length === 0 ? <tr><td colSpan={5} className="muted">No receipts yet</td></tr> : rows.map((r, i) => (
          <tr key={i}><td>{new Date(Number(r.timestamp) * 1000).toLocaleTimeString()}</td><td>{r.route}</td><td className="mono">{short(r.buyer)}</td><td>{usd(r.amountMicroUsdc)}</td><td className="mono">{short(r.commitment)}</td></tr>))}</tbody></table>
    </section>
  );
}
