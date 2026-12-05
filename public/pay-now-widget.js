(() => {
  if (document.querySelector("[data-pw-pay]")) return;

  const mount = document.getElementById("paynow-mount"); // dashboard card; without it the old floating box is used
  const box = mount || document.createElement("section");
  box.setAttribute("data-pw-pay", "1");
  if (mount) {
    box.innerHTML = `
    <div class="pn-head"><span class="ico">${window.PW_ICONS ? window.PW_ICONS.svg("bolt") : ""}</span><div><h2>Pay Now</h2><div class="label">Start a payment for any API</div></div></div>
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
    <div id="pw-result" class="pn-result">Payment uses the existing local Hardhat 31338 wallet.</div>
  `;
  } else {
    box.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:99999;background:#111827;color:white;padding:18px;border:1px solid #475569;border-radius:14px;width:310px;box-shadow:0 8px 30px #0008;font:14px Arial";
    box.innerHTML = `
    <div style="font-size:17px;font-weight:bold;margin-bottom:12px">Paywave · Pay Now</div>
    <label>API route</label>
    <select id="pw-route" style="width:100%;padding:8px;margin:5px 0 10px">
      <option value="/v1/data/validate">Data validation</option>
      <option value="/v1/data/stats">Data statistics</option>
    </select>
    <div id="pw-validation-fields">
      <label>Validation type</label>
      <select id="pw-type" style="width:100%;padding:8px;margin:5px 0 10px">
        <option>email</option><option>url</option><option>ipv4</option>
        <option>uuid</option><option>json</option><option>evm_address</option>
        <option>iban</option><option>card_luhn</option>
      </select>
      <label>Value to validate</label>
      <input id="pw-value" value="ada@example.com" style="box-sizing:border-box;width:100%;padding:8px;margin:5px 0 10px">
    </div>
    <button id="pw-pay" style="width:100%;padding:11px;background:#16a34a;color:white;border:0;border-radius:8px;font-weight:bold;cursor:pointer">Pay Now</button>
    <div id="pw-result" style="margin-top:12px;overflow-wrap:anywhere;line-height:1.5">Payment uses the existing local Hardhat 31338 wallet.</div>
    <button id="pw-close" style="margin-top:10px;background:transparent;color:#cbd5e1;border:0;cursor:pointer">Close</button>
  `;
  }
  if (!mount) document.body.appendChild(box);

  const $ = id => document.getElementById(id);
  const result = $("pw-result");
  const button = $("pw-pay");
  const railway = location.hostname.endsWith(".up.railway.app");

  if ($("pw-close")) $("pw-close").onclick = () => box.remove();
  $("pw-route").onchange = () => {
    $("pw-validation-fields").style.display =
      $("pw-route").value === "/v1/data/validate" ? "block" : "none";
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  button.onclick = async () => {
    button.disabled = true;
    result.textContent = "Creating payment request...";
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
      const createUrl = railway ? "/payment-requests" : "/admin/local-payments";
      const created = await fetch(createUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ path, query })
      });
      const initial = await created.json();
      if (!created.ok) throw new Error(initial.error || initial.message || "Request creation failed");

      const id = initial.id || initial.request?.id;
      if (!id) throw new Error("Server did not return a payment request ID.");

      result.textContent = "Status: pending — waiting for automatic Ubuntu payment execution.";

      for (let i = 0; i < 90; i++) {
        await sleep(2000);
        const endpoint = railway
          ? `/payment-requests/${encodeURIComponent(id)}`
          : `/admin/local-payments/${encodeURIComponent(id)}`;

        const response = await fetch(endpoint, { credentials: "same-origin" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not retrieve payment status");

        const item = data.request || data;
        const status = item.localStatus || item.status || "pending";
        const tx = item.transactionHash || item.txHash || "";
        result.textContent = `Status: ${status}\n` +
          (tx ? `Transaction: ${tx}` : (item.message || "Payment is being processed."));

        if (status === "paid" || status === "failed" ||
            status === "rejected" || status === "expired" ||
            status === "payment_failed" || status === "payment_uncertain") break;
      }
    } catch (error) {
      result.textContent = `Error: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  };
})();
