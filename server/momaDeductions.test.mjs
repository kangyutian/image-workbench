import test from "node:test";
import assert from "node:assert/strict";
import { readDeductions } from "./momaDeductions.mjs";

const env={MOMA_OPENAPI_ACCESS_KEY:"fake-id",MOMA_OPENAPI_SECRET_KEY:"fake-secret"};
const tasks=[
  {providerTaskId:"p1",accountId:"one",volcanoCredential:{provider:"cme"},input:{provider:"volcano-official"}},
  {providerTaskId:"p2",accountId:"two",volcanoCredential:{provider:"ark"},input:{provider:"volcano-official"}},
];
test("resource deductions match task IDs only, not a Key owner or a RAM username",async()=>{
  const opts={env,tasks,month:"2026-10",now:new Date("2026-10-02T16:15:00Z")};
  let pages=0;
  const result=await readDeductions({...opts,request:async(url,init)=>{
    const target=new URL(url);
    assert.equal(target.origin+target.pathname,"https://ecloud.10086.cn/api/openapi-maas/model/aicc/deduction");
    assert.match(target.searchParams.get("Signature"),/^[a-f0-9]{64}$/);
    assert.ok(!url.includes("fake-secret"));
    const body=JSON.parse(init.body);
    assert.equal(body.pageNo,++pages);
    assert.equal(body.beginTime,"2026-10-01 00:00:00");
    assert.equal(body.endTime,"2026-10-03 00:15:00");
    return Response.json({state:"OK",body:{total:2,data:[
      {taskId:"p"+pages,userName:"two",totalTokens:900,costAmount:145.3}
    ]}});
  }});
  assert.equal(pages,2);
  assert.deepEqual(result.accounts,[{accountId:"one",count:1,points:145.3,tokens:900}]);
  assert.equal(result.unmatched,1);
  assert.doesNotMatch(JSON.stringify(result),/fake|p1|two/);
  await assert.rejects(readDeductions({...opts,env:{}}),/未配置/);
  await assert.rejects(readDeductions({...opts,request:async()=>{throw Error("fake-secret")}}),e=>!e.message.includes("fake"));
  await assert.rejects(readDeductions({...opts,request:async()=>Response.json({state:"OK",body:{total:2,data:[]}})}));
});

test("billing start narrows resource reconciliation and skips entirely excluded months",async()=>{
  let calls=0;
  const opts={env:{...env,MOMA_SEEDANCE_BILLING_FROM:"2026-10-02"},now:new Date("2026-10-03T02:00:00Z"),
    tasks:[{...tasks[0],createdAt:"2026-10-01T15:59:59Z"},{...tasks[0],providerTaskId:"p3",createdAt:"2026-10-01T16:00:00Z"}],
    request:async(url,init)=>{
      calls++;
      assert.equal(JSON.parse(init.body).beginTime,"2026-10-02 00:00:00");
      return Response.json({state:"OK",body:{total:2,data:["p1","p3"].map(taskId=>({taskId,totalTokens:100,costAmount:2}))}});
    }};
  assert.deepEqual((await readDeductions({...opts,month:"2026-09"})).accounts,[]);
  assert.equal(calls,0);
  const current=await readDeductions({...opts,month:"2026-10"});
  assert.equal(calls,1);
  assert.deepEqual(current.accounts,[{accountId:"one",count:1,points:2,tokens:100}]);
  assert.equal(current.unmatched,0);
});
