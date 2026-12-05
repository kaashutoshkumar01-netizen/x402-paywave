import fs from "node:fs/promises";
import path from "node:path";

const FILE = path.resolve("data/payment-budget.json");
const LOCK = FILE + ".lock";
const DAILY_LIMIT = 100000;
const PER_PAYMENT_LIMIT = 20000;

const [action, requestId, amountText] = process.argv.slice(2);

async function acquireLock() {
  const deadline = Date.now() + 20000;

  while (Date.now() < deadline) {
    try {
      await fs.mkdir(LOCK);
      await fs.writeFile(path.join(LOCK, "owner"), `${process.pid}\n${Date.now()}`);
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;

      try {
        const stat = await fs.stat(LOCK);
        if (Date.now() - stat.mtimeMs > 120000) {
          await fs.rm(LOCK, { recursive: true, force: true });
          continue;
        }
      } catch {}

      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  throw new Error("Could not acquire budget lock; retry safely");
}

async function releaseLock() {
  await fs.rm(LOCK, { recursive: true, force: true });
}

async function main() {
  if (!["reserve", "settle", "release", "status"].includes(action)) {
    throw new Error("Invalid action");
  }

  await acquireLock();

  try {
    let data;
    try {
      data = JSON.parse(await fs.readFile(FILE, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      data = {};
    }

    const today = new Date().toISOString().slice(0, 10);
    if (data.date !== today) {
      const pending = Object.fromEntries(
        Object.entries(data.reservations ?? {}).filter(([, item]) => item.state === "reserved")
      );
      data.date = today;
      data.reservations = pending;
    }
    data.reservations ??= {};

    const entries = Object.values(data.reservations);
    const used = entries
      .filter(x => x.state !== "released")
      .reduce((n, x) => n + x.amountMicro, 0);

    if (action === "status") {
      console.log(JSON.stringify({
        date: today,
        dailyLimitMicro: DAILY_LIMIT,
        reservedMicro: used,
        remainingMicro: DAILY_LIMIT - used,
        reservations: entries.length
      }, null, 2));
      return;
    }

    if (!requestId || requestId.length > 150) {
      throw new Error("Invalid request ID");
    }

    if (action === "reserve") {
      if (!/^\d+$/.test(amountText || "")) throw new Error("Invalid amount");
      const amountMicro = Number(amountText);

      if (!Number.isSafeInteger(amountMicro) ||
          amountMicro <= 0 ||
          amountMicro > PER_PAYMENT_LIMIT) {
        throw new Error("Payment exceeds $0.02 per-payment limit");
      }

      if (data.reservations[requestId]) {
        throw new Error("Duplicate request: reservation already exists");
      }

      if (used + amountMicro > DAILY_LIMIT) {
        throw new Error("Persistent daily spending limit exceeded");
      }

      data.reservations[requestId] = {
        amountMicro,
        state: "reserved",
        createdAt: new Date().toISOString()
      };
    } else {
      const item = data.reservations[requestId];
      if (!item) throw new Error("Reservation not found");

      if (action === "settle") {
        if (!/^0x[a-fA-F0-9]{64}$/.test(amountText || "")) {
          throw new Error("Invalid transaction hash");
        }
        if (item.state !== "reserved") {
          throw new Error("Reservation is not in reserved state");
        }
        item.state = "settled";
        item.transactionHash = amountText;
        item.settledAt = new Date().toISOString();
      } else {
        if (item.state !== "reserved") {
          throw new Error("Only an unsettled reservation can be released");
        }
        item.state = "released";
        item.releasedAt = new Date().toISOString();
      }
    }

    const temp = FILE + ".tmp";
    await fs.writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
    await fs.rename(temp, FILE);

    console.log(action === "reserve"
      ? `BUDGET RESERVED: ${amountText} micro-USDC`
      : `BUDGET ${data.reservations[requestId].state.toUpperCase()}`);
  } finally {
    await releaseLock();
  }
}

main().catch(error => {
  console.error("BUDGET GUARD:", error.message);
  process.exit(1);
});
