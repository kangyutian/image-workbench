import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { buildSync } from "esbuild";
import { createVideoUploads } from "./videoUploads.mjs";

const { outputFiles } = buildSync({entryPoints:["src/lib/videoUploads.ts"], bundle:true, write:false, format:"esm"});
const { uploadVideoFile, InterruptedUpload } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const actor = {accountId:"alice"};
const digest = body => createHash("sha256").update(body).digest("hex");

function setup(t, beforePublish) {
  const root = mkdtempSync(join(tmpdir(), "volcano-parts-"));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  let time = 0;
  const results = [];
  const restart = () => createVideoUploads({root, now:()=>time, publish: async (path, meta, user) => {
    await beforePublish?.();
    const bytes = readFileSync(path);
    results.push({bytes, meta, user});
    unlinkSync(path);
    return {asset:{id:"c".repeat(32), name:meta.name, size:meta.size, kind:"video"}};
  }});
  return {root, results, uploads:restart(), restart, expire:()=>{ time+=7200000; }};
}
function query(headers = {}) {
  return {url:"/parts?name=test.mp4", headers:{"x-upload-size":"6", "x-upload-type":"video/mp4", ...headers}};
}
function part(start, data, overrides = {}) {
  const body = Buffer.from(data);
  return Object.assign(Readable.from([body]), {url:"/parts?name=test.mp4", headers:{
    "content-type":"video/mp4", "content-range":"bytes "+start+"-"+(start+body.length-1)+"/6",
    "content-length":String(body.length), "x-upload-sha256":digest(body), ...overrides,
  }});
}
test("uploads check each range and checksum, isolate owners, expire parts and publish a final receipt once", async t=>{
  const {uploads, root, results, expire} = setup(t);
  const id=randomUUID();
  const send = (req, user=actor)=>uploads.receive(req, user, id);
  await assert.rejects(send(part(3,"def")), {statusCode:409});
  await assert.rejects(send(part(0,"abc",{"content-length":"4"})));
  await assert.rejects(send(part(0,"abc",{"content-range":"bytes 0-2/209715201"})));
  await assert.rejects(send(part(0,"abc",{"x-upload-sha256":digest("xyz")})));
  assert.equal((await send(part(0,"abc"))).next,3);
  assert.equal((await send(part(0,"abc"))).next,3);
  await assert.rejects(send(part(0,"zzz")), {statusCode:409});
  await assert.rejects(send(part(4,"ef")), {statusCode:409});
  await assert.rejects(send(part(3,"def"), {accountId:"other"}));
  const receipt=await send(part(3,"def"));
  assert.equal(receipt.next,6);
  assert.deepEqual(await send(part(3,"def")),receipt);
  await assert.rejects(send(part(3,"def"),{accountId:"other"}));
  assert.equal(results.length,1);
  assert.equal(results[0].bytes.toString(),"abcdef");
  await uploads.receive(part(0,"abc"),actor,randomUUID());
  assert.equal(readdirSync(root).filter(name=>name.endsWith(".part")).length,1);
  expire();
  uploads.cleanup();
  assert.equal(readdirSync(root).length,0);
});

test("restart retains the acknowledged prefix and replays the completed PUT without publishing twice", async t=>{
  const {uploads,restart,results}=setup(t);
  const id=randomUUID();
  await uploads.receive(part(0,"abc"),actor,id);
  const resumed=restart();
  await assert.rejects(resumed.receive(part(0,"xyz"),{accountId:"other"},id),{statusCode:409});
  const receipt=await resumed.receive(part(3,"def"),actor,id);
  const completed=restart();
  assert.deepEqual(await completed.receive(part(3,"def"),actor,id),receipt);
  assert.equal(results.length,1);
  assert.equal(results[0].bytes.toString(),"abcdef");
});

