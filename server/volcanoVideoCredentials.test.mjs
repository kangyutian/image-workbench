import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVolcanoAccountKeyStore } from "./volcanoVideoAccountKeys.mjs";
import { createVolcanoBindings, verifyVideoKey } from "./volcanoVideoCredentials.mjs";

const input = { apiKey: "fixture-test-token-001", provider: "cme" };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "video-key-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let users = ["a", "b", "c"].map(accountId => ({ accountId, username: accountId, modules: [] }));
  const options = {
    read: () => users, write: value => { users = value; },
    keys: createVolcanoAccountKeyStore(join(root, "master")),
    busy: () => false, verify: async () => {},
  };
  return { ...createVolcanoBindings(options), options };
}

test("account bindings are explicit, may reuse a key and never grant access", async t => {
  const b = fixture(t);
  assert.throws(() => b.select("a"), /未绑定/);
  await b.update("a", input);
  const [first] = b.describe();
  await b.update("b", { bindingId: first.volcanoBindingId });
  await b.update("c", input);
  assert.ok(first.volcanoBindingId);
  for (const user of b.describe()) {
    assert.equal(user.volcanoBindingId, first.volcanoBindingId);
    assert.ok(user.volcanoKeyVerifiedAt);
    assert.deepEqual(user.modules, []);
    assert.equal(b.forTask(user.accountId, b.select(user.accountId)), input.apiKey);
  }
  const [a, other] = b.options.read();
  assert.notEqual(a.volcanoAccountKey.version, other.volcanoAccountKey.version);
  assert.ok(!JSON.stringify(b.options.read()).includes(input.apiKey));
  assert.throws(() => b.forTask("b", b.select("a")));
  assert.throws(() => b.forTask("a", { id:"shared" }));
  const pinned = b.select("a");
  await b.update("a", { unbind: true });
  assert.throws(() => b.select("a"));
  assert.throws(() => b.forTask("a", pinned));
  assert.equal(b.forTask("b", b.select("b")), input.apiKey);
});

test("preserve legacy account version, refuse stale, busy, cross-channel or failed replacement", async t => {
  const { options } = fixture(t);
  const user = options.read()[0];
  user.volcanoAccountKey = options.keys.seal("a", input.apiKey);
  user.volcanoAccountKeyProvider = "cme";
  const b = createVolcanoBindings(options);
  b.migrate();
  const saved = b.select("a");
  assert.equal(saved.version, user.volcanoAccountKey.version);
  await b.update("a", { verify: true });
  await assert.rejects(b.update("b", { ...input, provider:"ark" }), /渠道/);
  await assert.rejects(createVolcanoBindings({...options,busy:()=>true}).update("a", { unbind:true }), /任务/);
  await assert.rejects(createVolcanoBindings({...options,verify:async()=>{throw Error("reject")}}).update("a", { ...input, apiKey:"different-fixture-123" }));
  assert.deepEqual(saved, b.select("a"));
  const concurrent = createVolcanoBindings({...options,verify:()=>b.update("a",{unbind:true})});
  await assert.rejects(concurrent.update("a", input), /变化/);
  assert.throws(() => b.select("a"));
});

test("verification reads only a single page, rejects non-list or denied without leaking upstream errors", async () => {
  for (const provider of ["cme","ark"]) {
    let invoked = 0;
    await verifyVideoKey(input.apiKey, provider, async (url, options) => {
      invoked++;
      assert.equal(options.method,"GET");
      assert.equal(new URL(url).hostname,provider === "cme" ? "zhenze-huhehaote.cmecloud.cn" : "ark.cn-beijing.volces.com");
      assert.ok(url.endsWith("/tasks?page_size=1"));
      return Response.json({ items: [] });
    });
    assert.equal(invoked,1);
    await assert.rejects(verifyVideoKey(input.apiKey, provider, async () => Response.json({message:input.apiKey},{status:403})), e=>e.message.includes("403")&&!e.message.includes(input.apiKey));
    await assert.rejects(verifyVideoKey(input.apiKey, provider, async () => Response.json({})));
  }
});

test("pending confirmations prevent key rotation until reviewed, cancellations do not",async()=>{
  const { blocksBindingChange } = await import("./volcanoVideoCredentials.mjs");
  const task={status:"error",volcanoCredential:{id:"account"},submissionUncertain:true};
  assert.equal(blocksBindingChange(task),true);
  assert.equal(blocksBindingChange({...task,reviewClosedAt:"reviewed"}),false);
  assert.equal(blocksBindingChange({...task,submissionUncertain:false,resumeAvailable:true}),true);
  assert.equal(blocksBindingChange({...task,status:"cancelled",resumeAvailable:true}),false);
});
