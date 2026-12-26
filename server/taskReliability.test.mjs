import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { WorkbenchDatabase } from "./workbenchDatabase.mjs";
import { VideoRemixStore } from "./videoRemixStore.mjs";
import { syncRemixTaskResult } from "./videoRemixOrchestrator.mjs";

function fixtureRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "workbench-retry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("old remix completions cannot replace newer shots or restore discarded videos", t => {
  const store = new VideoRemixStore({file:join(fixtureRoot(t), "remix.json")});
  store.create({id:"project", shots:[{ id:"shot", imageTaskId:"new", imageStatus:"queued", videoTaskId:"", videoStatus:"idle" }]});
  const sync = (id, stage, status) => syncRemixTaskResult({projectStore:store,task:{
    id, remixStage:stage, remixProjectId:"project", remixShotId:"shot", status, results:[{url:id}]
  }});
  sync("new","storyboard","done");
  assert.equal(store.get("project").shots[0].imageResultUrl, "new");
  sync("old","storyboard","error");
  sync("dropped","video","done");
  const shot = store.get("project").shots[0];
  assert.equal(shot.imageTaskId, "new");
  assert.equal(shot.imageResultUrl, "new");
  assert.equal(shot.videoStatus, "idle");
});

// Only the child process uses this synthetic provider. Never forward any network calls.
const provider = `
import { appendFileSync } from "node:fs";
let id=0;
globalThis.fetch = async (url,options={}) => {
  const path = new URL(url).pathname;
  if (path.includes("billing") || path.includes("balance")) return Response.json({data:[]});
  const match = path.match(/predictions\\/([^/]+)\\/result/);
  if(match) {
    const name=match[1];
    if (name === "p2") return Response.json({data:{status:"failed",error:"rejected"}});
    if (name === "p1") await new Promise(r=>setTimeout(r,120));
    return Response.json({data:{status:"completed",outputs:["https://fixture.test/"+name]}});
  }
  if(options.method === "POST") {
    const prompt=JSON.parse(options.body).prompt;
    // The suite assertion exercises the stored reference. Stop before any URL downloads.
    if (String(options.body).includes("fixture.test/product")) return Response.json({error:"fixture rejection"},{status:400});
    appendFileSync("requests.log",prompt+"\\n");
    if(prompt==="lost-receipt") throw Error("fetch failed");
    return Response.json({data:{id:"p"+(++id)}});
  }
  throw Error("Unexpected request in fixture");
};
`;

