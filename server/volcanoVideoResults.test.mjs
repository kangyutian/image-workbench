import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVolcanoVideoResultStore } from "./volcanoVideoResults.mjs";

const source = "https://media.example/movie.mp4?signature=secret";
function video(body, extra = {}, status = 200) {
  return new Response(body, { status, headers: {
    "content-type":"video/mp4", "content-length":"6", etag:'"v1"', ...extra,
  } });
}
function interrupted() {
  let first = true;
  return video(new ReadableStream({pull(controller) {
    if (first) {
      controller.enqueue(Buffer.from("abc"));
      first = false;
    } else setTimeout(()=>controller.error(new TypeError("terminated")), 15);
  }}, {highWaterMark:0}));
}
function fixture(t, replies, overrides={}) {
  const root = mkdtempSync(join(tmpdir(),"video-save-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const calls = [];
  const store = createVolcanoVideoResultStore({
    root, maxBytes:10, retryDelayMs:0, prepareVideo:async()=>false,
    lookupImpl:async()=>[{address:"8.8.8.8"}],
    fetchImpl:async(url, options)=>{
      assert.equal(url.href,source);
      assert.equal(options.redirect,"manual");
      calls.push(new Headers(options.headers));
      return replies.shift()(options);
    },
    ...overrides,
  });
  return { calls, root, save:()=>store("task",source) };
}
test("repeated short reads with verified progress do not exhaust the upstream no-progress budget", async t=>{
  const replies=Array.from("abcdef",(letter,i)=>()=>video(letter, {
    "content-length":String(6-i), ...(i?{"content-range":"bytes "+i+"-5/6"}:{})
  },i?206:200));
  const {calls,root,save}=fixture(t,replies);
  await save();
  assert.equal(readFileSync(join(root,"task.mp4"),"utf8"),"abcdef");
  assert.equal(calls.length,6);
  assert.equal(calls[5].get("range"),"bytes=5-");
});

test("a terminated download resumes from persisted bytes, without publishing a partial video", async t=>{
  const {calls, root, save}=fixture(t,[interrupted,()=>video("def",{"content-range":"bytes 3-5/6","content-length":"3"},206)]);
  assert.equal(await save(),"/workbench/volcano-video/tasks/task/media");
  assert.deepEqual(readdirSync(root),["task.mp4"]);
  assert.equal(readFileSync(join(root,"task.mp4"),"utf8"),"abcdef");
  assert.equal(calls[1].get("range"),"bytes=3-");
  assert.equal(calls[1].get("if-range"),'"v1"');
});
test("a short body followed by a full response replaces partial bytes",async t=>{
  const {root,save}=fixture(t,[()=>video("abc"),()=>video("UVWXYZ",{etag:'"v2"'})]);
  await save();
  assert.equal(readFileSync(join(root,"task.mp4"),"utf8"),"UVWXYZ");
});
test("valid short 206 responses do not exhaust the upstream failure budget", async t=>{
  const parts=Array.from("bcdef",(byte,i)=>()=>video(byte,{
    "content-length":"1", "content-range":"bytes "+(i+1)+"-"+(i+1)+"/6",
  },206));
  const {calls,root,save}=fixture(t,[()=>video("a"),...parts]);
  await save();
  assert.equal(calls.length,6);
  assert.equal(readFileSync(join(root,"task.mp4"),"utf8"),"abcdef");
});
test("transient name lookup failures retry inside the same save", async t=>{
  let lookups=0;
  const {calls,save}=fixture(t,[()=>video("abcdef")],{lookupImpl:async()=>{
    if(!lookups++) throw Object.assign(new Error("Temporary DNS failure"),{code:"EAI_AGAIN"});
    return [{address:"8.8.8.8"}];
  }});
  await save();
  assert.equal(lookups,2);
  assert.equal(calls.length,1);
});
test("invalid offsets, changed entity, oversized video, invalid redirects and permanent errors never publish",async t=>{
  for (const reply of [
    ()=>video("ef",{"content-range":"bytes 4-5/6","content-length":"2"},206),
    ()=>video("def",{"content-range":"bytes 3-5/6","content-length":"3",etag:'"v2"'},206),
    ()=>video("abcdef",{"content-length":"11"}),
    ()=>new Response(null,{status:302,headers:{location:"https://127.0.0.1/"}}),
    ()=>new Response(null,{status:403}),
  ]) {
    const {root,calls,save}=fixture(t,[()=>video("abc"),reply]);
    await assert.rejects(save(),e=>!e.message.includes("secret"));
    assert.equal(calls.length,2);
    assert.deepEqual(readdirSync(root),[]);
  }
});
test("stalled streams and transient HTTP errors retry, exhausting attempts leaves nothing published", async t=>{
  const stall = ()=>video(new ReadableStream({start(controller){controller.enqueue(Buffer.from("ab"));}}));
  const busy = ()=>new Response(null,{status:503});
  const {root,calls,save}=fixture(t,[stall,busy,busy,busy,busy],{idleTimeoutMs:60});
  await assert.rejects(save(),/下载/);
  assert.equal(calls.length,5);
  assert.deepEqual(readdirSync(root),[]);
});

test("recovery reuses a valid published MP4 after interruption between rename and task update",async t=>{
  const {execFileSync}=await import("node:child_process");
  const {default:ffmpeg}=await import("ffmpeg-static");
  const root=mkdtempSync(join(tmpdir(),"video-recovery-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","color=c=blue:s=96x96:r=12","-t","1","-an","-c:v","libx264",join(root,"task.mp4")]);
  let lookups=0;
  const store=createVolcanoVideoResultStore({root,lookupImpl:async()=>{lookups++;return [{address:"8.8.8.8"}];},
    fetchImpl:async()=>assert.fail("already stored file was downloaded again")});
  assert.equal(await store("task",source),"/workbench/volcano-video/tasks/task/media");
  assert.equal(lookups,0);
  await assert.rejects(store("another",source),/downloaded again/);
});
