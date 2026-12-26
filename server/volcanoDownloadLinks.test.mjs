import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVideoLinks } from "./volcanoDownloadLinks.mjs";

const now = Date.parse("2026-12-26T03:00:00Z");
const task = {id:"sample", accountId:"owner", kind:"video", input:{provider:"volcano-official"},
  status:"done",providerTaskId:"job",volcanoCredential:{provider:"cme"}};
const host = "ark-acg-cn-beijing.tos-cn-beijing.volces.com";
const signed = "https://"+host+"/example.mp4?X-Tos-Date=20261226T010000Z&X-Tos-Expires=86400&X-Tos-Signature=example";
const contents = Buffer.alloc(600, 7);

async function setup(t) {
  const root=mkdtempSync(join(tmpdir(),"video-share-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,"sample.mp4"),contents);
  let time=now;
  const calls=[];
  const current={...task};
  const result={id:"job",status:"succeeded",content:{video_url:signed}};
  const options={status:206,offset:0,type:"video/mp4",contents};
  const links=createVideoLinks({root,secret:"test-only",now:()=>time,
    readTask:id=>id==="sample"?current:null,canDownload:id=>id==="owner",
    query:async job=>{calls.push(job.providerTaskId); return result},
    fetchImpl:async (url,init)=>{
      calls.push({url:String(url),init});
      const range=/^bytes=0-(\d+)$/.exec(init.headers.Range);
      const end=Number(range[1]);
      return new Response(options.contents.subarray(0,end+1),{status:options.status,headers:{
        "Content-Type":options.type,"Content-Range":"bytes "+options.offset+"-"+end+"/"+contents.length,
        "Content-Disposition":"attachment; filename=example.mp4"
      }});
    }});
  return {links,current,result,options,calls,setTime:t=>time=t};
}

test("signed MP4 is checked anonymously, using its actual expiry rather than extending it",async t=>{
  const {links,current,calls}=await setup(t);
  const answer=await links.issue("sample","owner");
  assert.deepEqual(answer,{url:signed,source:"provider",expiresAt:Date.parse("2026-12-27T01:00:00Z")});
  assert.equal(calls.length,2);
  assert.equal(calls[0],"job");
  assert.equal(calls[1].url,signed);
  assert.equal(calls[1].init.redirect,"error");
  assert.deepEqual(Object.keys(calls[1].init.headers),["Range"]);
  assert.ok(!JSON.stringify(current).includes("X-Tos"));
});

test("expired, near-expiry, foreign and mismatched provider links never leave the service",async t=>{
  const {links,result,calls}=await setup(t);
  for (const url of [signed.replace("20261226","20261225"),signed.replace("86400","7220"),
    signed.replace("86400","NaN"),signed.replace(host,host+".example"),signed.replace("https:","http:"),
    signed.replace(host,"user:password@"+host),signed.replace("X-Tos-Signature","bad")]){
    result.content.video_url=url;
    assert.equal((await links.issue("sample","owner")).source,"workbench");
  }
  result.content.video_url=signed;
  result.id="other";
  assert.equal((await links.issue("sample","owner")).source,"workbench");
  assert.ok(calls.every(c=>c==="job"));
});

test("denied, changed or transcoded originals use the verified local video",async t=>{
  const {links,options}=await setup(t);
  for(const change of [{status:403},{status:200},{status:206,offset:1},{offset:0,type:"text/html"},
    {type:"video/mp4",contents:Buffer.alloc(600,5)}]){
    Object.assign(options,change);
    assert.equal((await links.issue("sample","owner")).source,"workbench");
  }
});

test("an ownership change while checking the provider prevents link delivery",async t=>{
  const {links,current}=await setup(t);
  const pending=links.issue("sample","owner");
  current.accountId="changed";
  assert.equal(await pending,null);
});

test("a fallback link is restricted to one result and only valid until its stated expiry",async t=>{
  const {links,current,setTime,calls}=await setup(t);
  current.providerTaskId=null;
  assert.equal(await links.issue("sample","unauthorized"),null);
  const reply=await links.issue("sample","owner");
  const ticket=new URL(reply.url,"https://workbench.invalid").searchParams.get("ticket");
  assert.equal(reply.expiresAt,now+1800000);
  assert.ok(links.verify("sample",ticket));
  assert.equal(links.verify("other",ticket),null);
  setTime(reply.expiresAt);
  assert.equal(links.verify("sample",ticket),null);
  assert.equal(calls.length,0);
});
