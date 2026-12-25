import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: ["src/lib/volcanoVideoDownload.ts"], bundle: true, write: false, format: "esm",
});
const { VideoDownload, InvalidVideoDownload } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);

function partial(body, range, etag = '"v1"') {
  return new Response(body, {status:206, headers:{
    "content-type":"video/mp4", "content-range":"bytes "+range, etag,
  }});
}

test("a real HTTP disconnect during an 11 MB transfer resumes in order and does not re-fetch the prefix", {timeout:15000}, async t => {
  const bytes=Buffer.alloc(11_478_574);
  for(let i=0;i<bytes.length;i++) bytes[i]=i%251;
  const starts=[];
  let sent=0, active=0, peak=0, interrupted=0;
  const server=createServer((req,res)=>{
    const [,from,to]=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    const start=Number(from), end=Math.min(bytes.length-1,Number(to));
    starts.push(start);
    active++;
    peak=Math.max(peak,active);
    res.on("close",()=>active--);
    res.writeHead(206,{"content-type":"video/mp4","content-range":"bytes "+start+"-"+end+"/"+bytes.length,
      "content-length":end+1-start, etag:'"fixture"'});
    if (end + 1 - start > 81_200) {
      interrupted++;
      sent+=81_200;
      res.write(bytes.subarray(start,start+81_200));
      setTimeout(()=>res.destroy(),100);
    } else {
      sent+=end+1-start;
      setTimeout(()=>res.end(bytes.subarray(start,end+1)),starts.length%2 ? 18 : 4);
    }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const fetchLocal=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(url,init)=>fetchLocal("http://127.0.0.1:"+server.address().port+url,init));
  const blob=await new VideoDownload("fixture","Alice").run(new AbortController().signal,()=>{});
  assert.equal(starts[1],81_200);
  assert.equal(interrupted,1);
  assert.equal(peak,2);
  assert.equal(sent,bytes.length);
  assert.ok(Buffer.from(await blob.arrayBuffer()).equals(bytes));
});

test("an initial network failure before the first byte also reduces range size", async t => {
  const ranges=[];
  t.mock.method(globalThis,"fetch",async (_,init)=>{
    ranges.push(init.headers.range);
    if(ranges.length===1) throw new TypeError("Failed to fetch");
    return partial("abc","0-2/3");
  });
  const data=await new VideoDownload("item","Alice").run(new AbortController().signal,()=>{});
  assert.equal(await data.text(),"abc");
  assert.deepEqual(ranges,["bytes=0-131071","bytes=0-65535"]);
});

test("a truncated body resumes at the first missing byte, including inside the initial range", async t => {
  const requests=[];
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    requests.push({url,headers:init.headers});
    return requests.length===1 ? partial("abc","0-5/6") : partial("def","3-5/6");
  });
  const job=new VideoDownload("item", "Alice");
  const progress=[];
  const blob=await job.run(new AbortController().signal, percent=>progress.push(percent));
  assert.equal(await blob.text(),"abcdef");
  assert.equal(blob.type,"video/mp4");
  assert.ok(progress.includes(50));
  assert.equal(requests.length,2);
  assert.equal(requests[1].url,"/workbench/volcano-video/tasks/item/media?download=1");
  assert.equal(requests[1].headers["X-Workbench-Account"],"Alice");
  assert.equal(requests[1].headers.range,"bytes=3-5");
  assert.equal(requests[1].headers["if-range"],'"v1"');
});

test("the client accepts consecutive shorter ranges only when each starts exactly at the next offset",async t=>{
  const ranges=[];
  t.mock.method(globalThis,"fetch",async (_,init)=>{
    ranges.push(init.headers.range);
    return ranges.length===1 ? partial("ab","0-1/6") : partial("cdef","2-5/6");
  });
  const blob=await new VideoDownload("item","Alice").run(new AbortController().signal,()=>{});
  assert.equal(await blob.text(),"abcdef");
  assert.equal(ranges[1],"bytes=2-5");
});

test("pause keeps bytes only in the job and resumes without requesting the prefix", async t => {
  const stop=new AbortController();
  const ranges=[];
  t.mock.method(globalThis,"fetch",async (_,init)=>{
    ranges.push(init.headers.range);
    return ranges.length===1 ? partial("abc","0-5/6") : partial("def","3-5/6");
  });
  const job=new VideoDownload("item","Alice");
  await assert.rejects(job.run(stop.signal, percent=>{if (percent===50) stop.abort();}));
  const resumed=await job.run(new AbortController().signal,()=>{});
  assert.equal(await resumed.text(),"abcdef");
  assert.equal(ranges.length,2);
  assert.equal(ranges[1],"bytes=3-5");
});

test("an ignored range, changed file or wrong byte positions cannot produce a mixed download",async t=>{
  const replies=[
    ()=>new Response("abcdef"),
    ()=>partial("def","3-5/6",'"v2"'),
    ()=>partial("def","3-5/8"),
    ()=>partial("abc","0-2/6"),
    ()=>partial("defg","3-5/6"),
  ];
  const mock=t.mock.method(globalThis,"fetch",()=>{});
  for (const reply of replies) {
    let first=true;
    mock.mock.mockImplementation(async()=>{
      if(!first) return reply();
      first=false;
      return partial("abc","0-5/6");
    });
    const job=new VideoDownload("item","Alice");
    await assert.rejects(job.run(new AbortController().signal,()=>{}),InvalidVideoDownload);
  }
});

test("a missing or unauthorized video is not retried",async t=>{
  for (const status of [401,403,404,412,416]) {
    const mock=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status}));
    const job=new VideoDownload("item","Alice");
    await assert.rejects(job.run(new AbortController().signal,()=>{}),InvalidVideoDownload);
    assert.equal(mock.mock.callCount(),1);
    mock.mock.restore();
  }
});
