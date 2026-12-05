(() => {
  if (document.querySelector("[data-pw-pay]")) return;

  const mount = document.getElementById("paynow-mount");
  const box = mount || document.createElement("section");
  box.setAttribute("data-pw-pay", "1");
  const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);

  if (!isLocal) {
    box.innerHTML = `
      <div class="pn-head"><span class="ico">↗</span><div><h2>Public Demo Pay</h2><div class="label">Send and receive on this public website</div></div></div>
      <p class="label">Demo only: no real money, wallet, Ubuntu approval or blockchain transaction.</p>
      <label for="pw-sender">Your sender handle</label>
      <input id="pw-sender" maxlength="32" placeholder="e.g. sender01">
      <label for="pw-recipient">Receiver handle</label>
      <input id="pw-recipient" maxlength="32" placeholder="e.g. receiver01">
      <label for="pw-amount">Amount (USD demo)</label>
      <input id="pw-amount" type="number" min="0.001" max="0.02" step="0.001" value="0.001">
      <label for="pw-note">Note (optional)</label>
      <input id="pw-note" maxlength="120" placeholder="Demo payment">
      <button id="pw-pay" class="primary pn-go">Send Demo Payment</button>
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
      const initial = await created.json();
      if (!created.ok) throw new Error(initial.error || initial.message || "Request creation failed");
      const id = initial.id || initial.request?.id;
      if (!id) throw new Error("Server did not return a payment request ID.");

      result.textContent = "Local payment queued for automatic execution...";
      for (let i = 0; i < 90; i++) {
        await sleep(2000);
        const response = await fetch(`/admin/local-payments/${encodeURIComponent(id)}`, { credentials: "same-origin" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not retrieve payment status");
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
