import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execSync } from "node:child_process";
import { encodeCommand, parseReply, parseRedisUrl, Redis, RedisLimiter } from "../src/redis.ts";
import { makeLimiters } from "../src/limiter.ts";

test("RESP encoding and parsing", () => {
  assert.equal(encodeCommand(["INCR", "a"]), "*2\r\n$4\r\nINCR\r\n$1\r\na\r\n");
  assert.deepEqual(parseReply(Buffer.from(":5\r\n")), [5, 4]);
  assert.deepEqual(parseReply(Buffer.from("$3\r\nabc\r\n")), ["abc", 9]);
  assert.deepEqual(parseReply(Buffer.from("$-1\r\n")), [null, 5]);
  assert.equal(parseReply(Buffer.from("$3\r\nab")), null); // incomplete
  assert.deepEqual(parseReply(Buffer.from("*2\r\n:1\r\n+OK\r\n"))![0], [1, "OK"]);
  assert.throws(() => parseReply(Buffer.from("-ERR bad\r\n")), /Redis error/);
  assert.deepEqual(parseRedisUrl("rediss://:pw@host:6380/2"), { host: "host", port: 6380, password: "pw", db: 2, tls: true });
});

let haveRedis = true;
try { execSync("which redis-server", { stdio: "ignore" }); } catch { haveRedis = false; }

test("RedisLimiter against a real redis-server (skipped when not installed)", { skip: !haveRedis }, async () => {
  const port = 46379;
  const srv = spawn("redis-server", ["--port", String(port), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 600));
  const r = new Redis(`redis://127.0.0.1:${port}`);
  try {
    assert.equal(await r.command(["PING"]), "PONG");
    const lim = new RedisLimiter(r, "t", 3, 400);
    const got = []; for (let i = 0; i < 5; i++) got.push(await lim.allow("ip1"));
    assert.deepEqual(got, [true, true, true, false, false]);
    assert.equal(await lim.allow("ip2"), true); // separate key
    await new Promise((x) => setTimeout(x, 500));
    assert.equal(await lim.allow("ip1"), true); // window expired
    // through the shared factory
    const { make, redis } = makeLimiters(`redis://127.0.0.1:${port}`);
    const l2 = make("login", 2, 5000, true);
    assert.deepEqual([await l2.allow("k"), await l2.allow("k"), await l2.allow("k")], [true, true, false]);
    redis!.close();
  } finally { r.close(); srv.kill(); }
});

test("memory fallback and fail-closed when Redis is unreachable", async () => {
  const mem = makeLimiters(undefined).make("x", 2, 1000);
  assert.deepEqual([await mem.allow("a", 0), await mem.allow("a", 1), await mem.allow("a", 2)], [true, true, false]);
  const bad = makeLimiters("redis://127.0.0.1:1"); // nothing listens here
  const origErr = console.error; console.error = () => {};
  try {
    assert.equal(await bad.make("login", 5, 1000, true).allow("k"), false); // login: fail closed
    assert.equal(await bad.make("pub", 5, 1000, false).allow("k"), true); // ordinary: falls back to memory
  } finally { console.error = origErr; }
});
