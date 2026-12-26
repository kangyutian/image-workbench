import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import vm from "node:vm";

function fixture(replies) {
  const built=buildSync({entryPoints:["src/lib/imageApi.ts"],bundle:true,platform:"node",format:"cjs",write:false});
  const requests=[];
  const sandbox={module:{exports:{}},Headers,FormData,crypto:globalThis.crypto,window:{setTimeout:fn=>fn()},fetch:async (path,init)=>{
    requests.push([path,init.method || "GET"]);
    const reply=replies.shift();
    if(reply instanceof Error)throw reply;
    return Response.json({task:reply});
  }};
  vm.runInNewContext(built.outputFiles[0].text,sandbox);
  return {api:sandbox.module.exports,requests};
}

test("partial image results reach the editor and a paid retry targets only the failed batch",async()=>{
  const {api,requests}=fixture([{id:"job"},{id:"job",status:"error",error:"one failed",results:[{url:"original"}],retryCount:1,retryable:true},
    {id:"child"},{id:"child",status:"done",results:[{url:"new"}]}]);
  const result=await api.generateImage({images:[],count:2});
  assert.equal(result.images[0].url,"original");
  assert.equal(result.recovery.mode,"retry");
  assert.equal(result.recovery.count,1);
  const next=await api.recoverImages(result.recovery,result.images);
  assert.deepEqual(Array.from(next.images,image=>image.url),["original","new"]);
  assert.equal(next.recovery,undefined);
  assert.deepEqual(requests.slice(2),[["/workbench/tasks/job/retry","POST"],["/workbench/tasks/child","GET"]]);
});

test("image refresh after a lost read never resubmits the creation request",async()=>{
  const {api,requests}=fixture([{id:"job"},new Error("connection lost"),{id:"job",status:"done",results:[{url:"result"}]}]);
  const result=await api.generateImage({images:[],count:1});
  assert.equal(result.recovery.mode,"read");
  const next=await api.recoverImages(result.recovery,result.images);
  assert.equal(next.images[0].url,"result");
  assert.equal(requests.filter(([,method])=>method==="POST").length,1);
});

test("an uncertain submission never offers a paid retry",async()=>{
  const {api}=fixture([{id:"x"},{id:"x",status:"error",results:[],submissionUncertain:true,error:"uncertain"}]);
  const result=await api.generateImage({images:[],count:1});
  assert.equal(result.recovery.mode,"review");
});
