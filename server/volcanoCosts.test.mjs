import test from "node:test";
import assert from "node:assert/strict";
import * as costs from "./volcanoCosts.mjs";

const now = new Date("2026-09-30T17:00:00Z");
const users = ["one", "two", "idle"].map(accountId => ({ username:accountId, accountId, role:"user", modules:["official-video"], volcanoBindingId:"same-binding" }));
const entry=(id, accountId="one", change={}) => ({
  taskId:id, accountId, owner:accountId, createdAt:"2026-09-30T16:00:00Z",
  provider:"volcano-official", providerTokens:1_000_000, status:"done", modelId:"doubao-seedance-2.0", ...change
});
const task = (accountId="one", video=false, resolution="720p") => ({
  accountId, volcanoCredential:{provider:"cme"}, input:{resolution,references:video?[{type:"video"}]:[],prompt:"private"}
});
function run(entries, tasks, scope="self", actor=users[0], month) {
  return costs.volcanoReport({entries,getTask:id=>tasks[id],users,actor,scope,month,now});
}
test("self scope uses account identity, not current Key or a recycled username; team is explicit",()=>{
  const entries=[entry("a"),entry("b","two"),entry("c","old",{owner:"one"}),entry("d","one",{provider:"other"})];
  const tasks={a:task(),b:task("two"),c:task("old")};
  const report=run(entries,tasks);
  assert.deepEqual(report.accounts.map(x=>x.username),["one"]);
  assert.equal(report.totals.month.tokens,1_000_000);
  assert.doesNotMatch(JSON.stringify(report),/private|two|same-binding|old/);
  for(const bad of ["team","all",""]) assert.throws(()=>run(entries,tasks,bad));
  for(const user of [{...users[0],volcanoCostAccess:"none"},{...users[0],volcanoCostAccess:"team",modules:[]}]) {
    assert.throws(()=>run(entries,tasks,"self",user));
  }
  const team=run(entries,tasks,"team",{...users[0],volcanoCostAccess:"team"});
  assert.equal(team.accounts.length,4);
  assert.equal(team.totals.month.microCny,276_000_000);
  assert.ok(team.accounts.find(a=>a.accountId==="old").deleted);
  assert.equal(team.accounts.find(a=>a.accountId==="idle").month.tokens,0);
});
test("Beijing date boundaries, previous month and model-specific rate tiers",()=>{
  const entries=[
    entry("a","one",{createdAt:"2026-09-30T15:59:59.999Z"}),
    entry("b","one",{modelId:"doubao-seedance-2.5"}),
    entry("c","one",{modelId:"doubao-seedance-2.5",providerTokens:500_000}),
    entry("d","one",{modelId:"doubao-seedance-2.5-flash",providerTokens:10})
  ];
  const tasks={a:task("one",true),b:task("one",true,"1080p"),c:task(),d:task()};
  const r=run(entries,tasks,"self",users[0],"2026-09");
  assert.equal(r.date,"2026-10-01");
  assert.equal(r.totals.yesterday.microCny,56_000_000);
  assert.equal(r.totals.today.microCny,162_000_920);
  assert.equal(r.totals.month.tokens,1_500_010);
  assert.equal(r.totals.selected.tokens,1_000_000);
  assert.deepEqual(r.accounts[0].days.map(x=>x.date),["2026-09-30"]);
  assert.throws(()=>run(entries,tasks,"self",users[0],"2026-13"));
});
test("missing, failed, uncertain, unsupported and legacy records never fabricate settled charges",()=>{
  const entries=[entry("a","one",{status:"error"}),entry("b","one",{providerTokens:0}),
    entry("c","one",{modelId:"unknown"}),entry("d"),entry("e"),entry("f")];
  const tasks={a:{...task(),submissionUncertain:true},b:task(),c:task(),d:{...task(),volcanoCredential:undefined},
    e:{...task(),volcanoCredential:{provider:"ark"}},f:task("two")};
  const m=run(entries,tasks).totals.month;
  assert.equal(m.unknown,1);
  assert.equal(m.unpriced,3);
  assert.equal(m.review,1);
  assert.equal(m.tokens,4_000_000);
  assert.equal(m.legacy,1);
  assert.equal(m.microCny,92_000_000);
});

test("provider completion count determines the estimate, with total kept for usage and no false zero",()=>{
  const withUsage={...task(),providerUsage:{completion_tokens:500_000,total_tokens:1_000_000}};
  const month=run([entry("a")],{a:withUsage}).totals.month;
  assert.equal(month.tokens,1_000_000);
  assert.equal(month.microCny,46_000_000);
  const incomplete=run([entry("b","one",{providerTokens:0})],{
    b:{...task(),providerUsage:{completion_tokens:500_000},providerTaskId:"saved"},
  }).totals.month;
  assert.equal(incomplete.tokens,500_000);
  assert.equal(incomplete.microCny,46_000_000);
});
