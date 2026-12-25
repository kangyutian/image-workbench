import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TaskScheduler } from "./taskScheduler.mjs";
import { WorkbenchDatabase } from "./workbenchDatabase.mjs";
import { createSignedVideoImageUrl } from "./assetAccess.mjs";

test("round robin includes suites even during a stream of images and videos", () => {
  const queue = new TaskScheduler({run:async()=>{}});
  for(const kind of ["image","video","image","video","suite"]) queue.enqueue({kind});
  assert.deepEqual([queue.next().kind,queue.next().kind,queue.next().kind],["image","video","suite"]);
});

test("real HTTP project uploads, restart recovery, missing assets, default permissions and unbound accounts", {timeout:30000}, async t=>{
  const root=mkdtempSync(join(tmpdir(),"workbench-http-"));
  const socket=createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const password=randomUUID();
  mkdirSync(join(root,"dist"));
  writeFileSync(join(root,"dist/index.html"),"<html>fixture</html>");
  let child, cookie="";
  const stop=async()=>{
    if (child && child.exitCode===null && !child.signalCode) { child.kill(); await once(child,"exit"); }
  };
  t.after(async()=>{ await stop(); rmSync(root,{recursive:true,force:true}); });
  async function start(){
    child=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs", import.meta.url))], {
      cwd:root,windowsHide:true,env:{
        PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:tmpdir(),
        PORT:String(port),HOST:"127.0.0.1",WORKBENCH_STORAGE:"sqlite",WORKBENCH_ADMIN_USERNAME:"testadmin",
        WORKBENCH_ADMIN_PASSWORD:password,WORKBENCH_SESSION_SECRET:password,CME_SEEDANCE_API_KEY:randomUUID(),ARK_API_KEY:randomUUID(),
      }
    });
    let errors="";
    child.stderr.on("data",chunk=>errors+=chunk);
    await new Promise((resolve,reject)=>{
      child.once("exit",()=>reject(new Error(errors)));
      child.stdout.on("data",chunk=>{if(String(chunk).includes("listening on"))resolve()});
    });
  }
  async function request(path,body,method=body?"POST":"GET") {
    const r=await fetch("http://127.0.0.1:"+port+path,{method,headers:{cookie,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});
    if (r.headers.get("set-cookie")) cookie=r.headers.get("set-cookie").split(";")[0];
    return {status:r.status, ...await r.json().catch(()=>({}))};
  }
  await start();
  const login=await request("/auth/login",{username:"testadmin",password});
  assert.equal(login.status,200);
  const stale = await fetch("http://127.0.0.1:"+port+"/workbench/volcano-video/tasks", {
    method:"POST", headers:{cookie,"X-Workbench-Account":"wrong-user"},body:"{}",
  });
  assert.equal(stale.status,412);
  const base="/workbench/video-remixes";
  const {project}=await request(base,{aspectRatio:"9:16"});
  const dataUrl="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const upload=()=>request(base+"/"+project.id+"/product-images",{media:{fileName:"product.png",mimeType:"image/png",dataUrl}});
  const result=await upload();
  assert.equal(result.status,201,result.message);
  const media="http://127.0.0.1:"+port+result.project.productImages[0].previewUrl;
  const preview=await fetch(media,{headers:{cookie,Range:"bytes=0-3"}});
  assert.equal(preview.status,206);
  assert.match(preview.headers.get("content-range"),/^bytes 0-3\//);
  assert.equal((await preview.arrayBuffer()).byteLength,4);
  const batch=await Promise.all(Array.from({length:5},upload));
  assert.equal(batch.filter(r=>r.status===201).length,4);
  assert.equal((await request(base+"/"+project.id)).project.productImages.length,5);
  assert.equal((await request("/assets/no-such-script.js")).status,404);
  assert.equal((await request("/workbench/volcano-video/capabilities")).capabilities.configured,false);
  assert.equal((await request("/workbench/volcano-video/submissions/abcdefghijklmnop")).status,404);
  const created=await request("/admin/users",{username:"testuser",password});
  assert.deepEqual(created.user.modules,[]);
  assert.equal((await request("/admin/users",{username:"second",password,modules:["invalid"]})).status,400);
  await stop();
  const original = Buffer.from(dataUrl.split(",")[1], "base64");
  const reference = { stagedPath: "test-upload/1.png", mimeType: "image/png", size: original.length, stagedUploadId: "test-upload" };
  mkdirSync(join(root, "data/staged-images/test-upload"), { recursive: true });
  writeFileSync(join(root, "data/staged-images", reference.stagedPath), original);
  const localTask = {
    id: "local-image-test", status: "error", kind: "video", owner: "testuser", accountId: created.user.accountId,
    createdAt: new Date().toISOString(), submissionTag: "a".repeat(64), volcanoCredential: { provider: "cme" },
    input: { provider: "volcano-official", referenceImages: [reference] }, results: [],
  };
  const db = new WorkbenchDatabase(join(root, "data/workbench.sqlite"));
  db.collection("tasks.json", "id", () => ({ items: [] })).put(localTask);
  db.collection("usage", "taskId", () => ({ items: [] })).put({
    taskId: localTask.id, owner: localTask.owner, accountId: localTask.accountId, provider: localTask.input.provider, createdAt: localTask.createdAt, status: localTask.status,
  });
  db.close();
  const file=join(root,"data/video-remixes.json");
  const saved=JSON.parse(readFileSync(file));
  saved.projects[0].status="analyzing";
  writeFileSync(file,JSON.stringify(saved));
  await start();
  const signed = new URL(createSignedVideoImageUrl(localTask, 1, { baseUrl:"https://example.com", secret:password }));
  const local = "http://127.0.0.1:" + port + signed.pathname + signed.search;
  const full = await fetch(local);
  assert.equal(full.status, 200);
  assert.match(full.headers.get("cache-control"), /no-store/);
  assert.equal(full.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), original);
  const head = await fetch(local.replace("/workbench/", "/"), { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get("content-length")), original.length);
  const partial = await fetch(local, { headers: { Range: "bytes=2-6" } });
  assert.equal(partial.status, 206);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), original.subarray(2,7));
  for (const bad of [local.split("?")[0], local + "x", local.replace("/1?", "/0?")]) assert.equal((await fetch(bad)).status,404);
  const resumed=(await request(base+"/"+project.id)).project;
  assert.equal(resumed.status,"error");
  assert.match(resumed.analysisError,/中断/);
  assert.equal(resumed.productImages.length,5);
  await request("/auth/login",{username:"testuser",password});
  assert.equal((await request("/workbench/volcano-video/capabilities")).status,403);
  assert.equal((await request("/admin/users")).status,403);
  const costs = "/workbench/volcano-video/costs";
  assert.equal((await request(costs)).status,403);
  const memberCookie=cookie;
  const remarks=costs+"/remarks";
  const saveRemark=(remark,accountId=created.user.accountId)=>request(remarks,{accountId,remark},"PATCH");
  const teamRow=async()=> (await request(costs+"?scope=team")).report.accounts.find(row=>row.accountId===created.user.accountId);
  await request("/auth/login",{username:"testadmin",password});
  const adminCookie=cookie;
  const access="/admin/users/"+created.user.accountId+"/volcano-cost-access";
  const modules="/admin/users/testuser/modules";
  assert.equal((await request(modules,{modules:["official-video"]},"PATCH")).user.volcanoCostAccess,"self");
  cookie=memberCookie;
  assert.equal((await request(costs)).report.accounts.length,1);
  assert.equal((await request(costs+"?scope=team")).status,403);
  assert.equal((await saveRemark("无权限")).status,403);
  assert.equal((await request(access,{access:"team"},"PATCH")).status,403);
  assert.equal((await request(costs+"/reconcile",{month:"2026-12"})).status,403);
  cookie=adminCookie;
  assert.equal((await request(access,{access:"unknown"},"PATCH")).status,400);
  assert.equal((await request(access,{access:"team"},"PATCH")).status,200);
  const originalAccount=await teamRow();
  assert.equal((await saveRemark("不存在","not-an-account")).status,404);
  assert.equal((await saveRemark("长".repeat(33))).status,400);
  assert.equal((await saveRemark("跨\n行")).status,400);
  assert.equal((await saveRemark({})).status,400);
  assert.equal((await saveRemark("  王小明  ")).status,200);
  assert.deepEqual(await teamRow(),{...originalAccount,remark:"王小明"});
  assert.doesNotMatch(JSON.stringify(await request("/admin/users")),/王小明/);
  assert.equal((await fetch("http://127.0.0.1:"+port+remarks,{method:"PATCH",headers:{cookie,"X-Workbench-Account":"another"},
    body:JSON.stringify({accountId:created.user.accountId,remark:"错误账号"})})).status,412);
  cookie=memberCookie;
  assert.ok((await request(costs+"?scope=team")).report.accounts.length>1);
  assert.deepEqual(await teamRow(),originalAccount);
  assert.equal((await saveRemark("我的别名")).status,200);
  assert.equal((await teamRow()).remark,"我的别名");
  assert.doesNotMatch(JSON.stringify(await request(costs)),/别名|王小明/);
  assert.equal((await request("/admin/usage")).status,403);
  assert.equal((await request(costs+"/reconcile",{month:"2026-12"})).status,403);
  cookie=adminCookie;
  assert.equal((await teamRow()).remark,"王小明");
  assert.equal((await saveRemark("李小华")).status,200);
  assert.equal((await teamRow()).remark,"李小华");
  assert.equal((await saveRemark(" ")).status,200);
  assert.deepEqual(await teamRow(),originalAccount);
  assert.equal((await request(access,{access:"none"},"PATCH")).status,200);
  cookie=memberCookie;
  assert.equal((await saveRemark("无权限")).status,403);
  assert.equal((await request(costs)).status,403);
  cookie=adminCookie;
  await request(access,{access:"team"},"PATCH");
  await request(modules,{modules:[]},"PATCH");
  assert.equal((await request(modules,{modules:["official-video"]},"PATCH")).user.volcanoCostAccess,"self");
});
