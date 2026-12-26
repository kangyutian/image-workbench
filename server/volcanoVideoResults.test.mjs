import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "ffmpeg-static";
import ffprobe from "ffprobe-static";
import { createVolcanoVideoResultStore } from "./volcanoVideoResults.mjs";

const source = "https://media.example/movie.mp4?signature=secret";
function video(body, extra = {}, status = 200) {
  return new Response(body, { status, headers: {
    "content-type":"video/mp4", "content-length":"6", etag:'"v1"', ...extra,
  } });
}
function interrupted(bytes) {
  let first = true;
  return video(new ReadableStream({pull(controller) {
    if (first) {
      controller.enqueue(bytes.subarray(0,3));
      first = false;
    } else setTimeout(()=>controller.error(new TypeError("terminated")), 15);
  }}, {highWaterMark:0}), {"content-length":String(bytes.length)});
}
function fixture(t, replies, overrides={}) {
  const root = mkdtempSync(join(tmpdir(),"video-save-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const calls = [];
  const store = createVolcanoVideoResultStore({
    root, maxBytes:1024 * 1024, retryDelayMs:0,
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
  const bytes = sample(t);
  const replies=Array.from({length:6},(_,i)=>()=>video(bytes.subarray(i, i < 5 ? i+1 : undefined), {
    "content-length":String(bytes.length-i), ...(i?{"content-range":`bytes ${i}-${bytes.length-1}/${bytes.length}`}:{})
  },i?206:200));
  const {calls,root,save}=fixture(t,replies);
  await save();
  assert.deepEqual(readFileSync(join(root,"task.mp4")), bytes);
  assert.equal(calls.length,6);
  assert.equal(calls[5].get("range"),"bytes=5-");
});

test("a terminated download resumes from persisted bytes, without publishing a partial video", async t=>{
  const bytes = sample(t);
  const {calls, root, save}=fixture(t,[()=>interrupted(bytes),()=>video(bytes.subarray(3),{
    "content-range":`bytes 3-${bytes.length-1}/${bytes.length}`, "content-length":String(bytes.length-3),
  },206)]);
  assert.equal(await save(),"/workbench/volcano-video/tasks/task/media");
  assert.deepEqual(readdirSync(root),["task.mp4"]);
  assert.deepEqual(readFileSync(join(root,"task.mp4")),bytes);
  assert.equal(calls[1].get("range"),"bytes=3-");
  assert.equal(calls[1].get("if-range"),'"v1"');
});
test("a short body followed by a full response replaces partial bytes",async t=>{
  const bytes = sample(t);
  const {root,save}=fixture(t,[()=>video("abc"),()=>video(bytes,{etag:'"v2"', "content-length":String(bytes.length)})]);
  await save();
  assert.deepEqual(readFileSync(join(root,"task.mp4")),bytes);
});
test("valid short 206 responses do not exhaust the upstream failure budget", async t=>{
  const bytes = sample(t);
  const parts=Array.from({length:5},(_,i)=>()=>video(bytes.subarray(i+1, i < 4 ? i+2 : undefined),{
    "content-length":String(i < 4 ? 1 : bytes.length-5), "content-range":`bytes ${i+1}-${i < 4 ? i+1 : bytes.length-1}/${bytes.length}`,
  },206));
  const {calls,root,save}=fixture(t,[()=>video(bytes.subarray(0,1),{"content-length":String(bytes.length)}),...parts]);
  await save();
  assert.equal(calls.length,6);
  assert.deepEqual(readFileSync(join(root,"task.mp4")),bytes);
});
test("transient name lookup failures retry inside the same save", async t=>{
  let lookups=0;
  const {calls,save}=fixture(t,[mediaReply(sample(t))],{lookupImpl:async()=>{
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
    const {root,calls,save}=fixture(t,[()=>video("abc"),reply],{maxBytes:10});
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

const toolOptions = { timeout: 15_000, windowsHide: true };
const samples = new Map();
function sample(t, codec = "libx264", frames = 48, audio = false) {
  const key = [codec, frames, audio].join("-");
  if (samples.has(key)) return samples.get(key);
  const dir = mkdtempSync(join(tmpdir(), "video-fixture-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "source.mp4");
  const input = codec === "aac" ? ["-i", "sine=frequency=440", "-t", "1", "-c:a", "aac"] :
    ["-i", "testsrc2=size=320x240:rate=24", ...(audio ? ["-f", "lavfi", "-i", "sine=frequency=440", "-c:a", "aac"] : []),
      "-frames:v", String(frames), "-c:v", codec, "-threads", "2"];
  execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", ...input,
    "-movflags", frames ? "+faststart" : "+empty_moov+frag_keyframe", path], toolOptions);
  samples.set(key, readFileSync(path));
  return samples.get(key);
}

const partial = bytes => bytes.subarray(0, Math.floor(bytes.length * 0.6));
const mediaReply = bytes => () => video(bytes, { "content-length": String(bytes.length) });
function mediaFixture(t, bytes, prepareVideo) {
  return fixture(t, [mediaReply(bytes)], { prepareVideo });
}

for (const codec of ["libx264", "mpeg4"]) {
  test("first publish stores all frames as H.264 from " + codec, async t => {
    const bytes = sample(t, codec, 48, true);
    const { root, save } = mediaFixture(t, bytes);
    assert.equal(await save(), "/workbench/volcano-video/tasks/task/media");
    assert.deepEqual(readdirSync(root), ["task.mp4"]);
    const path = join(root, "task.mp4");
    if (codec === "libx264") assert.deepEqual(readFileSync(path), bytes);
    const info = execFileSync(ffprobe.path, ["-v", "error", "-select_streams", "v:0", "-count_frames",
      "-show_entries", "stream=codec_name,nb_read_frames", "-of", "json", path], toolOptions);
    assert.deepEqual(JSON.parse(info).streams, [{ codec_name: "h264", nb_read_frames: "48" }]);
  });

  test("first publish rejects truncated fast-start " + codec + " despite accurate Content-Length", async t => {
    const { root, save } = mediaFixture(t, partial(sample(t, codec)));
    await assert.rejects(save(), /video|视频/i);
    assert.deepEqual(readdirSync(root), []);
  });
}

test("audio alone and a declared H.264 track with zero frames never publish", async t => {
  for (const bytes of [sample(t, "aac"), sample(t, "libx264", 0)]) {
    const { root, save } = mediaFixture(t, bytes);
    await assert.rejects(save(), /video|视频/i);
    assert.deepEqual(readdirSync(root), []);
  }
});

test("the transcode itself must decode completely and cover the source", async t => {
  const input = sample(t, "mpeg4");
  for (const output of [partial(sample(t)), sample(t, "libx264", 12), input]) {
    const { root, save } = mediaFixture(t, input, async (_, path) => {
      writeFileSync(path, output);
      return true;
    });
    await assert.rejects(save(), /video|视频/i);
    assert.deepEqual(readdirSync(root), []);
  }
});

test("concurrent saves share a bounded video preparation limit", async t => {
  const bytes = sample(t);
  let active = 0, peak = 0;
  const prepare = async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 80));
    active--;
    return false;
  };
  const saves = Array.from({ length: 4 }, () => mediaFixture(t, bytes, prepare).save());
  await Promise.all(saves);
  assert.ok(peak <= 2, `ran ${peak} preparations simultaneously`);
});

test("failed replacement preserves the previous file and a later save repairs it", async t => {
  const full = sample(t);
  const damaged = partial(full);
  const { root, save } = fixture(t, [mediaReply(damaged), mediaReply(full)]);
  const path = join(root, "task.mp4");
  writeFileSync(path, damaged);
  await assert.rejects(save(), /video|视频/i);
  assert.deepEqual(readFileSync(path), damaged);
  assert.deepEqual(readdirSync(root), ["task.mp4"]);
  await save();
  assert.deepEqual(readFileSync(path), full);
});

test("a late download cannot replace another save's healthy published result", async t => {
  const published = sample(t);
  const late = sample(t, "libx264", 12);
  const { root, save } = fixture(t, [() => {
    writeFileSync(join(root, "task.mp4"), published);
    return mediaReply(late)();
  }]);
  assert.equal(await save(), "/workbench/volcano-video/tasks/task/media");
  assert.deepEqual(readdirSync(root), ["task.mp4"]);
  assert.ok(readFileSync(join(root, "task.mp4")).equals(published));
});

test("recovery reuses a valid published MP4 after interruption between rename and task update",async t=>{
  const root=mkdtempSync(join(tmpdir(),"video-recovery-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root, "task.mp4"), sample(t));
  let lookups=0;
  const store=createVolcanoVideoResultStore({root,lookupImpl:async()=>{lookups++;return [{address:"8.8.8.8"}];},
    fetchImpl:async()=>assert.fail("already stored file was downloaded again")});
  assert.equal(await store("task",source),"/workbench/volcano-video/tasks/task/media");
  assert.equal(lookups,0);
  await assert.rejects(store("another",source),/downloaded again/);
});