test("task routes preserve partial output, coalesce retries, and fence uncertain submissions", {timeout:45000}, async t => {
  const root=fixtureRoot(t);
  const socket=createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const username="testadmin", password=randomUUID();
  mkdirSync(join(root,"dist"));
  writeFileSync(join(root,"dist/index.html"),"<html>test</html>");
  writeFileSync(join(root,"provider.mjs"),provider);
  let child,cookie;
  async function stop() {
    if(child && child.exitCode===null && !child.signalCode){child.kill();await once(child,"exit");}
  }
  async function request(path,body,extra={}) {
    const r=await fetch("http://127.0.0.1:"+port+path,{
      method:body?"POST":"GET",headers:{cookie:cookie||"","Content-Type":"application/json",...extra},
      body:body?JSON.stringify(body):undefined
    });
    if(r.headers.get("set-cookie"))cookie=r.headers.get("set-cookie").split(";")[0];
    return {status:r.status,...await r.json()};
  }
  async function start() {
    child=spawn(process.execPath,["--import","./provider.mjs",fileURLToPath(new URL("../server.mjs",import.meta.url))],{
      cwd:root,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:tmpdir(),
        HOST:"127.0.0.1",PORT:String(port),WORKBENCH_STORAGE:"sqlite",WORKBENCH_ADMIN_USERNAME:username,
        WORKBENCH_ADMIN_PASSWORD:password,WORKBENCH_SESSION_SECRET:password,
        WAVESPEED_VIDEO_REMIX_API_KEY:"offline-remix",WAVESPEED_API_KEY:"offline-fixture"}
    });
    let errors="";
    child.stderr.on("data",chunk=>errors+=chunk);
    await new Promise((resolve,reject)=>{
      child.once("exit",()=>reject(Error(errors)));
      child.stdout.on("data",chunk=>{if(String(chunk).includes("listening on"))resolve()});
    });
    const login=await request("/auth/login",{username,password});
    assert.equal(login.status,200);
    return login.user;
  }
  const base="/workbench/tasks/";
  const count=()=>existsSync(join(root,"requests.log"))?readFileSync(join(root,"requests.log"),"utf8").trim().split("\n").length:0;
  async function terminal(id) {
    for(let i=0;i<120;i++){
      const {task}=await request(base+id);
      if(["done","error","cancelled"].includes(task?.status))return task;
      await delay(50);
    }
    assert.fail("Task did not settle");
  }
  const run = async () => {
    const admin=await start();
    await stop();
    const db=new WorkbenchDatabase(join(root,"data/workbench.sqlite"));
    const rows=db.collection("tasks.json","id",()=>({items:[]}));
    const input={kind:"image",provider:"nanobanana",nanoModel:"nano-banana",prompt:"fixture",count:1};
    const task={kind:"image",input,owner:username,accountId:admin.accountId,createdAt:new Date().toISOString(),results:[],expectedPredictionCount:1};
    rows.put({...task,id:"ambiguous",status:"running",predictionSlots:[{state:"submitting"}]});
    rows.put({...task,id:"known",status:"error",predictionIds:["existing"]});
    rows.put({...task,id:"saved-shot",status:"error",predictionIds:["saved"],resumeAvailable:true,
      remixProjectId:"remix",remixShotId:"recover",remixStage:"storyboard",input:{...input,remixStage:"storyboard",remixProjectId:"remix"}});
    rows.put({...task,id:"finished",status:"done",results:[{url:"https://fixture.test/ok"}]});
    const videos=join(root,"data/volcano-video-results");
    mkdirSync(videos,{recursive:true});
    for(const id of ["mine","theirs","unready"]) {
      const accountId=id==="theirs"?"someone-else":admin.accountId;
      const owner=id==="theirs"?"guest":username;
      const status=id==="unready"?"error":"done";
      db.collection("usage","taskId",()=>({items:[]})).put({taskId:id,owner,accountId,status,
        provider:"volcano-official",createdAt:task.createdAt,kind:"video"});
      rows.put({...task,id,kind:"video",input:{provider:"volcano-official"},owner,accountId,status,
        results:[{url:"/workbench/volcano-video/tasks/"+id+"/media"}]});
      writeFileSync(join(videos,id+".mp4"),"abcdefghijkl");
    }
    rows.put({...task,id:"expired",status:"done",kind:"video",input:{provider:"volcano-official"},
      results:[{url:"/workbench/volcano-video/tasks/expired/media"}]});
    db.collection("usage","taskId",()=>({items:[]})).put({taskId:"expired",owner:username,accountId:admin.accountId,
      provider:"volcano-official",createdAt:task.createdAt,status:"done",kind:"video"});
    db.close();
    writeFileSync(join(root,"data/video-remixes.json"), JSON.stringify({projects:[{
      id:"remix",accountId:admin.accountId,owner:username,scriptConfirmedAt:task.createdAt,
      imageModelId:"nano-banana",aspectRatio:"9:16",status:"running",shots:[
        {id:"recover",imageStatus:"error",imageTaskId:"saved-shot",imagePrompt:"recover"},
        {id:"busy",imageStatus:"queued",imageTaskId:"in-flight",imagePrompt:"hold"},
        {id:"ready",imageStatus:"ready",imageResultUrl:"https://fixture.test/ok",imagePrompt:"ready"}
      ]
    }]}));
    writeFileSync(join(root,"data/product-suites.json"),JSON.stringify({suites:[{
      id:"custom",owner:username,accountId:admin.accountId,createdAt:task.createdAt,status:"partial",
      input:{backgroundMode:"custom"},productImageUrl:"https://fixture.test/product",backgroundUrl:"https://fixture.test/background",
      backgroundImage:null,items:[{slot:"product-3d",status:"error"}]
    }]}));
    await start();
    await t.test("stale tabs cannot log out a different account and ordinary reads are private",async()=>{
      const stale=await request("/auth/logout",{},{"X-Workbench-Account":"stale-user"});
      assert.equal(stale.status,412);
      const read=await fetch("http://127.0.0.1:"+port+base+"finished",{headers:{cookie}});
      assert.equal(read.status,200);
      assert.match(read.headers.get("cache-control") || "",/no-store/);
      assert.match(read.headers.get("vary") || "",/X-Workbench-Account/i);
    });
    await t.test("only an authenticated creator can issue a temporary MP4 link, usable without a cookie",async()=>{
      const route=id=>"/workbench/volcano-video/tasks/"+id+"/download-link";
      const scope={"X-Workbench-Account":admin.accountId};
      const origin="http://127.0.0.1:"+port;
      assert.equal((await fetch(origin+route("mine"),{method:"POST"})).status,401);
      assert.equal((await request(route("mine"),{},{"X-Workbench-Account":"stale"})).status,412);
      assert.equal((await request(route("mine"),{})).status,412);
      for(const id of ["theirs","unready","finished","expired"])
        assert.equal((await request(route(id),{},scope)).status,404);
      const link=await request(route("mine"),{},scope);
      assert.equal(link.status,200);
      assert.equal(link.source,"workbench");
      assert.ok(link.expiresAt>Date.now() && link.expiresAt<=Date.now()+1800000);
      assert.ok(link.url.startsWith("/workbench/volcano-video/downloads/mine?"));
      const download=(url,options={})=>fetch(origin+url,options);
      const first=await download(link.url,{headers:{Range:"bytes=2-6"}});
      assert.equal(first.status,206);
      assert.match(first.headers.get("content-disposition"),/attachment.*seedance-mine.mp4/);
      assert.match(first.headers.get("cache-control"),/no-store/);
      assert.equal(await first.text(),"cdefg");
      assert.equal((await download(link.url,{method:"HEAD"})).headers.get("content-length"),"12");
      assert.equal((await download(link.url.replace("mine?","theirs?"))).status,404);
      assert.equal((await download(link.url+"bad")).status,404);
      assert.equal((await download(link.url.split("?")[0])).status,404);
      writeFileSync(join(videos,"mine.mp4"),"different video");
      assert.equal((await download(link.url)).status,404);
    });
    await t.test("restart during POST requires review without resubmission",async()=>{
      assert.equal((await terminal("ambiguous")).submissionUncertain,true);
      assert.equal((await request(base+"ambiguous/retry",{})).status,409);
      assert.equal(count(),0);
    });
    await t.test("late cancel cannot overwrite done and terminal success cannot be retried",async()=>{
      assert.equal((await request(base+"finished/cancel",{})).task.status,"done");
      assert.equal((await request(base+"finished/retry",{})).status,409);
    });
    await t.test("missing completed video retains history without a dead download",async()=>{
      const {task}=await request("/workbench/volcano-video/tasks/expired");
      assert.equal(task.resultExpired,true);
      assert.deepEqual(task.results,[]);
    });
    await t.test("retry with a known job restores query and never pays again",async()=>{
      const before=count();
      const retry=await request(base+"known/retry",{});
      assert.equal(retry.task.id,"known");
      assert.equal((await terminal("known")).results[0].url,"https://fixture.test/existing");
      assert.equal(count(),before);
    });
    await t.test("one rejection preserves late successes and retry only submits missing slots",async()=>{
      const {task:job}=await request("/workbench/tasks",{...input,count:2});
      const failed=await terminal(job.id);
      assert.equal(failed.status,"error");
      assert.deepEqual(failed.results,[{url:"https://fixture.test/p1"}]);
      assert.equal(failed.retryCount,1);
      assert.equal(failed.predictionSlots,undefined);
      const retries=await Promise.all([1,2].map(()=>request(base+job.id+"/retry",{})));
      assert.equal(retries[0].task.id,retries[1].task.id);
      const fixed=await terminal(retries[0].task.id);
      assert.equal(fixed.status,"done");
      assert.equal(fixed.input.count,1);
      assert.equal(count(),3);
    });
    await t.test("lost submission receipt blocks blind retries",async()=>{
      const {task:job}=await request("/workbench/tasks",{...input,prompt:"lost-receipt"});
      const failed=await terminal(job.id);
      assert.equal(failed.submissionUncertain,true);
      assert.equal((await request(base+job.id+"/retry",{})).status,409);
    });
    await t.test("remix retry recovers a known upstream job without submitting a new generation",async()=>{
      const before=count();
      const recovered=await request("/workbench/video-remixes/remix/shots/recover/retry-image",{});
      assert.equal(recovered.taskId,"saved-shot");
      assert.equal((await terminal("saved-shot")).status,"done");
      assert.equal(count(),before);
    });
    await t.test("repeated remix commands cannot enqueue an active or already ready storyboard",async()=>{
      const paths="/workbench/video-remixes/remix";
      const batch=await request(paths+"/storyboards",{});
      assert.deepEqual(batch.taskIds,[]);
      const busy=await request(paths+"/shots/busy/retry-image",{});
      assert.equal(busy.status,409);
    });
    await t.test("the authenticated upload cursor reports the persisted range, including after restart",async()=>{
      const url="http://127.0.0.1:"+port+"/workbench/volcano-video/uploads/"+randomUUID()+"?name=fixture.png";
      const part=Buffer.from("abc");
      const put=await fetch(url,{method:"PUT",body:part,headers:{cookie,
        "Content-Type":"image/png","X-Workbench-Account":admin.accountId,"Content-Range":"bytes 0-2/6",
        "X-Upload-SHA256":createHash("sha256").update(part).digest("hex")}});
      assert.equal(put.status,200);
      const read=()=>fetch(url,{headers:{cookie,"X-Workbench-Account":admin.accountId,"X-Upload-Type":"image/png","X-Upload-Size":"6"}});
      const ack=await read();
      assert.equal(ack.status,200);
      assert.equal((await ack.json()).next,3);
      await stop();
      await start();
      assert.equal((await (await read()).json()).next,3);
    });
    await t.test("staged images must actually decode before being accepted",async()=>{
      const bytes=Buffer.from("not an image");
      const answer=await fetch("http://127.0.0.1:"+port+"/workbench/volcano-video/uploads/"+randomUUID()+"?name=fixture.png",{
        method:"PUT",body:bytes,headers:{cookie,"Content-Type":"image/png","X-Workbench-Account":admin.accountId,
          "Content-Range":"bytes 0-"+(bytes.length-1)+"/"+bytes.length,
          "X-Upload-SHA256":createHash("sha256").update(bytes).digest("hex")}
      });
      assert.equal(answer.status,400);
      assert.match((await answer.json()).message,/图片/);
    });
    await t.test("a retry preserves the previously uploaded custom background",async()=>{
      const result=await request("/workbench/product-suites/custom/retry/product-3d",{});
      assert.equal(result.status,201);
      const load=()=>JSON.parse(readFileSync(join(root,"data/product-suites.json"))).suites[0];
      for(let i=0;i<120&&["running","queued"].includes(load().status);i++)await delay(50);
      assert.ok(!["queued","running"].includes(load().status));
      assert.equal(load().backgroundUrl,"https://fixture.test/background");
    });
  };
  try { await run(); } finally { await stop(); }
});
