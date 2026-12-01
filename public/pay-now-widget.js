
(() => {
  if (document.getElementById("pw-direct-pay-widget")) return;
  const railway = location.hostname.endsWith(".up.railway.app");
  const box = document.createElement("section");
  box.id = "pw-direct-pay-widget";
  box.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:99999;background:#101827;color:#fff;border:1px solid #42516a;border-radius:14px;padding:16px;width:min(340px,calc(100vw - 52px));box-shadow:0 8px 32px #0008;font:14px system-ui";
  box.innerHTML = `
    <div style="font-weight:700;font-size:17px;margin-bottom:10px">Paywave · ${railway ? "Railway" : "Ubuntu"} Pay Now</div>
    <label style="display:block;margin-bottom:6px">API route</label>
    <select id="pw-route" style="width:100%;padding:9px;margin-bottom:9px;border-radius:7px">
      <option value="/v1/data/validate">Data validation</option>
      <option value="/v1/data/stats">Data statistics</option>
    </select>
    <label style="display:block;margin-bottom:6px">Query (optional)</label>
    <input id="pw-query" placeholder="type=email&value=demo@example.com" style="box-sizing:border-box;width:100%;padding:9px;margin-bottom:10px;border-radius:7px;border:0">
    <button id="pw-pay" style="width:100%;padding:11px;background:#19a875;color:white;border:0;border-radius:8px;font-weight:700;cursor:pointer">Pay Now</button>
    <div id="pw-result" style="margin-top:10px;overflow-wrap:anywhere;line-height:1.5">Payment uses the existing local Hardhat 31338 wallet.</div>
    <button id="pw-close" style="margin-top:8px;background:transparent;color:#cbd5e1;border:0;cursor:pointer">Close</button>`;
  document.body.appendChild(box);
  const result = box.querySelector("#pw-result");
  const pay = box.querySelector("#pw-pay");
  box.querySelector("#pw-close").onclick = () => box.remove();

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  pay.onclick = async () => {
    if (!confirm("Start a payment using the configured Paywave buyer wallet?")) return;
    pay.disabled = true;
    result.textContent = "Starting payment…";
    try {
      const route = box.querySelector("#pw-route").value;
      const raw = box.querySelector("#pw-query").value.trim();
      const query = {};
      if (raw) {
        for (const [k,v] of new URLSearchParams(raw)) query[k] = v;
      }

      let response, data;
      if (railway) {
        response = await fetch("/payment-requests", {
          method: "POST", headers: {"Content-Type":"application/json"},
          body: JSON.stringify({path:route, query})
        });
      } else {
        response = await fetch("/admin/local-payments", {
          method: "POST", credentials:"same-origin",
          headers: {"Content-Type":"application/json"},
          body: JSON.stringify({path:route, query})
        });
      }
      data = await response.json();
      if (!response.ok) throw Error(data.error || `HTTP ${response.status}`);
      const id = data.id || data.request?.id;
      if (!id) throw Error("Server did not return a payment request ID");
      result.textContent = `Request ${id} created. Waiting for payment…`;

      for (let i=0; i<90; i++) {
        await sleep(2000);
        const url = railway ? `/payment-requests/${encodeURIComponent(id)}` :
          `/admin/local-payments/${encodeURIComponent(id)}`;
        const statusResponse = await fetch(url, {credentials:"same-origin"});
        const state = await statusResponse.json();
        if (!statusResponse.ok) throw Error(state.error || "Could not retrieve payment status");
        const item = state.request || state;
        const status = item.localStatus || item.status || "pending";
        result.innerHTML = `Status: <b>${status}</b><br>` +
          (item.message || item.message === "" ? String(item.message) : "Payment is being processed.");
        if (item.transactionHash) {
          const hash = document.createElement("div");
          hash.style.cssText = "margin-top:8px;word-break:break-all";
          hash.textContent = "Transaction: " + item.transactionHash;
          result.appendChild(hash);
        }
        if (["paid","failed","rejected","expired","payment_failed","payment_uncertain"].includes(status)) break;
      }
    } catch (e) {
      result.textContent = "Payment error: " + (e.message || e);
    } finally {
      pay.disabled = false;
    }
  };
})();
