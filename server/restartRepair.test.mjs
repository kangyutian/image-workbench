import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskStore } from "./taskStore.mjs";
import { ProductSuiteStore } from "./productSuiteStore.mjs";
import { recoverSuites, restoreExports, matchingSubmission } from "./restartRepair.mjs";
import { purgeExpiredStagedUploads } from "./imageUploads.mjs";

function stores(t) {
  const root = mkdtempSync(join(tmpdir(),"recovery-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const tasks = new TaskStore({file:join(root,"tasks.json")});
  const suites = new ProductSuiteStore({file:join(root,"suites.json")});
  return { root, tasks, suites };
}

test("repair terminal and interrupted suites before replay; fresh queued suites scheduled once",t=>{
  const {tasks,suites}=stores(t);
  for(const [i,status] of ["done","error","running","queued"].entries()){
    const id="s"+i;
    suites.create({id,status,items:[{slot:"a",status:status==="done"?"done":"queued"}]});
    tasks.create({id,kind:"suite",suiteId:id,status:status==="running"?"running":"queued"});
  }
  tasks.create({id:"dup",suiteId:"s3",kind:"suite",status:"queued"});
  const queue=[];
  recoverSuites(tasks,suites,t=>queue.push(t.id));
  assert.deepEqual(queue,["s3"]);
  assert.equal(tasks.get("s0").status,"done");
  assert.equal(suites.get("s1").items[0].status,"error");
  assert.equal(suites.get("s2").items[0].status,"error");
  assert.equal(tasks.get("dup").status,"error");
});

test("completed export files recover only for their original canvas owner, missing jobs end safely", t=>{
  const {root,tasks}=stores(t);
  const canvasId="a".repeat(32), id="b".repeat(32);
  writeFileSync(join(root,canvasId+"-"+id+".mp4"),"movie");
  tasks.create({id:"other",canvasId,accountId:"a",status:"running"});
  const result=restoreExports(root,tasks,[{id:canvasId,accountId:"a"}]);
  assert.equal(result.get(id).status,"done");
  assert.equal(result.get(id).accountId,"a");
  assert.equal(result.get("other").status,"error");
  assert.equal(tasks.get(id).url,"/workbench/volcano-video/canvases/"+canvasId+"/exports/"+id+"/media");
  assert.ok(Date.parse(tasks.get(id).expiresAt)>Date.now());
});

test("retain claimed references during result lifetime",t=>{
  const {tasks,root}=stores(t);
  tasks.create({id:"one",claimedBy:"done",createdAt:"2026-12-01"});
  assert.deepEqual(purgeExpiredStagedUploads({store:tasks,root,now:new Date("2026-12-20"),retained:new Set(["done"])}),[]);
  assert.deepEqual(purgeExpiredStagedUploads({store:tasks,root,now:new Date("2027-01-02")}),["one"]);
});

test("never infer submission ownership from same key, time or model",()=>{
  const task={id:"a",accountId:"u1",submissionTag:"unique",submissionStartedAt:"2026-12-01T00:00:00Z"};
  const item={id:"remote",safety_identifier:"unique",created_at:Date.parse(task.submissionStartedAt)/1000};
  assert.equal(matchingSubmission(task,[item],[]),"remote");
  assert.equal(matchingSubmission(task,[item,item],[]),null);
  assert.equal(matchingSubmission(task,[item],[{providerTaskId:"remote"}]),null);
  assert.equal(matchingSubmission(task,[{...item,safety_identifier:"other"}],[]),null);
  assert.equal(matchingSubmission({...task,submissionTag:undefined},[item],[]),null);
});
