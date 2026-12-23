import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkbenchDatabase } from "./workbenchDatabase.mjs";
import { TaskStore } from "./taskStore.mjs";
import { ProductSuiteStore } from "./productSuiteStore.mjs";
import { VideoRemixStore } from "./videoRemixStore.mjs";
import { UsageLedger } from "./usageLedger.mjs";
import { summarizeUsage } from "./usageStats.mjs";

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "ice-stores-"));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  return name => join(root, name);
}
const task = (id, status="done", tokens=100) => ({
  id, status, kind:"video", owner:"alice", accountId:"account-1", providerTaskId:"remote-" + id, providerUsage:{ total_tokens:tokens },
  input:{ provider:"volcano-official", modelId:"seedance" }, createdAt:"2026-12-22T16:30:00.000Z"
});

test("unreadable and malformed legacy collections abort without overwriting data", t => {
  const path = temp(t);
  for (const Store of [TaskStore, ProductSuiteStore, VideoRemixStore, UsageLedger]) {
    const file = path(Store.name);
    for (const content of ["{", "{}", '{"trackingStartedAt":"invalid","entries":[{}]}']) {
      writeFileSync(file,content);
      assert.throws(() => new Store({ file }));
      assert.equal(readFileSync(file,"utf8"),content);
    }
  }
});

test("atomic import once, durable individual changes and deletions, lost database never reimports stale JSON",t => {
  const path = temp(t);
  const file = path("tasks.json"), ledgerFile = path("usage.json"), db = path("db.sqlite");
  writeFileSync(file,JSON.stringify({tasks:[task("old")]}));
  new UsageLedger({file:ledgerFile,startAt:"2026-01-01"}).upsertTask(task("old"));
  let database = new WorkbenchDatabase(db);
  const store = new TaskStore({file,database});
  assert.equal(store.get("old").status,"done");
  store.remove("old");
  store.create(task("new"));
  store.patch("new",{status:"running"});
  const ledger = new UsageLedger({file:ledgerFile,database});
  ledger.upsertTask(task("new"));
  database.close();
  database = new WorkbenchDatabase(db);
  const reopened = new TaskStore({file,database});
  assert.equal(reopened.list().length,1);
  assert.equal(reopened.get("new").status,"running");
  assert.equal(reopened.list("other").length,0);
  assert.equal(new UsageLedger({file:ledgerFile,database}).list().length,2);
  database.close();
  unlinkSync(db);
  assert.throws(()=>new WorkbenchDatabase(db));
});

test("official usage repair is idempotent, separates unknown and review from successful daily tokens",t=>{
  const path=temp(t), file=path("ledger.json");
  const ledger=new UsageLedger({file,startAt:"2026-01-01"});
  const tasks = [task("a"),task("b","error",72),task("c","done",null)];
  for (const item of tasks) ledger.upsertTask({...item,providerUsage:null});
  const preview=ledger.repairVideoUsage(tasks,{dryRun:true});
  assert.equal(preview.updated,2);
  assert.equal(ledger.get("a").providerTokens,0);
  assert.deepEqual(ledger.repairVideoUsage(tasks),preview);
  assert.equal(ledger.repairVideoUsage(tasks).updated,0);
  const entries = new UsageLedger({file}).list();
  const usage=summarizeUsage({ entries, module:"official-video",range:{from:"2026-12-23",to:"2026-12-23",groupBy:"day"} });
  for(const row of [usage.totals,usage.accounts[0],usage.timeSeries[0],usage.accounts[0].timeSeries[0],usage.accounts[0].models[0]]) {
    assert.equal(row.providerTokens,100);
    assert.equal(row.reviewTokens,72);
    assert.equal(row.unknownTokenCount,1);
  }
  assert.throws(()=>ledger.repairVideoUsage([task("a"),{...task("b"),providerTaskId:"remote-a"}]),/重复/);
  assert.throws(()=>ledger.repairVideoUsage([{...task("a"),accountId:"other"}]),/账号/);
});

test("failed startup leaves no ready marker or partial imports",t=>{
  const path=temp(t), file=path("tasks.json"), db=path("workbench.sqlite");
  writeFileSync(file,JSON.stringify({tasks:[task("incorrect")]}));
  let database=new WorkbenchDatabase(db,{atomicStartup:true});
  new TaskStore({file,database});
  database.close();
  assert.throws(()=>readFileSync(db+".ready"));
  writeFileSync(file,JSON.stringify({tasks:[task("correct")]}));
  database=new WorkbenchDatabase(db,{atomicStartup:true});
  const store=new TaskStore({file,database});
  database.finishStartup();
  assert.equal(store.get("incorrect"),null);
  assert.equal(store.get("correct").status,"done");
  database.close();
});

test("missing tokens still reconcile a successful task's stale ledger status", t=>{
  const path=temp(t);
  const ledger=new UsageLedger({file:path("usage"),startAt:"2026-01-01"});
  ledger.upsertTask(task("done","running",0));
  const done={...task("done","done",null),results:[{url:"completed"}]};
  ledger.repairVideoUsage([done]);
  assert.equal(ledger.get("done").status,"done");
  assert.equal(ledger.get("done").resultCount,1);
  assert.equal(ledger.repairVideoUsage([done]).updated,0);
});
