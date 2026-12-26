import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";

const timestamp = "2026-01-01T00:00:00Z";
const shots = [1, 2, 3].map(order => ({
  id: "s" + order, order, startSeconds: order - 1, endSeconds: order,
  sceneSummary: "镜头" + order, imagePrompt: "画面" + order, videoPrompt: "动作" + order,
  sourceFrame: null, imageStatus: "idle", imageResultUrl: "", imageTaskId: "", imageError: "",
  imageApprovedAt: null, videoStatus: "idle", videoResultUrl: "", videoTaskId: "", videoError: "",
}));
const remix = {
  id: "one", title: "分析标题", overallScript: "整体脚本", status: "script_review", shots,
  aspectRatio: "9:16", imageModelId: "gpt-image-2", videoModelId: "seedance-2-image-to-video",
  sourceVideo: { mediaId: "src", fileName: "src.mp4", mimeType: "video/mp4", durationSeconds: 6, width: 480, height: 854 },
  productImages: [], frames: [], clipDuration: 5, scriptConfirmedAt: null, analysisCompletedAt: timestamp, updatedAt: timestamp, error: "",
};
const other = { ...remix, id: "two", title: "第二个项目", overallScript: "另一个脚本" };
const canvas = {
  id: "a", name: "画布 A", graph: { nodes: [], edges: [] }, updatedAt: timestamp, aspectRatio: "9:16",
  clips: [{ taskId: "clip", startSeconds: 0, endSeconds: 4 }],
};
const secondCanvas = { ...canvas, id: "b", name: "画布 B", clips: [] };
const job = { id: "first", canvasId: "a", status: "done", url: "/first.mp4", createdAt: timestamp, updatedAt: timestamp };
const image = { name: "one.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") };
const remixes = "/workbench/video-remixes";
const canvases = "/workbench/volcano-video/canvases";

const resolveExtensions = [".tsx", ".ts", ".mjs", ".js", ".json"];
async function client(entry) {
  const [file] = buildSync({ entryPoints: [entry], resolveExtensions, bundle: true, write: false, format: "esm" }).outputFiles;
  return import("data:text/javascript;base64," + Buffer.from(file.contents).toString("base64"));
}

test("saving remix edits cannot write stale generation results back to the server", async t => {
  const { saveVideoRemixScript } = await client("src/lib/videoRemixApi.ts");
  let payload;
  t.mock.method(globalThis, "fetch", async (_, init) => {
    payload = JSON.parse(init.body);
    return Response.json({ project: remix });
  });
  await saveVideoRemixScript("one", { title: "修改", overallScript: "台词", shots });
  assert.deepEqual(payload.shots[0], {
    id: "s1", order: 1, startSeconds: 0, endSeconds: 1, sceneSummary: "镜头1", imagePrompt: "画面1", videoPrompt: "动作1",
  });
});

test("empty or mismatched save responses cannot acknowledge a remix draft", async t => {
  const { saveVideoRemixScript } = await client("src/lib/videoRemixApi.ts");
  for (const project of [other, { ...remix, shots: [] }, { ...remix, overallScript: "   " }]) {
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ project }));
    await assert.rejects(saveVideoRemixScript("one", { title: "修改", overallScript: "台词", shots }));
    fetch.mock.restore();
  }
});

test("export history accepts only usable results for this canvas and keeps newest first", async t => {
  const { loadCanvasExports } = await client("src/lib/videoCanvasApi.ts");
  t.mock.method(globalThis, "fetch", async path => {
    assert.equal(path, canvases + "/a/exports");
    return Response.json({ exports: [
      { ...job, id: "expired", expiresAt: "2000-01-01T00:00:00Z" },
      { ...job, id: "other", canvasId: "b" }, { ...job, id: "missing", url: undefined },
      { ...job, id: "newer", createdAt: "2026-01-02T00:00:00Z" }, job,
    ] });
  });
  const history = await loadCanvasExports("a");
  assert.deepEqual(history.map(item => item.id), ["newer", "first"]);
});

