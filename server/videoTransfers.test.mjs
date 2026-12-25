import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import { buildSync } from "esbuild";
import { createVideoUploads } from "./videoUploads.mjs";

const { outputFiles } = buildSync({entryPoints:["src/lib/videoUploads.ts"], bundle:true, write:false, format:"esm"});
const { uploadVideoFile } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const actor = {accountId:"alice"};
const digest = body => createHash("sha256").update(body).digest("hex");

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "volcano-parts-"));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  let time = 0;
  const results = [];
  const uploads = createVideoUploads({root, now:()=>time, publish: async (path, meta, user) => {
    const bytes = readFileSync(path);
    results.push({bytes, meta, user});
    unlinkSync(path);
    return {asset:{id:"c".repeat(32), name:meta.name, size:meta.size, kind:"video"}};
  }});
  return {root, results, uploads, expire:()=>{ time+=7200000; uploads.cleanup(); }};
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
  assert.equal(readdirSync(root).length,1);
  expire();
  assert.equal(readdirSync(root).length,0);
});

test("real HTTP upload repeats only the lost part and final receipt, without duplicating the asset", {timeout:20000}, async t=>{
  const {uploads,results}=setup(t);
  const fixture=Buffer.alloc(3*1024*1024+97);
  for(let i=0;i<fixture.length;i++) fixture[i]=i%251;
  const ranges=[],headers=[],progress=[];
  let lostPart=false,lostReceipt=false;
  const server=createServer(async(req,res)=>{
    const id=new URL(req.url,"http://localhost").pathname.split("/").at(-1);
    headers.push([req.method,req.headers["x-workbench-account"]]);
    ranges.push(req.headers["content-range"]);
    try {
      if(ranges.length===2) {lostPart=true;req.once("data",()=>res.destroy());return;}
      const ack=await uploads.receive(req,actor,id);
      if(ack.asset&&!lostReceipt){lostReceipt=true;res.destroy();return;}
      res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify(ack));
    } catch(e) {res.writeHead(e.statusCode||500);res.end(JSON.stringify({message:e.message}));}
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const realFetch=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(url,init)=>realFetch("http://127.0.0.1:"+server.address().port+url,init));
  const file=new File([fixture],"参考 片段.mp4",{type:"video/mp4"});
  const result=await uploadVideoFile(file,actor.accountId,p=>progress.push(p));
  assert.equal(result.asset.size,fixture.length);
  assert.equal(results.length,1);
  assert.equal(results[0].meta.name,file.name);
  assert.deepEqual(results[0].bytes,fixture);
  assert.ok(lostPart&&lostReceipt);
  assert.equal(ranges[1],ranges[2]);
  assert.equal(ranges.at(-2),ranges.at(-1));
  assert.equal(ranges.filter(range=>range.startsWith("bytes 0-")).length,1);
  assert.ok(headers.every(([method,account])=>method==="PUT"&&account===actor.accountId));
  assert.ok(progress.some(p=>p.retrying));
  assert.equal(progress.at(-1).percent,100);
});

test("manual retry keeps only the unacknowledged range and never changes the upload ID", async t=>{
  const file=new File([Buffer.alloc(300*1024)],"clip.mp4",{type:"video/mp4"});
  const calls=[];
  // Leave real timers in place: Node's HTTP client also schedules connection cleanup here.
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    calls.push([url,init.headers["content-range"]]);
    if(calls.length===1)return Response.json({next:256*1024});
    if(calls.length<7) return new Response(null,{status:503});
    return Response.json({next:file.size,asset:{id:"a".repeat(32),size:file.size}});
  });
  await assert.rejects(uploadVideoFile(file,"alice"),/上传中断/);
  const receipt=await uploadVideoFile(file,"alice");
  assert.equal(receipt.next,file.size);
  assert.equal(calls.length,7);
  assert.ok(calls.slice(1).every(([url,range])=>url===calls[0][0]&&range==="bytes 262144-307199/307200"));
});

test("the uploader stops immediately on expired login or access denial", async t=>{
  for(const code of [401,403,409,412,413]){
    const mock=t.mock.method(globalThis,"fetch",async()=>Response.json({message:"denied"},{status:code}));
    await assert.rejects(uploadVideoFile(new File(["u"],"x.png",{type:"image/png"}),"alice"));
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});