test("status binds both progress and receipts to the owner and file metadata, and expires after restart", async t=>{
  const {uploads,restart,expire,root}=setup(t);
  const id=randomUUID();
  assert.deepEqual(await uploads.status(query(),actor,id),{next:0});
  assert.deepEqual(readdirSync(root),[]);
  await uploads.receive(part(0,"abc"),actor,id);
  let ack={next:3};
  for (const done of [false,true]) {
    const server=restart();
    if(done) ack=await server.receive(part(3,"def"),actor,id);
    const recovered=restart();
    assert.deepEqual(await recovered.status(query(),actor,id),ack);
    await assert.rejects(recovered.status(query(),{accountId:"other"},id),{statusCode:409});
    await assert.rejects(recovered.status(query({"x-upload-size":"7"}),actor,id),{statusCode:409});
    await assert.rejects(recovered.status(query({"x-upload-type":"video/quicktime"}),actor,id),{statusCode:409});
    await assert.rejects(recovered.status({...query(),url:"/parts?name=a.mp4"},actor,id),{statusCode:409});
    await assert.rejects(recovered.status(query({"x-upload-size":undefined}),actor,id));
  }
  expire();
  const expired=restart();
  assert.deepEqual(await expired.status(query(),actor,id),{next:0});
  expired.cleanup();
  assert.deepEqual(readdirSync(root),[]);
});

test("status cannot confirm a boundary during a request body or publication", async t=>{
  const publishing=Promise.withResolvers(), release=Promise.withResolvers();
  const {uploads,restart}=setup(t,()=>{ publishing.resolve(); return release.promise; });
  const id=randomUUID();
  const {url,headers}=part(0,"abc");
  const body=Object.assign(new PassThrough(),{url,headers});
  const first=uploads.receive(body,actor,id);
  try {
    await assert.rejects(uploads.receive(part(0,"ab"),actor,id),{statusCode:503});
    await assert.rejects(uploads.status(query(),actor,id),{statusCode:503});
  } finally { body.end("abc"); await first; }
  const last=uploads.receive(part(3,"def"),actor,id);
  await publishing.promise;
  try {
    await assert.rejects(uploads.status(query(),actor,id),{statusCode:503});
    await assert.rejects(uploads.status(query(),{accountId:"other"},id),{statusCode:409});
    // A restart cannot know whether publication finished until a receipt exists.
    const uncertain=restart();
    await assert.rejects(uncertain.status(query(),actor,id),{statusCode:409});
    await assert.rejects(uncertain.receive(part(3,"def"),actor,id),{statusCode:409});
  } finally { release.resolve(); await last; }
});

test("restart refuses truncated or changed prefixes, including damage before the last valid part", async t=>{
  const {uploads,restart,root,results}=setup(t);
  const id=randomUUID();
  await uploads.receive(part(0,"ab"),actor,id);
  await uploads.receive(part(2,"c"),actor,id);
  const path=join(root,readdirSync(root).find(name=>name.endsWith(".part")));
  for (const damaged of ["ab","xyc"]) {
    writeFileSync(path,damaged);
    const recovered=restart();
    await assert.rejects(recovered.status(query(),actor,id),{statusCode:409});
    await assert.rejects(recovered.receive(part(3,"def"),actor,id),{statusCode:409});
  }
  assert.equal(results.length,0);
});

test("unfinished uploads still count toward the owner's reservation after restart", async t=>{
  const {uploads,restart,expire}=setup(t);
  const large=()=>part(0,"a",{"content-range":"bytes 0-0/209715200"});
  for(let i=0;i<3;i++) await uploads.receive(large(),actor,randomUUID());
  const resumed=restart();
  await assert.rejects(resumed.receive(large(),actor,randomUUID()),{statusCode:429});
  await resumed.receive(large(),{accountId:"other"},randomUUID());
  expire();
  resumed.cleanup();
  assert.deepEqual(await resumed.receive(large(),actor,randomUUID()),{next:1});
});

