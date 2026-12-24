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

test("discount applies to the full original amount, with images priced as no input video",()=>{
  const quote=(modelId,resolution,video,bps="4125")=>{
    const ref=task("one",video,resolution);
    if(!video)ref.input.references.push({type:"image"});
    return costs.volcanoReport({entries:[entry("a","one",{modelId})],getTask:()=>ref,users,actor:users[0],now,payBps:bps});
  };
  for (const [model,res,without,withVideo] of [
    ["2.0","480p",37.95,23.10],["2.0","720p",37.95,23.10],["2.0","1080p",42.075,25.575],
    ["2.5","480p",57.75,34.65],["2.5","720p",57.75,34.65],["2.5","1080p",63.525,37.95],
  ]) {
    for(const video of [false,true]){
      const report=quote("doubao-seedance-"+model,res,video);
      assert.equal(report.payBps,4125);
      assert.equal(report.totals.today.microCny,Math.round(1e6*(video?withVideo:without)));
    }
  }
  assert.equal(quote("doubao-seedance-2.5","4k",false).totals.today.microCny,25.575e6);
  assert.equal(quote("doubao-seedance-2.5-flash","720p",true).totals.today.microCny,23.1e6);
  for(const invalid of ["10001","0","0.5","x"])assert.throws(()=>quote("doubao-seedance-2.0","720p",false,invalid));
});
test("a confirmed generation awaiting local save counts once, provider rejection and uncertainty do not",()=>{
  const generated={...task("one",false,"1080p"),providerTaskId:"remote",providerStatus:"succeeded",providerUsage:{completion_tokens:731025}};
  for(const status of ["running","error","done"]){
    const report=costs.volcanoReport({entries:[
      entry("a","one",{status,modelId:"doubao-seedance-2.5",providerTokens:731025}),
      entry("b","one",{status:"error"}),entry("c","one",{status:"error",providerTokens:0}),
    ],getTask:id=>id==="a"?generated:id==="b"?{...generated,providerStatus:"failed"}:{...task(),submissionUncertain:true},
    users,actor:users[0],now,payBps:4125});
    assert.equal(report.totals.month.success,1);
    assert.equal(report.totals.month.tokens,731025);
    assert.equal(report.accounts[0].days[0].rawMicroCny,731025*154);
    assert.equal(report.accounts[0].days[0].microCny,731025*154*4125/10000);
    assert.equal(report.totals.month.microCny,report.accounts[0].models[0].microCny);
  }
});

test("task-level prices honor fee permissions and never break the task list on invalid pricing configuration",()=>{
  const t={...task(),status:"done",input:{...task().input,modelId:"doubao-seedance-2.0"},providerUsage:{total_tokens:1000}};
  assert.equal(costs.videoCostForOwner(t,users[0],5000),46000);
  assert.equal(costs.videoCostForOwner(t,users[1],5000),null);
  assert.equal(costs.videoCostForOwner(t,{...users[0],volcanoCostAccess:"none"},5000),null);
  assert.equal(costs.videoCostForOwner(t,users[0],"bad"),null);
});

test("personal, team, daily and model totals multiply the API usage price once without first rounding the unit rate",()=>{
  const usersWithAccess=[{...users[0],volcanoCostAccess:"team"},users[1]];
  const entries=[entry("a","one",{modelId:"doubao-seedance-2.5"}),entry("b","two")];
  const tasks={
    a:{...task("one",false,"1080p"),providerUsage:{completion_tokens:731025,total_tokens:1000000},status:"done",providerTaskId:"a"},
    b:{...task("two",true),providerUsage:{completion_tokens:324901,total_tokens:1000000},status:"done",providerTaskId:"b"}
  };
  const payBps=4123;
  const a=731025*154, b=324901*56;
  const options={actor:usersWithAccess[0],users:usersWithAccess,getTask:id=>tasks[id],entries,now,payBps};
  const team=costs.volcanoReport({...options,scope:"team"});
  const own=costs.volcanoReport(options);
  const quote=costs.videoCostForOwner({...tasks.a,input:{...tasks.a.input,modelId:entries[0].modelId}},usersWithAccess[0],payBps);
  assert.equal(quote,a*payBps/10000);
  for(const row of [team.totals.today,team.totals.month,team.totals.selected]) {
    assert.equal(row.rawMicroCny,a+b);
    assert.equal(row.microCny,(a+b)*payBps/10000);
  }
  for(const row of [own.totals.month,own.accounts[0].models[0],own.accounts[0].days[0]]) {
    assert.equal(row.rawMicroCny,a);
    assert.equal(row.microCny,quote);
  }
});

test("billing start includes Beijing midnight and excludes earlier test costs, pending records and old months", () => {
  const billingFrom="2026-10-01";
  const before="2026-09-30T15:59:59.999Z";
  const inputs=[entry("old","one",{createdAt:before}),entry("pending","one",{createdAt:before,status:"error"}),
    entry("missing","two",{createdAt:before,providerTokens:0}),entry("new")];
  const options={entries:inputs,getTask:()=>task(),actor:{...users[0],role:"admin"},users,now,billingFrom,payBps:4000};
  for (const scope of ["self","team"]) {
    const result=costs.volcanoReport({...options,scope});
    assert.equal(result.billingFrom,billingFrom);
    assert.equal(result.totals.today.success,1);
    assert.equal(result.totals.yesterday.tokens,0);
    assert.equal(result.totals.yesterday.review,0);
    assert.equal(result.totals.yesterday.unknown,0);
    assert.equal(result.totals.month.microCny,36_800_000);
    const old=costs.volcanoReport({...options,scope,month:"2026-09"});
    assert.equal(old.totals.selected.success,0);
    assert.ok(old.accounts.every(row=>!row.days.length && !row.models.length));
  }
  const sameMonth=costs.volcanoReport({...options,billingFrom:"2026-09-30",month:"2026-09",
    entries:[entry("first","one",{createdAt:"2026-09-01T00:00:00Z"}), ...inputs]});
  assert.deepEqual(sameMonth.accounts[0].days.map(day=>day.date),["2026-09-30"]);
  assert.equal(sameMonth.totals.selected.success,1);
  const quote={...task(),status:"done",input:{resolution:"720p",modelId:inputs[0].modelId},providerUsage:{total_tokens:1000}};
  assert.equal(costs.videoCostForOwner({...quote,createdAt:before},users[0],4000,billingFrom),null);
  assert.equal(costs.videoCostForOwner({...quote,createdAt:inputs.at(-1).createdAt},users[0],4000,billingFrom),36800);
  assert.equal(costs.billingStart({MOMA_SEEDANCE_BILLING_FROM:billingFrom}),billingFrom);
  assert.throws(()=>costs.billingStart({MOMA_SEEDANCE_BILLING_FROM:"2026-02-30"}));
  assert.throws(()=>costs.billingStart({MOMA_SEEDANCE_BILLING_FROM:"2026-1-1"}));
});
