import test from "node:test";
import assert from "node:assert/strict";
import { checkProviderUrl, isPrivateIp } from "../src/ssrf.ts";

test("blocks local, private and metadata targets", () => {
  for (const u of ["https://localhost/x", "https://127.0.0.1/", "https://10.0.0.5/", "https://192.168.1.1/", "https://169.254.169.254/latest/meta-data", "https://172.16.0.1/", "https://[::1]/", "https://[fd00::1]/", "https://svc.internal/", "https://printer.local/", "https://100.64.0.1/", "https://[::ffff:127.0.0.1]/"]) {
    assert.equal(checkProviderUrl(u).ok, false, u);
  }
});
test("blocks http, credentials and odd ports", () => {
  assert.equal(checkProviderUrl("http://api.example.com/").ok, false);
  assert.equal(checkProviderUrl("https://user:pw@api.example.com/").ok, false);
  assert.equal(checkProviderUrl("https://api.example.com:6379/").ok, false);
  assert.equal(checkProviderUrl("not a url").ok, false);
});
test("allows ordinary public https endpoints", () => {
  assert.equal(checkProviderUrl("https://api.example.com/v1/thing?x=1").ok, true);
  assert.equal(checkProviderUrl("https://api.example.com:8443/").ok, true);
  assert.equal(checkProviderUrl("http://api.example.com/", { allowHttp: true }).ok, true);
});
test("isPrivateIp", () => {
  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("172.32.0.1"), false);
  assert.equal(isPrivateIp("172.31.255.255"), true);
});