async function localServer(t, uploads, {before,after}={}) {
  const requests=[];
  const server=createServer(async(req,res)=>{
    const id=new URL(req.url,"http://localhost").pathname.split("/").at(-1);
    requests.push({method:req.method,headers:req.headers,id});
    try {
      if(before?.(req,res,requests.length)) return;
      const read=req.method==="GET";
      const ack=await (read?uploads.status:uploads.receive)(req,actor,id);
      if(after?.(req,res,ack)) return;
      res.writeHead(!read && ack.asset ? 201:200,{"content-type":"application/json"});res.end(JSON.stringify(ack));
    } catch(e) {res.writeHead(e.statusCode||500);res.end(JSON.stringify({message:e.message}));}
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const realFetch=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(url,init)=>realFetch("http://127.0.0.1:"+server.address().port+url,init));
  return requests;
}

test("healthy uploads grow to 1 MiB with no status requests", async t=>{
  const {uploads}=setup(t);
  const requests=await localServer(t,uploads);
  await uploadVideoFile(new File([Buffer.alloc(2*1024*1024)],"clip.mp4",{type:"video/mp4"}),"alice");
  assert.deepEqual(requests.map(r=>[r.method,+r.headers["content-length"]/1024]),
    [["PUT",256],["PUT",512],["PUT",1024],["PUT",256]]);
});

test("HTTP 503 above 512 KiB only shrinks confirmed uncommitted ranges and publishes byte-for-byte", {timeout:20000}, async t=>{
  const {uploads,results}=setup(t);
  const fixture=Buffer.alloc(3*1024*1024+97);
  for(let i=0;i<fixture.length;i++) fixture[i]=i%251;
  const requests=await localServer(t,uploads,{before(req,res){
    if(+req.headers["content-length"]>512*1024) {
      req.resume(); res.writeHead(503); res.end(); return true;
    }
  }});
  const file=new File([fixture],"参考 片段.mp4",{type:"video/mp4"});
  await uploadVideoFile(file,actor.accountId);
  assert.equal(results.length,1);
  assert.deepEqual(results[0].bytes,fixture);
  assert.deepEqual(requests.map(r=>r.method==="GET"?"GET":+r.headers["content-length"]),
    [262144,524288,1048576,"GET",524288,524288,524288,524288,262241]);
  assert.equal(requests[4].headers["content-range"],"bytes 786432-1310719/3145825");
  assert.equal(requests[3].headers["x-upload-size"],String(fixture.length));
  assert.equal(requests[3].headers["x-upload-type"],"video/mp4");
  assert.ok(requests.every(r=>r.id===requests[0].id && r.headers["x-workbench-account"]==="alice"));
});

test("a dropped HTTP request resumes at the same offset with a smaller body, even for a short tail", async t=>{
  const {uploads,results}=setup(t);
  const fixture=Buffer.alloc(300*1024,0x21);
  const requests=await localServer(t,uploads,{before(req,res,count){
    if(count===2) req.once("data",()=>res.destroy());
    return count===2;
  }});
  await uploadVideoFile(new File([fixture],"clip.mp4",{type:"video/mp4"}),actor.accountId);
  assert.deepEqual(requests.map(r=>r.headers["content-range"] || r.method),[
    "bytes 0-262143/307200","bytes 262144-307199/307200","GET",
    "bytes 262144-284671/307200","bytes 284672-307199/307200",
  ]);
  assert.equal(results.length,1);
  assert.deepEqual(results[0].bytes,fixture);
});

test("a lost intermediate and final HTTP response need only GET, even after restart", {timeout:20000}, async t=>{
  const {uploads,results,restart}=setup(t);
  const fixture=Buffer.alloc(800*1024);
  const progress=[];
  let lostPart=false,lostReceipt=false;
  const requests=await localServer(t,uploads,{after(req,res,ack){
    if(req.method!=="PUT" || (ack.asset?lostReceipt:lostPart)) return;
    if(ack.asset) lostReceipt=true;
    else lostPart=true;
    Object.assign(uploads,restart());
    res.destroy();
    return true;
  }});
  const file=new File([fixture],"参考 片段.mp4",{type:"video/mp4"});
  const result=await uploadVideoFile(file,actor.accountId,p=>progress.push(p));
  assert.equal(result.asset.size,fixture.length);
  assert.equal(results.length,1);
  assert.equal(results[0].meta.name,file.name);
  assert.deepEqual(results[0].bytes,fixture);
  assert.ok(lostPart&&lostReceipt);
  assert.equal(requests[1].method,"GET");
  assert.equal(requests.at(-1).method,"GET");
  assert.equal(requests.reduce((sum,r)=>sum+Number(r.headers["content-length"]||0),0),file.size);
  assert.ok(requests.every(r=>r.headers["x-workbench-account"]===actor.accountId));
  assert.ok(progress.some(p=>p.retrying));
  assert.equal(progress.at(-1).percent,100);
});

test("an unreachable status endpoint never causes another PUT, even across manual retry", async t=>{
  const file=new File([Buffer.alloc(300*1024)],"clip.mp4",{type:"video/mp4"});
  const calls=[];
  let online=false;
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    calls.push([url,init.method]);
    if(calls.length===1)return Response.json({next:256*1024});
    if(!online) return new Response(null,{status:503});
    return Response.json({next:file.size,asset:{id:"a".repeat(32),size:file.size}});
  });
  await assert.rejects(uploadVideoFile(file,"alice"),InterruptedUpload);
  online=true;
  const receipt=await uploadVideoFile(file,"alice");
  assert.equal(receipt.next,file.size);
  assert.ok(calls.length>=4 && calls.length<=8);
  assert.ok(calls.slice(2).every(([url,method])=>url===calls[0][0] && method==="GET"));
});