// Same opt-in as volcanoVideoWorkspace.test.mjs. The browser has a disposable
// profile, no DNS, and an intercepted document, bundle, API and media.
const executablePath = process.env.VOLCANO_TEST_BROWSER;
const browserTest = executablePath ? test : test.skip;
let browser, js, css;
before(async () => {
  if (!executablePath) return;
  const { chromium } = createRequire(import.meta.url)("playwright");
  browser = await chromium.launch({ executablePath, args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });
  const files = buildSync({
    resolveExtensions, bundle: true, write: false, jsx: "automatic", outdir: "out",
    stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
      import { createRoot } from "react-dom/client";
      import { StrictMode } from "react";
      import { VideoRemixWorkspace } from "./src/VideoRemixWorkspace";
      import { VideoCanvasWorkspace } from "./src/VideoCanvasWorkspace";
      import "./src/styles.css";
      const root = createRoot(document.querySelector("main"));
      window.show = view => root.render(<StrictMode>{view === "remix" ? <VideoRemixWorkspace /> :
        view === "canvas" ? <VideoCanvasWorkspace accountId="canvas-account" onUseAssets={async () => {}} /> : null}</StrictMode>);
      window.show(location.hash.slice(1));
    ` },
  }).outputFiles;
  js = files.find(file => file.path.endsWith(".js")).text;
  css = files.find(file => file.path.endsWith(".css")).text;
});
after(() => browser?.close());

async function open(t, view, { projects = [remix, other], handle } = {}) {
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", cause => errors.push(cause.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.route("**/*", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><link rel="stylesheet" href="/app.css"><main class="workbench-layout"></main><script src="/app.js"></script>' });
    if (path === "/app.js") return route.fulfill({ contentType: "text/javascript", body: js });
    if (path === "/app.css") return route.fulfill({ contentType: "text/css", body: css });
    if (["media", "image"].includes(request.resourceType())) return route.abort();
    const result = await handle?.(path, request);
    if (result) return route.fulfill({ status: result.message ? 400 : 200, json: result });
    if (path === remixes) return route.fulfill({ json: { projects } });
    if (path.startsWith(remixes + "/") && request.method() === "GET")
      return route.fulfill({ json: { project: projects.find(p => path === remixes + "/" + p.id) } });
    if (path === canvases) return route.fulfill({ json: { canvases: [canvas, secondCanvas] } });
    if (path.endsWith("/tasks")) return route.fulfill({ json: { tasks: [{ id: "clip", input: { duration: 4, prompt: "A".repeat(100) }, status: "done", results: [] }] } });
    if (path.endsWith("/references")) return route.fulfill({ json: { assets: [] } });
    if (path.endsWith("/exports")) return route.fulfill({ json: { exports: [] } });
    errors.push(request.method() + " " + path);
    return route.abort();
  });
  await page.goto("https://video-tests.invalid/#" + view);
  return page;
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const picker = page => page.locator(".video-remix-project-picker select");
const chooseCanvas = (page, id) => page.getByLabel("选择画布").selectOption(id);
const upload = (page, files) => page.locator('input[accept="image/*"]').setInputFiles(files);
async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

browserTest("a partial product upload retains successes and all edits including changes made mid-upload", async t => {
  const gate = Promise.withResolvers();
  let saved;
  const page = await open(t, "remix", { handle: async (path, request) => {
    if (path.endsWith("/product-images")) {
      const { media } = request.postDataJSON();
      if (media.fileName === "bad.png") return { message: "图片无效" };
      await gate.promise;
      return { project: { ...remix, productImages: [{ ...media, mediaId: "p", previewUrl: media.dataUrl }] } };
    }
    if (path.endsWith("/script")) {
      saved = request.postDataJSON();
      return { project: { ...remix, ...saved } };
    }
  } });
  await page.getByLabel("项目标题").fill("我的标题");
  await page.getByPlaceholder("图像提示词").first().fill("新画面");
  await page.getByTitle("下移镜头").first().click();
  await upload(page, [image, { ...image, name: "bad.png" }]);
  await page.getByLabel("视频整体脚本").fill("上传时继续编辑");
  gate.resolve();
  await page.getByText(/图片无效/).waitFor();
  assert.equal(await page.getByAltText("one.png").count(), 1);
  assert.equal(await page.locator('input[accept="image/*"]').inputValue(), "");
  await button(page, "保存脚本").click();
  await page.locator(".video-remix-busy").waitFor({ state: "detached" });
  assert.equal(saved.title, "我的标题");
  assert.equal(saved.overallScript, "上传时继续编辑");
  assert.deepEqual(saved.shots.map(s => s.imagePrompt), ["画面2", "新画面", "画面3"]);
});

browserTest("a successful product response replaces only product images and leaves an untouched analyzed title intact on save", async t => {
  let saved;
  const page = await open(t, "remix", { handle: (path, request) => {
    if (path.endsWith("/product-images")) return { project: { ...remix, title: "旧标题", productImages: [{ mediaId: "p", fileName: "one.png" }] } };
    if (path.endsWith("/script")) {
      saved = request.postDataJSON();
      return { project: { ...remix, ...saved } };
    }
  } });
  await page.getByLabel("视频整体脚本").fill("修改脚本");
  await page.getByPlaceholder("镜头画面摘要").first().fill("修改摘要");
  await upload(page, image);
  await page.getByAltText("one.png").waitFor();
  assert.equal(await page.getByLabel("视频整体脚本").inputValue(), "修改脚本");
  assert.equal(await page.getByPlaceholder("镜头画面摘要").first().inputValue(), "修改摘要");
  await button(page, "保存脚本").click();
  await page.locator(".video-remix-busy").waitFor({ state: "detached" });
  assert.equal(saved.title, "分析标题");
});

browserTest("an upload finishing after project selection cannot take over or submit remaining files", async t => {
  const gate = Promise.withResolvers();
  let count = 0;
  const page = await open(t, "remix", { handle: async path => {
    if (path.endsWith("/product-images")) {
      count++;
      await gate.promise;
      return { project: { ...remix, productImages: [{ mediaId: "p", fileName: "one.png" }] } };
    }
  } });
  await page.getByLabel("项目标题").fill("草稿");
  const started = page.waitForRequest("**/product-images");
  await upload(page, [image, { ...image, name: "two.png" }]);
  await started;
  await picker(page).selectOption("two");
  await page.getByLabel("视频整体脚本").fill("修改另一个项目");
  const finished = page.waitForResponse("**/product-images");
  gate.resolve();
  await finished;
  await settle(page);
  assert.equal(await picker(page).inputValue(), "two");
  assert.equal(await page.getByLabel("视频整体脚本").inputValue(), "修改另一个项目");
  assert.equal(count, 1);
  await picker(page).selectOption("one");
  assert.equal(await page.getByLabel("项目标题").inputValue(), "草稿");
});

browserTest("polling updates generation results without resetting a prompt being edited", async t => {
  const running = { ...remix, status: "running", scriptConfirmedAt: timestamp, shots: [{ ...shots[0], imageStatus: "running" }, ...shots.slice(1)] };
  const page = await open(t, "remix", { projects: [running], handle: path => {
    if (path === remixes + "/one") return { project: { ...running, status: "partial", shots: [
      { ...shots[0], imageStatus: "ready", imageResultUrl: "/result.png" }, ...shots.slice(1),
    ] } };
  } });
  const prompt = page.locator("textarea").first();
  await prompt.fill("保留提示词");
  await page.getByAltText("商品再生分镜图").waitFor();
  assert.equal(await prompt.inputValue(), "保留提示词");
  assert.equal(await page.locator(".video-remix-shot-list").evaluate(el => el.scrollWidth <= el.clientWidth), true);
});

browserTest("a restart error can resume analysis, and a late poll cannot undo a project switch", async t => {
  const empty = { ...remix, status: "analyzing", shots: [], overallScript: "", analysisCompletedAt: null };
  const gate = Promise.withResolvers();
  let retried = false;
  const page = await open(t, "remix", { projects: [empty, other], handle: async path => {
    if (path === remixes + "/one/analyze") {
      retried = true;
      return { project: empty };
    }
    if (path === remixes + "/one") {
      if (!retried) return { project: { ...empty, status: "error", error: "服务重启中断" } };
      await gate.promise;
      return { project: remix };
    }
  } });
  await page.getByText("服务重启中断").waitFor();
  assert.equal(await page.locator("textarea").count(), 0);
  const polling = page.waitForRequest("**/video-remixes/one");
  await button(page, "重新分析").click();
  await polling;
  await picker(page).selectOption("two");
  const response = page.waitForResponse("**/video-remixes/one");
  gate.resolve();
  await response;
  await settle(page);
  assert.equal(await picker(page).inputValue(), "two");
  await picker(page).selectOption("one");
  await page.getByLabel("视频整体脚本").waitFor();
  assert.equal(await page.getByLabel("项目标题").inputValue(), "分析标题");
});

browserTest("a source without analysis results offers analysis, never an empty review or confirmation", async t => {
  const empty = { ...remix, status: "uploaded", shots: [], overallScript: "", analysisCompletedAt: null };
  const page = await open(t, "remix", { projects: [empty, { ...empty, id: "two", status: "script_review" }], handle: path => {
    if (path.endsWith("/analyze")) return { project: { ...remix, id: "two" } };
  } });
  await page.locator(".video-remix-project-settings").waitFor();
  assert.equal(await page.getByLabel("视频整体脚本").count(), 0);
  await picker(page).selectOption("two");
  assert.equal(await button(page, "确认脚本并进入分镜").count(), 0);
  await button(page, "重新分析").click();
  await page.getByLabel("视频整体脚本").waitFor();
  await page.getByLabel("视频整体脚本").fill("");
  assert.equal(await button(page, "保存脚本").isDisabled(), true);
});

browserTest("canvas starts unselected, guards dirty exits and restores timeline and graph edits across switches and remount", async t => {
  const page = await open(t, "canvas");
  await page.getByLabel("选择画布").waitFor();
  assert.equal(await button(page, "已保存").count(), 0);
  const guarded = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  assert.equal(await guarded(), false);
  await chooseCanvas(page, "a");
  await page.getByLabel("入点（秒）").fill("1");
  await page.getByLabel("添加任务").selectOption("clip");
  assert.equal(await guarded(), true);
  page.on("dialog", dialog => dialog.accept());
  await chooseCanvas(page, "b");
  assert.equal(await page.locator(".video-canvas-node").count(), 0);
  await chooseCanvas(page, "a");
  assert.equal(await page.getByLabel("入点（秒）").inputValue(), "1");
  await page.evaluate(() => window.show(null));
  await page.getByLabel("选择画布").waitFor({ state: "detached" });
  await page.evaluate(() => window.show("canvas"));
  await chooseCanvas(page, "a");
  assert.equal(await page.getByLabel("入点（秒）").inputValue(), "1");
  assert.equal(await page.locator(".video-canvas-node").count(), 1);
  assert.equal(await button(page, "合成并导出 MP4").isDisabled(), true);
});

browserTest("canvas edits made during a save stay dirty until acknowledged, then clear the exit guard and draft", async t => {
  const gate = Promise.withResolvers();
  let saved = canvas;
  const page = await open(t, "canvas", { handle: async (path, request) => {
    if (path === canvases) return { canvases: [saved] };
    if (path === canvases + "/a" && request.method() === "PATCH") {
      await gate.promise;
      saved = { ...saved, ...request.postDataJSON(), updatedAt: "2026-01-02T00:00:00Z" };
      return { canvas: saved };
    }
  } });
  await chooseCanvas(page, "a");
  const trim = page.getByLabel("入点（秒）");
  await trim.fill("1");
  await button(page, "保存画布 · 有修改").click();
  await trim.fill("2");
  gate.resolve();
  await button(page, "保存中…").waitFor({ state: "detached" });
  assert.equal(await trim.inputValue(), "2");
  assert.equal(await button(page, "合成并导出 MP4").isDisabled(), true);
  await button(page, "保存画布 · 有修改").click();
  await button(page, "已保存").waitFor();
  assert.equal(saved.clips[0].startSeconds, 2);
  assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), true);
  await page.reload();
  await chooseCanvas(page, "a");
  await button(page, "已保存").waitFor();
});

browserTest("canvas clips and exports stay idle until played and export downloads resume in the correct account", async t => {
  const url=canvases+"/a/exports/first/media";
  const page=await open(t,"canvas",{handle:path=>{
    if(path===canvases+"/a/exports") return {exports:[{...job,url}]};
    if(path.endsWith("/tasks")) return {tasks:[{id:"clip",status:"done",input:{duration:4,prompt:"test"},
      results:[{url:"/workbench/volcano-video/tasks/clip/media"}]}]};
  }});
  const reads=[];
  await page.route("**/media*", route=>{
    const req=route.request();
    reads.push({url:req.url(),headers:req.headers()});
    if(reads.length===1) return route.abort();
    return route.fulfill({status:206,contentType:"video/mp4",headers:{etag:'"canvas"',"content-range":"bytes 0-5/6"},body:"export"});
  });
  await chooseCanvas(page,"a");
  const download=page.getByRole("button",{name:/下载成片/});
  await download.waitFor();
  await settle(page);
  assert.equal(await page.locator("video[preload=metadata]").count(),0);
  assert.deepEqual(reads,[]);
  const event=page.waitForEvent("download");
  await download.click();
  const saved=await event;
  assert.equal(saved.suggestedFilename(),"video-canvas-first.mp4");
  assert.equal(await readFile(await saved.path(),"utf8"),"export");
  assert.equal(reads.length,2);
  assert.ok(reads.every(r=>r.url.endsWith(url+"?download=1") && r.headers["x-workbench-account"]==="canvas-account" && /^bytes=0-/.test(r.headers.range)));
});

browserTest("canvas history survives remount, excludes failed exports and ignores another canvas's late history", async t => {
  const gate = Promise.withResolvers();
  const page = await open(t, "canvas", { handle: async path => {
    if (path === canvases + "/b/exports") {
      await gate.promise;
      return { exports: [{ ...job, canvasId: "b", url: "/b.mp4" }] };
    }
    if (path === canvases + "/a/exports") return { exports: [
      { ...job, id: "failed", status: "error", error: "无法合成" },
      { ...job, id: "new", url: "/new.mp4", createdAt: "2026-01-02T00:00:00Z" }, job,
    ] };
  } });
  await chooseCanvas(page, "a");
  const downloads = page.locator("a[download]");
  await downloads.first().waitFor();
  await page.reload();
  await chooseCanvas(page, "a");
  await downloads.first().waitFor();
  const loading = page.waitForRequest("**/b/exports");
  await chooseCanvas(page, "b");
  await loading;
  assert.equal(await downloads.count(), 0);
  await chooseCanvas(page, "a");
  await downloads.first().waitFor();
  gate.resolve();
  await settle(page);
  assert.deepEqual(await downloads.evaluateAll(links => links.map(link => new URL(link.href).pathname)), ["/new.mp4", "/first.mp4"]);
  assert.match(await page.locator(".video-canvas-export-result video").first().getAttribute("src"), /^\/new.mp4/);
  for (const width of [390, 1280, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
});

browserTest("canvas excludes expired media from preview, clip selection and export", async t => {
  const expired = { id: "clip", input: { duration: 4, prompt: "旧成片" }, status: "done",
    resultExpired: true, results: [{ url: "/stale.mp4" }] };
  const page = await open(t, "canvas", { handle: path => {
    if (path.endsWith("/tasks")) return { tasks: [expired, { ...expired, id: "other" }] };
  } });
  await chooseCanvas(page, "a");
  await page.getByText("旧成片", { exact: true }).filter({ visible: true }).waitFor();
  assert.equal(await page.locator(".video-canvas-clip video").count(), 0);
  assert.match(await page.locator(".video-canvas-clip").innerText(), /已过期/);
  assert.equal(await page.getByLabel("添加已完成片段").locator("option[value=other]").count(), 0);
  assert.equal(await button(page, "合成并导出 MP4").isDisabled(), true);
  assert.equal(await button(page, "移除").isEnabled(), true);
});

browserTest("canvas retries a transient export read without losing downloads or repeating the POST", async t => {
  const page = await open(t, "canvas", { handle: path => {
    if (path === canvases + "/a/exports") return { exports: [job] };
  } });
  await page.clock.install();
  await chooseCanvas(page, "a");
  await page.locator('a[href="/first.mp4"]').waitFor();
  const next = { ...job, id: "next", createdAt: "2026-01-02T00:00:00Z", url: "/next.mp4" };
  const methods = [];
  await page.route("**/a/exports", route => {
    methods.push(route.request().method());
    if (route.request().method() === "POST") {
      return route.fulfill({ json: { export: { ...next, url: undefined, status: "running" } } });
    }
    if (methods.length === 2) return route.fulfill({ status: 503, json: { message: "导出查询暂不可用" } });
    return route.fulfill({ json: { exports: [next, job] } });
  });
  await button(page, "合成并导出 MP4").click();
  await page.getByRole("alert").waitFor();
  assert.equal(await button(page, "正在合成…").isDisabled(), true);
  assert.equal(await page.locator('a[href="/first.mp4"]').count(), 1);
  await page.clock.fastForward(10000);
  await page.locator('a[href="/next.mp4"]').waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.deepEqual(methods, ["POST", "GET", "GET"]);
});

browserTest("canvas bounds failed export polls and keeps manual recovery for the existing job", async t => {
  const page = await open(t, "canvas", { handle: path => {
    if (path === canvases + "/a/exports") return { exports: [{ ...job, status: "queued", url: undefined }] };
  } });
  await page.clock.install();
  await chooseCanvas(page, "a");
  await button(page, "正在合成…").waitFor();
  const methods = [];
  let online = false;
  await page.route("**/a/exports", route => {
    methods.push(route.request().method());
    return online ? route.fulfill({ json: { exports: [job] } }) : route.abort();
  });
  await page.clock.fastForward(2500);
  await button(page, "刷新导出记录").waitFor();
  for (let i = 0; i < 6; i++) {
    await page.clock.fastForward(60000);
    await settle(page);
  }
  assert.ok(methods.length > 1 && methods.length <= 5, JSON.stringify(methods));
  assert.equal(await button(page, "正在合成…").isDisabled(), true);
  online = true;
  await button(page, "刷新导出记录").click();
  await page.locator('a[href="/first.mp4"]').waitFor();
  assert.ok(methods.every(method => method === "GET"));
  assert.equal(await page.getByRole("alert").count(), 0);
});

browserTest("a queued export resumes after remount without posting a duplicate job", async t => {
  let pending = true, posts = 0;
  const page = await open(t, "canvas", { handle: (path, request) => {
    if (path !== canvases + "/a/exports") return;
    if (request.method() === "POST") posts++;
    return { exports: [pending ? { ...job, status: "queued", url: undefined } : job] };
  } });
  await chooseCanvas(page, "a");
  await button(page, "正在合成…").waitFor();
  await page.reload();
  await chooseCanvas(page, "a");
  await button(page, "正在合成…").waitFor();
  pending = false;
  await page.locator("a[download]").waitFor();
  assert.equal(posts, 0);
});

browserTest("a new export keeps previous downloads available and cannot be resubmitted while running", async t => {
  let posts = 0, done = false;
  const page = await open(t, "canvas", { handle: (path, request) => {
    if (path !== canvases + "/a/exports") return;
    const next = { ...job, id: "next", createdAt: "2026-01-03T00:00:00Z",
      status: done ? "done" : "running", url: done ? "/next.mp4" : undefined };
    if (request.method() === "POST") {
      posts++;
      return { export: next };
    }
    return { exports: posts ? [next, job] : [job] };
  } });
  await chooseCanvas(page, "a");
  await button(page, "合成并导出 MP4").click();
  await button(page, "正在合成…").waitFor();
  assert.equal(await button(page, "正在合成…").isDisabled(), true);
  assert.equal(await page.locator('a[href="/first.mp4"]').count(), 1);
  done = true;
  await page.locator('a[href="/next.mp4"]').waitFor();
  assert.equal(await page.locator("a[download]").count(), 2);
  assert.equal(posts, 1);
});

browserTest("a save from a closed canvas cannot erase newer edits in a remounted workspace", async t => {
  const gate = Promise.withResolvers();
  let saved = canvas;
  const page = await open(t, "canvas", { handle: async (path, request) => {
    if (path === canvases) return { canvases: [saved] };
    if (path === canvases + "/a" && request.method() === "PATCH") {
      await gate.promise;
      saved = { ...saved, ...request.postDataJSON(), updatedAt: "2026-01-02T00:00:00Z" };
      return { canvas: saved };
    }
  } });
  const trim = page.getByLabel("入点（秒）");
  async function remount() {
    await page.evaluate(() => window.show(null));
    await trim.waitFor({ state: "detached" });
    await page.evaluate(() => window.show("canvas"));
    await trim.waitFor();
  }
  await chooseCanvas(page, "a");
  await trim.fill("1");
  const started = page.waitForRequest("**/canvases/a");
  await button(page, "保存画布 · 有修改").click();
  await started;
  await remount();
  await trim.fill("2");
  const finished = page.waitForResponse("**/canvases/a");
  gate.resolve();
  await finished;
  await settle(page);
  await remount();
  assert.equal(await trim.inputValue(), "2");
  page.once("dialog", dialog => dialog.dismiss());
  await button(page, "保存画布 · 有修改").click();
  assert.equal(await button(page, "合成并导出 MP4").isDisabled(), true);
});

browserTest("long titles keep the active step and project controls visible at phone and desktop widths", async t => {
  const page = await open(t, "remix", { projects: [{ ...remix, title: "ABC".repeat(20) }] });
  await page.getByLabel("项目标题").waitFor();
  for (const width of [390, 1280, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.equal(await page.locator(".video-remix-step.active strong").evaluate(el =>
      el.getBoundingClientRect().right <= el.closest(".video-remix-steps").getBoundingClientRect().right), true);
    assert.equal(await button(page, "新建任务").evaluate(el => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return text.getClientRects().length;
    }), 1);
  }
});

browserTest("leaving during script confirmation cancels follow-up generation", async t => {
  const gate = Promise.withResolvers();
  const project = { ...remix, productImages: [{ mediaId: "p", fileName: "one.png" }] };
  const page = await open(t, "remix", { projects: [project, other], handle: async path => {
    if (path.endsWith("/script")) return { project };
    if (path.endsWith("/confirm-script")) {
      await gate.promise;
      return { project: { ...project, status: "script_confirmed", scriptConfirmedAt: timestamp } };
    }
  } });
  const confirming = page.waitForRequest("**/confirm-script");
  await button(page, "确认脚本并进入分镜").click();
  await confirming;
  await picker(page).selectOption("two");
  const response = page.waitForResponse("**/confirm-script");
  gate.resolve();
  await response;
  await settle(page);
  assert.equal(await page.getByLabel("视频整体脚本").inputValue(), "另一个脚本");
});
