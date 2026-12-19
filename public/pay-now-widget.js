(() => {
  if (document.querySelector("[data-pw-pay]")) return;

  const mount = document.getElementById("paynow-mount");
  const box = mount || document.createElement("section");
  box.setAttribute("data-pw-pay", "1");
  const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);

  if (!isLocal) {
    box.innerHTML = `
      <div class="pn-head"><span class="ico">↗</span><div><h2>Pay Now</h2><div class="label">Send and receive</div></div></div>
      <label for="pw-sender">Your sender handle</label>
      <input id="pw-sender" maxlength="32" placeholder="e.g. sender01">
      <label for="pw-recipient">Receiver handle</label>
      <input id="pw-recipient" maxlength="32" placeholder="e.g. receiver01">
      <label for="pw-amount">Amount (USD demo)</label>
      <input id="pw-amount" type="number" min="0.001" max="0.02" step="0.001" value="0.001">
      <label for="pw-note">Note (optional)</label>
      <input id="pw-note" maxlength="120" placeholder="Demo payment">
      <button id="pw-pay" class="primary pn-go">Pay Now</button>
      <div id="pw-result" class="pn-result" role="status" aria-live="polite">Public demo transfers are stored on Railway and completed automatically.</div>
      <hr>
      <h3>Receive Demo Payments</h3>
      <label for="pw-inbox-handle">Your receiver handle</label>
      <input id="pw-inbox-handle" maxlength="32" placeholder="e.g. receiver01">
      <button id="pw-inbox" type="button">View Received Payments</button>
      <div id="pw-inbox-result" class="pn-result" role="status" aria-live="polite"></div>
    `;
  } else {
    box.innerHTML = `
      <div class="pn-head"><span class="ico">⚡</span><div><h2>Local Pay Now</h2><div class="label">Ubuntu → Ubuntu · Hardhat 31338</div></div></div>
      <label for="pw-route">API route</label>
      <select id="pw-route">
        <option value="/v1/data/validate">Data validation</option>
        <option value="/v1/data/stats">Data statistics</option>
      </select>
      <div id="pw-validation-fields">
        <label for="pw-type">Validation type</label>
        <select id="pw-type">
          <option>email</option><option>url</option><option>ipv4</option>
          <option>uuid</option><option>json</option><option>evm_address</option>
          <option>iban</option><option>card_luhn</option>
        </select>
        <label for="pw-value">Value to validate</label>
        <input id="pw-value" value="ada@example.com">
      </div>
      <button id="pw-pay" class="primary pn-go">Pay Now</button>
      <div id="pw-result" class="pn-result">Uses the existing local Hardhat 31338 payment setup. No Railway approval.</div>
    `;
  }

  if (!mount) {
    box.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:99999;background:#102b2b;color:#e8ffff;padding:18px;border:1px solid #245454;border-radius:14px;width:min(340px,calc(100vw - 32px));box-shadow:0 8px 30px #0008;font:14px Arial";
    document.body.appendChild(box);
  }

  const $ = id => document.getElementById(id);
  const result = $("pw-result");
  const button = $("pw-pay");

  // Railway: when the server has CHAIN_PAY on, replace the demo form with a real test-token payment on a chain.
  // Two methods in one card: MetaMask (the user's wallet signs, default) and Automatic wallet (the server's test wallet pays).
  const short = a => a.slice(0, 8) + "…" + a.slice(-6);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const show = (out, p, dup) => {
    out.textContent = `PAID ON CHAIN — $${p.amountUsd} from ${short(p.sender)} to ${short(p.to)}\nConfirmed in block ${p.block} (chain ${p.chainId})\nTransaction: ${p.txHash}` + (p.explorerUrl ? `\n${p.explorerUrl}` : "") + (dup ? "\n(same payment as before, not counted again)" : "");
    if (typeof window.refreshDashboard === "function") window.refreshDashboard();
  };
  fetch("/chain-pay/config").then(r => r.json()).then(cfg => {
    if (!cfg || !cfg.enabled) return;
    // Keep Ubuntu and Railway payment networks strictly independent.
    // Ubuntu (localhost): the private chain 31338, or a public test network (Base Sepolia / Ethereum Sepolia) when its own .env says so.
    if (isLocal && ![31338, 84532, 11155111].includes(Number(cfg.chainId))) return;
    if (!isLocal && Number(cfg.chainId) !== 84532 && Number(cfg.chainId) !== 11155111) return; // hosted: Base Sepolia or Ethereum Sepolia (test tokens only)
    const mm = cfg.metamask, au = cfg.auto;
    box.innerHTML = `
      <div class="pn-head"><span class="ico">⛓</span><div><h2>Pay Now</h2><div class="label">${cfg.network} · test USDC</div></div></div>
      ${mm && au ? `<div class="label">Payment method</div>
      <div class="row" role="radiogroup" aria-label="Payment method">
        <label><input type="radio" name="cp-method" value="metamask" ${cfg.defaultMethod === "metamask" ? "checked" : ""}> MetaMask</label>
        <label><input type="radio" name="cp-method" value="auto" ${cfg.defaultMethod === "auto" ? "checked" : ""}> Automatic wallet</label></div>` : ""}
      <div id="cp-mm" ${mm ? "" : "hidden"}>
        ${mm ? `<div class="label">Pays to: <code>${short(mm.receiver)}</code> · you sign in MetaMask</div>` : ""}
      </div>
      <div id="cp-auto" ${au ? "" : "hidden"}>
        ${au ? `<div class="label">Server test wallet: <code>${short(au.sender)}</code>${au.senderBalanceUsd !== null ? " · balance $" + au.senderBalanceUsd : ""}</div>
        <label for="cp-to">Receiver wallet address</label>
        <input id="cp-to" maxlength="42" placeholder="0x…" autocomplete="off">` : ""}
      </div>
      <label for="cp-amount">Amount (test USDC, $${cfg.minUsd} to $${cfg.maxUsd})</label>
      <input id="cp-amount" type="number" min="${cfg.minUsd}" max="${cfg.maxUsd}" step="0.001" value="0.001">
      <button id="cp-pay" class="primary pn-go">Pay Now</button>
      <div id="cp-result" class="pn-result" role="status" aria-live="polite">Test tokens only. Use a throwaway test wallet, never your main wallet. A payment shows as paid only after the transaction is confirmed on chain.</div>`;
    const out = document.getElementById("cp-result"), btn = document.getElementById("cp-pay");
    const method = () => { const r = document.querySelector('input[name="cp-method"]:checked'); return r ? r.value : (mm ? "metamask" : "auto"); };
    const sync = () => { const m = method(); document.getElementById("cp-mm").hidden = !(mm && m === "metamask"); document.getElementById("cp-auto").hidden = !(au && m === "auto"); btn.textContent = m === "metamask" ? "Pay with MetaMask" : "Pay with automatic wallet"; };
    document.querySelectorAll('input[name="cp-method"]').forEach(r => r.onchange = sync); sync();
    let key = null; // one key per automatic payment attempt: a double click or retry can never pay twice
    const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, "");
    ["cp-to", "cp-amount"].forEach(id => { const el = document.getElementById(id); if (el) el.oninput = () => { key = null; }; });

    function pendingError(m) { const e = new Error(m); e.pending = true; return e; }
    async function payMetaMask() {
      if (!window.ethereum) throw new Error("MetaMask not found. Install it in this browser.");
      const [from] = await window.ethereum.request({ method: "eth_requestAccounts" });
      try { await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: mm.chainIdHex }] }); }
      catch (e) {
        if (e && e.code === 4902 && mm.rpcUrl) await window.ethereum.request({ method: "wallet_addEthereumChain", params: [{ chainId: mm.chainIdHex, chainName: cfg.network, nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: [mm.rpcUrl], blockExplorerUrls: mm.explorer ? [mm.explorer] : [] }] });
        else throw new Error("Switch MetaMask to " + cfg.network + " (chain " + cfg.chainId + ") and try again.");
      }
      const micro = Math.round(Number(document.getElementById("cp-amount").value) * 1e6);
      if (!Number.isInteger(micro) || micro < cfg.minUsd * 1e6 || micro > cfg.maxUsd * 1e6) throw new Error("Amount must be between $" + cfg.minUsd + " and $" + cfg.maxUsd);
      const data = "0xa9059cbb" + mm.receiver.toLowerCase().replace(/^0x/, "").padStart(64, "0") + micro.toString(16).padStart(64, "0");
      out.textContent = "Approve the transaction in MetaMask…";
      const txHash = await window.ethereum.request({ method: "eth_sendTransaction", params: [{ from, to: mm.token, data }] });
      out.textContent = "Sent. Waiting for confirmation…\n" + txHash;
      for (let i = 0; i < 40; i++) {
        const r = await fetch("/chain-pay/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ txHash }) });
        const d = await r.json();
        if (r.ok && d.payment) return show(out, d.payment, d.duplicate);
        if (r.status !== 404) throw new Error(d.error || "Verification failed");
        await wait(3000);
      }
      throw pendingError("Not confirmed yet after 2 minutes. It is NOT counted as paid until the chain confirms it.\nTransaction: " + txHash + "\nOpen Receipts & Proof later and press Verify on chain.");
    }
    async function payAuto() {
      key = key || newKey();
      const r = await fetch("/chain-pay", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ to: document.getElementById("cp-to").value.trim(), amountUsd: document.getElementById("cp-amount").value }) });
      const d = await r.json();
      if (!d.payment) throw new Error(d.error || "Payment failed");
      key = null;
      if (d.payment.status === "settled") return show(out, d.payment, d.duplicate);
      if (d.payment.status === "pending") throw pendingError("The transaction was sent but the chain has not confirmed it yet. It will be counted when it confirms.\n" + (d.payment.txHash ? "Transaction: " + d.payment.txHash + "\n" : "") + "Check Receipts & Proof in a minute.");
      throw new Error((d.payment.error || d.payment.status) + (d.payment.txHash ? "\nTransaction: " + d.payment.txHash : ""));
    }
    btn.onclick = async () => {
      btn.disabled = true; out.textContent = "Working…";
      try { await (method() === "metamask" ? payMetaMask() : payAuto()); }
      catch (e) { out.textContent = e && e.pending ? `PENDING — ${e.message}` : `NOT PAID — ${e.message || e}`; }
      finally { btn.disabled = false; }
    };
  }).catch(() => {});

  if (!isLocal) {
    button.onclick = async () => {
      button.disabled = true;
      result.textContent = "Sending demo payment...";
      try {
        const response = await fetch("/demo-transfers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sender: $("pw-sender").value.trim(),
            recipient: $("pw-recipient").value.trim(),
            amountUsd: $("pw-amount").value,
            note: $("pw-note").value.trim()
          })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Demo payment failed");
        const t = data.transfer;
        result.textContent =
          `SUCCESS — ${t.sender} paid ${t.recipient} $${t.amountUsd}\n` +
          `Sender: ${t.senderStatus} · Receiver: ${t.receiverStatus}\n` +
          `Receipt: ${t.receiptId}\n` +
          `No real money or blockchain transaction.`;
        $("pw-inbox-handle").value = t.recipient;
      } catch (error) {
        result.textContent = `Error: ${error.message}`;
      } finally {
        button.disabled = false;
      }
    };

    $("pw-inbox").onclick = async () => {
      const handle = $("pw-inbox-handle").value.trim();
      const out = $("pw-inbox-result");
      out.textContent = "Loading received payments...";
      try {
        const response = await fetch(`/demo-inbox?handle=${encodeURIComponent(handle)}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load inbox");
        if (!data.transfers.length) {
          out.textContent = `No demo payments received by ${handle}.`;
          return;
        }
        out.textContent = data.transfers.map(t =>
          `${t.createdAt} · ${t.sender} → ${t.recipient} · $${t.amountUsd} · ${t.receiverStatus} · ${t.receiptId}`
        ).join("\n");
      } catch (error) {
        out.textContent = `Error: ${error.message}`;
      }
    };
    return;
  }

  $("pw-route").onchange = () => {
    $("pw-validation-fields").style.display =
      $("pw-route").value === "/v1/data/validate" ? "block" : "none";
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  button.onclick = async () => {
    button.disabled = true;
    result.textContent = "Creating local payment...";
    const path = $("pw-route").value;
    const query = path === "/v1/data/validate"
      ? { type: $("pw-type").value, value: $("pw-value").value.trim() }
      : {};

    if (path === "/v1/data/validate" && !query.value) {
      result.textContent = "Enter a value to validate.";
      button.disabled = false;
      return;
    }

    try {
      const created = await fetch("/admin/local-payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ path, query })
      });
      const initial = await created.json().catch(() => ({}));
      if (created.status === 401 || created.status === 403) throw new Error("Please log in as admin first: open Provider, log in, then come back and press Pay Now.");
      if (created.status === 429) throw new Error("Too many requests. Wait a minute and try once.");
      if (!created.ok) throw new Error(initial.error || initial.message || "Request creation failed (HTTP " + created.status + ")");
      const id = initial.id || initial.request?.id;
      if (!id) throw new Error("Server did not return a payment request ID.");

      result.textContent = "Local payment queued for automatic execution...";
      for (let i = 0; i < 90; i++) {
        await sleep(2000);
        const response = await fetch(`/admin/local-payments/${encodeURIComponent(id)}`, { credentials: "same-origin" });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Could not retrieve payment status (HTTP " + response.status + ")");
        const item = data.request || data;
        const status = item.localStatus || item.status || "pending";
        result.textContent = `Status: ${status}\n` + (item.transactionHash || item.txHash || item.message || "");
        if (["paid", "failed", "rejected", "expired", "payment_failed", "payment_uncertain"].includes(status)) break;
      }
    } catch (error) {
      result.textContent = `Error: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  };
})();