test("a busy status is checked again before shrinking an uncommitted first image part", async t=>{
  const file=new File([Buffer.alloc(240*1024)],"photo.png",{type:"image/png"});
  const calls=[];
  t.mock.method(globalThis,"fetch",async (_,init)=>{
    calls.push(init.headers["content-range"] || init.method);
    if(calls.length===1) throw new TypeError("disconnected");
    if(calls.length===2) return new Response(null,{status:503});
    if(calls.length===3) return Response.json({next:0});
    if(calls.length===4) return Response.json({next:122880});
    return Response.json({next:file.size,media:{stagedUploadId:"image",size:file.size}});
  });
  assert.equal((await uploadVideoFile(file,"alice")).media.stagedUploadId,"image");
  assert.deepEqual(calls,["bytes 0-245759/245760","GET","GET","bytes 0-122879/245760","bytes 122880-245759/245760"]);
});

test("malformed success responses trigger a lookup and only a valid final receipt completes the upload", async t=>{
  const file=new File(["abcdef"],"photo.png",{type:"image/png"});
  const calls=[];
  t.mock.method(globalThis,"fetch",async (_,init)=>{
    calls.push(init.method);
    if(init.method==="PUT") return Response.json({next:6});
    return Response.json({next:6,media:{stagedUploadId:"photo",size:6}});
  });
  assert.equal((await uploadVideoFile(file,"alice")).media.stagedUploadId,"photo");
  assert.deepEqual(calls,["PUT","GET"]);
});

test("a conflicting status, invalid receipt or account switch cannot authorize a new PUT", async t=>{
  const calls=[];
  const mock=t.mock.method(globalThis,"fetch",()=>{});
  for (const reply of [()=>Response.json({next:3}),()=>Response.json({next:6,media:{stagedUploadId:"bad",size:5}}),
    ()=>Response.json({message:"changed"},{status:412})]) {
    calls.length=0;
    mock.mock.mockImplementation(async (_,init)=>{
      calls.push(init.method);
      return calls.length===1 ? new Response(null,{status:503}) : reply();
    });
    await assert.rejects(uploadVideoFile(new File(["abcdef"],"clip.png",{type:"image/png"}),"alice"));
    assert.deepEqual(calls,["PUT","GET"]);
  }
});

test("the uploader stops immediately on expired login or access denial", async t=>{
  for(const code of [401,403,409,412,413]){
    const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({message:"denied"},{status:code}));
    await assert.rejects(uploadVideoFile(new File(["u"],"x.png",{type:"image/png"}),"alice"));
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});
