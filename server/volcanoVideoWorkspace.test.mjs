import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { CME_VIDEO_MODELS } from "./volcanoVideo.mjs";
import { videoEstimatePricing } from "./volcanoCosts.mjs";

// Optional offline browser suite. Set VOLCANO_TEST_BROWSER to a Chromium executable
// with Playwright available to Node. Only the native download fixture uses loopback.
const executablePath = process.env.VOLCANO_TEST_BROWSER;
const browserTest = executablePath ? test : test.skip;
let browser, bundle;
before(async () => {
  if (!executablePath) return;
  const { chromium } = createRequire(import.meta.url)("playwright");
  browser = await chromium.launch({ executablePath, ignoreDefaultArgs: ["--disable-popup-blocking"],
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--no-proxy-server"] });
  bundle = buildSync({
    stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { VolcanoVideoWorkspace } from "./src/VolcanoVideoWorkspace";
      const root = createRoot(document.querySelector("main"));
      window.show = scope => root.render(<React.StrictMode>
        {scope && <VolcanoVideoWorkspace draftScope={scope} username="tester" adminUsage={<div>测试用量</div>}
          onShowCosts={window.costsEnabled ? () => {} : undefined}
          onManageKeys={() => document.title = "manage"} />}
      </React.StrictMode>);
      window.show("account-A");
    ` },
    bundle: true, write: false, jsx: "automatic",
  }).outputFiles[0].text;
});
after(async () => browser?.close());

const settings = { model: "doubao-seedance-2.0", prompt: "原提示", ratio: "16:9", duration: 6, resolution: "480p", generateAudio: false };
const task = { id: "task-1", kind: "video", status: "queued", createdAt: "2026-01-02T00:00:00Z", input: settings, results: [], error: "" };
const model = { id: settings.model, label: "测试模型", minDuration: 4, maxDuration: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, resolutions: ["480p", "720p"] };
const assets = [
  { id: "photo", name: "照片.png", mimeType: "image/png", kind: "image", url: "/photo" },
  { id: "clip", name: "镜头.mp4", mimeType: "video/mp4", kind: "video", url: "/clip", durationSeconds: 4 },
];
const image = { name: "test.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") };

async function setup(t, options = {}) {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(3000);
  t.after(() => page.close());
  if (options.clock) await page.clock.install();
  const posts = [], lookups = [], stages = [], errors = [];
  const uploadOffsets = new Map();
  const actions = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  page.on("dialog", dialog => {
    if (!options.confirmations) return dialog.accept();
    options.confirmations.push(dialog.message());
    return dialog.dismiss();
  });
  await page.route("**/*", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path.endsWith("/download-link") && options.link) return options.link(route);
    if (options.result && /\/tasks\/[^/]+\/(media|poster)$/.test(path)) return options.result(route);
    const reply = (json, status = 200) => route.fulfill({ status, json });
    if (path === "/") return route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><main></main><script src="/client.js"></script>' });
    if (path === "/client.js") return route.fulfill({ contentType: "text/javascript", body: bundle });
    if (path.endsWith("/capabilities") && options.failCapabilities) return reply({ message: "配置暂不可用" }, 503);
    if (path.endsWith("/capabilities")) return reply({ capabilities: {
      configured: true, models: [model], provider: "cme", ratios: ["9:16", "16:9"], ...options.capabilities,
    } });
    if (path.endsWith("/gallery")) {
      options.galleryAccounts?.push(req.headers()["x-workbench-account"]);
      return reply({ videos: options.videos || [] });
    }
    if (path.endsWith("/templates")) return reply({ templates: [] });
    if (path.endsWith("/references")) return reply({ assets });
    if (path.endsWith("/canvases")) return reply({ canvases: [] });
    if (path.endsWith("/tasks") && req.method() === "GET") {
      options.historyAccounts?.push(req.headers()["x-workbench-account"]);
      if (options.failHistory) return reply({ message: "历史服务中断" }, 503);
      return reply({ tasks: options.tasks || [] });
    }
    if (path.endsWith("/reconcile") || path.endsWith("/retry")) {
      actions.push([req.method(), path]);
      if (options.conflict) return reply({ message: "暂无法确认，请稍后核对" }, 409);
      return reply({ task, message: "已找到上游任务" });
    }
    if (path.includes("/volcano-video/uploads/")) {
      const headers = req.headers();
      if (!headers["x-workbench-account"]) return reply({}, 400);
      const key = headers["x-workbench-account"] + path;
      const offset = uploadOffsets.get(key) ?? 0;
      if (req.method() === "GET") return reply({ next: offset });
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers["content-range"]);
      if (req.method() !== "PUT" || !range || Number(range[1]) !== offset) return reply({}, 400);
      const [next, size] = [Number(range[2])+1, Number(range[3])];
      stages.push([path, headers["content-range"]]);
      if (options.dropPart === stages.length) return route.abort();
      if (options.failStage === stages.length) return reply({ message: "暂存失败" }, 400);
      uploadOffsets.set(key, next);
      if (next < size) return reply({ next });
      if (headers["content-type"] === "video/mp4") return reply({ next, asset:{...assets[1],size} });
      const media = { fileName:new URL(req.url()).searchParams.get("name"), mimeType:headers["content-type"], size };
      return reply({ next, media: { ...media, stagedUploadId: "upload-" + stages.length } });
    }
    if (path.endsWith("/tasks") && req.method() === "POST") {
      posts.push(req.postData());
      if (options.losePost === posts.length) return route.abort();
      return reply({ task: { ...task, input: req.postDataJSON() } });
    }
    if (path.includes("/submissions/")) {
      lookups.push(path.split("/").at(-1));
      if (options.lookup === "offline") return route.abort();
      return options.lookup === "found" ? reply({ task }) : reply({}, 404);
    }
    return route.abort();
  });
  if (options.noStorage) await page.addInitScript(() => Object.defineProperty(window, "indexedDB", { value: undefined }));
  if (options.costs) await page.addInitScript(() => { window.costsEnabled = true; });
  await page.goto(options.origin || "https://volcano.invalid/");
  const prompt = page.getByLabel("提示词", { exact: true });
  const button = name => page.getByRole("button", { name, exact: true });
  const upload = files => page.locator('input[accept="image/*"]').setInputFiles(files);
  const expectPrompt = value => page.waitForFunction(expected => document.querySelector("textarea")?.value === expected, value);
  return { page, posts, lookups, stages, actions, prompt, button, upload, expectPrompt };
}

const moMaCapabilities = {
  models: Object.entries(CME_VIDEO_MODELS).filter(([, item]) => item.apiModelId).map(([id, item]) => ({ id, ...item })),
  estimatePricing: videoEstimatePricing({ role: "admin" }, "cme", CME_VIDEO_MODELS, "3650"),
};
const flashId = "doubao-seedance-2.5-flash";

async function settleHistory(page, response) {
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

// Hold only the first history read. Submissions and later reads still hit the normal fixture.
async function holdHistory(page, tasks) {
  const gate = Promise.withResolvers();
  let reads = 0;
  await page.route("**/volcano-video/tasks", async route => {
    if (route.request().method() !== "GET" || ++reads > 1) return route.fallback();
    await gate.promise;
    return route.fulfill({ json: { tasks } });
  });
  return {
    started: page.waitForRequest(req => req.method() === "GET" && req.url().endsWith("/tasks")),
    reads: () => reads,
    async release() {
      const response = page.waitForResponse(r => r.request().method() === "GET" && r.url().endsWith("/tasks"));
      gate.resolve();
      await settleHistory(page, response);
    },
  };
}

browserTest("late history cannot erase an accepted task or stop its next poll", async t => {
  const options = { clock: true };
  const { page, button, prompt, posts } = await setup(t, options);
  await page.getByText("还没有官方视频任务").waitFor();
  const stale = await holdHistory(page, []);
  await button("刷新任务").click();
  await stale.started;
  await prompt.fill("新任务");
  await button("开始生成").click();
  await page.locator(".status-queued").waitFor();
  await stale.release();
  assert.deepEqual(await page.locator(".volcano-video-task-prompt").allTextContents(), ["新任务"]);
  options.tasks = [{ ...task, status: "running", input: JSON.parse(posts[0]) }];
  await page.clock.fastForward(5100);
  await page.locator(".status-running").waitFor();
  assert.equal(posts.length, 1);
});

browserTest("late poll cannot undo cancellation even when the response lacks updatedAt", async t => {
  const queued = { ...task, updatedAt: "2026-01-02T00:01:00Z" };
  const { page, button } = await setup(t, { clock: true, tasks: [queued] });
  await button("取消").waitFor();
  await page.route("**/tasks/task-1/cancel", route => route.fulfill({ json: { task: { ...task, status: "cancelled" } } }));
  const stale = await holdHistory(page, [{ ...queued, status: "running" }, { ...task, id: "other", status: "done" }]);
  await page.clock.fastForward(5100);
  await stale.started;
  await button("取消").click();
  await page.locator(".status-cancelled").waitFor();
  await stale.release();
  assert.deepEqual(await page.locator(".status-pill").allTextContents(), ["已取消", "已完成"]);
  await page.clock.fastForward(10000);
  assert.equal(stale.reads(), 1);
});

browserTest("history merges per task without rolling back a newer result", async t => {
  const options = { tasks: [{ ...task, status: "done", updatedAt: "2026-01-03T00:00:00Z" }] };
  const { page, button } = await setup(t, options);
  await page.locator(".status-done").waitFor();
  options.tasks = [{ ...task, status: "done", updatedAt: "2026-01-02T00:01:00Z", warning: "旧状态" },
    { ...task, id: "other", status: "running" }];
  await button("刷新任务").click();
  await page.locator(".status-running").waitFor();
  assert.equal(await page.locator(".status-done").count(), 1);
  assert.equal(await page.getByText("旧状态").count(), 0);
  assert.equal(await page.locator(".volcano-video-task").count(), 2);
});

browserTest("slow history reads never overlap on mount, polling or manual refresh", async t => {
  const historyAccounts = [];
  const { page, button } = await setup(t, { clock: true, tasks: [task], historyAccounts });
  await page.locator(".status-queued").waitFor();
  assert.deepEqual(historyAccounts, ["account-A"]);
  const slow = await holdHistory(page, [{ ...task, status: "done" }]);
  await page.clock.fastForward(5100);
  await slow.started;
  await page.clock.fastForward(5100);
  await button("刷新任务").click();
  await slow.release();
  assert.equal(slow.reads(), 1);
  assert.equal(await page.locator(".status-done").count(), 1);
});

browserTest("failed history polling reports the interruption and clears it on recovery", async t => {
  const options = { tasks: [task], clock: true };
  const { page, posts } = await setup(t, options);
  await page.locator(".status-queued").waitFor();
  options.failHistory = true;
  const failed = page.waitForResponse("**/volcano-video/tasks");
  await page.clock.fastForward(5100);
  await settleHistory(page, failed);
  assert.match((await page.getByRole("alert").allTextContents()).join(""), /历史服务中断/);
  assert.equal(await page.locator(".status-queued").count(), 1);
  options.failHistory = false;
  options.tasks = [{ ...task, status: "done" }];
  await page.clock.fastForward(15000);
  await page.locator(".status-done").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.equal(posts.length, 0);
});

browserTest("undated history rows do not hide other results or crash the workbench", async t => {
  const {page} = await setup(t,{tasks:[
    {...task,createdAt:undefined,status:"done"},
    {...task,id:"newer",status:"done"},
  ]});
  await page.locator(".volcano-video-task").nth(1).waitFor();
  assert.equal(await page.locator(".volcano-video-task time").count(),1);
});

browserTest("a truncated history response keeps existing results until a valid refresh", async t => {
  const {page,button} = await setup(t,{tasks:[{...task,status:"done"}]});
  await page.locator(".status-done").waitFor();
  await page.route("**/volcano-video/tasks", route => route.fulfill({
    contentType:"application/json",body:'{"tasks":[',
  }), { times:1 });
  const failed = page.waitForResponse("**/volcano-video/tasks");
  await button("刷新任务").click();
  await settleHistory(page, failed);
  assert.equal(await page.locator(".status-done").count(),1);
  await page.locator("#my-videos").getByRole("alert").waitFor();
  await button("刷新任务").click();
  await page.locator("#my-videos").getByRole("alert").waitFor({state:"detached"});
});

browserTest("a hung task refresh releases the next poll without duplicating generation", async t => {
  const options = {clock:true,tasks:[task]};
  const {page,button,posts} = await setup(t,options);
  await page.locator(".status-queued").waitFor();
  const blocked = Promise.withResolvers();
  await page.route("**/volcano-video/tasks", route => blocked.resolve(route), {times:1});
  await button("刷新任务").click();
  await blocked.promise;
  await page.clock.fastForward(61000);
  await page.locator("#my-videos").getByRole("alert").waitFor();
  assert.equal(await page.locator(".status-queued").count(),1);
  options.tasks = [{...task,status:"done"}];
  await page.clock.fastForward(16000);
  await page.locator(".status-done").waitFor();
  assert.equal(posts.length,0);
});

browserTest("a phone shows the main download without having to scroll past the script or filenames", async t => {
  const {page,button} = await setup(t, {capabilities:{teamGallery:true}, tasks:[{
    ...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}],
    input:{...settings,prompt:"动作和运镜\n".repeat(20),referenceImages:[{fileName:"商品正面".repeat(25)+".png"}]},
  }]});
  await page.addStyleTag({path:"src/styles.css"});
  await page.setViewportSize({width:390,height:720});
  await button("高速下载").waitFor();
  await page.locator("#my-videos").evaluate(el => el.scrollIntoView());
  assert.equal(await button("高速下载").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight),true);
});

browserTest("recovery under the error filter shows the accepted result instead of an empty list", async t => {
  const {page,button} = await setup(t, {tasks:[{...task,status:"error",resumeAvailable:true}]});
  await page.getByLabel("筛选任务状态").selectOption("error");
  await button("恢复结果").click();
  await page.locator("#my-videos .status-queued").waitFor();
});

browserTest("missing capabilities leave history available and can be retried without losing the draft", async t => {
  const options = { failCapabilities: true, tasks: [{ ...task, status: "done" }] };
  const { page, button, prompt } = await setup(t, options);
  await page.getByText(/配置暂不可用/).waitFor();
  await prompt.fill("编辑中");
  await page.locator(".status-done").waitFor();
  assert.equal(await button("开始生成").isDisabled(), true);
  options.failCapabilities = false;
  await button("重试加载").click();
  await page.getByText(/配置暂不可用/).waitFor({ state: "detached" });
  assert.equal(await prompt.inputValue(), "编辑中");
  assert.equal(await button("开始生成").isEnabled(), true);
});

browserTest("task refresh also recovers missing capabilities", async t => {
  const options = { failCapabilities: true };
  const { page, button, prompt } = await setup(t, options);
  await page.getByText(/配置暂不可用/).waitFor();
  await prompt.fill("保留草稿");
  options.failCapabilities = false;
  options.tasks = [{ ...task, status: "done" }];
  await button("刷新任务").click();
  await page.locator(".status-done").waitFor();
  await page.getByText(/配置暂不可用/).waitFor({ state: "detached" });
  assert.equal(await button("开始生成").isEnabled(), true);
  assert.equal(await prompt.inputValue(), "保留草稿");
});

browserTest("missing history does not disable generation and can be refreshed independently", async t => {
  const options = { failHistory: true };
  const { page, button, prompt } = await setup(t, options);
  await page.getByText(/历史服务中断/).waitFor();
  await prompt.fill("继续编辑");
  await page.getByText(/当前服务：移动云/).waitFor();
  assert.equal(await button("开始生成").isEnabled(), true);
  options.failHistory = false;
  await button("刷新任务").click();
  await page.getByText("还没有官方视频任务").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.equal(await prompt.inputValue(), "继续编辑");
});

browserTest("expired results keep usage but expose no poster, playback or download even with a URL", async t => {
  const expired = { ...task, status: "done", resultExpired: true, providerUsage: { completion_tokens: 123 } };
  const { page, button } = await setup(t, { tasks: [
    { ...expired, results: [{ url: "/workbench/volcano-video/tasks/task-1/media" }] },
    { ...expired, id: "cleared" },
  ] });
  const rows = page.locator(".volcano-video-task");
  await rows.first().waitFor();
  assert.equal(await rows.locator("img,video,a[download]").count(), 0);
  assert.equal(await button("播放我的成片").count(), 0);
  for(const label of ["下载视频","高速下载","复制链接","备用下载"]) assert.equal(await button(label).count(), 0);
  assert.equal(await rows.getByText(/已过期/).count(), 2);
  assert.equal(await rows.getByText(/123 tokens/).count(), 2);
});

browserTest("MoMA switches 1080p to Flash at 720p and keeps each queued model and price separate", async t => {
  const { page, prompt, button, posts } = await setup(t, { costs: true, capabilities: moMaCapabilities });
  const field = name => page.locator(".volcano-video-settings").getByLabel(name);
  await field("模型").selectOption("doubao-seedance-2.5");
  await field("时长").selectOption("15");
  await field("分辨率").selectOption("1080p");
  await prompt.fill("标准");
  await button("加入批量任务").click();
  await field("模型").selectOption({ label: "Seedance 2.5 Flash" });
  assert.equal(await field("分辨率").inputValue(), "720p");
  assert.deepEqual(await field("分辨率").locator("option").allTextContents(), ["480p", "720p"]);
  await page.getByLabel("本次预估费用").getByText("¥10.88").waitFor();
  await prompt.fill("快速");
  await button("加入批量任务").click();
  await button("批量提交").click();
  await page.getByRole("region", { name: "批量视频任务" }).waitFor({ state: "detached" });
  assert.deepEqual(posts.map(text => {
    const { model, resolution, duration } = JSON.parse(text);
    return [model, resolution, duration];
  }), [["doubao-seedance-2.5", "1080p", 15], [flashId, "720p", 15]]);
});

browserTest("switching to Flash preserves over-limit images and blocks staging until corrected", async t => {
  const { page, button, posts, stages, upload } = await setup(t, { capabilities: moMaCapabilities });
  const select = page.locator(".volcano-video-settings").getByLabel("模型");
  await select.selectOption("doubao-seedance-2.5");
  await upload(Array.from({ length: 11 }, (_, i) => ({ ...image, name: i + ".png" })));
  await page.getByText("参考图片（11/30）").waitFor();
  await select.selectOption(flashId);
  await page.getByText("参考图片（11/10）").waitFor();
  await page.getByText(/Flash.*最多支持 10 张参考图片/).waitFor();
  assert.equal(await button("开始生成").isDisabled(), true);
  assert.equal(await button("加入批量任务").isDisabled(), true);
  await select.selectOption("doubao-seedance-2.5");
  assert.equal(await button("开始生成").isEnabled(), true);
  assert.equal(stages.length + posts.length, 0);
});

browserTest("quotes update before submission and include only the queued drafts in the batch confirmation", async t => {
  const pro = { ...model, id: "doubao-seedance-2.5", label: "Seedance 2.5", maxDuration: 30, resolutions: ["720p", "1080p"] };
  const confirmations = [];
  const { page, button, prompt, posts } = await setup(t, { costs: true, confirmations, capabilities: {
    models: [model, pro], estimatePricing: { payBps: 4000, rates: {
      [model.id]: { "720p": [92, 56] }, [pro.id]: { "720p": [140, 84], "1080p": [154, 92] },
    } },
  } });
  const quote = page.getByLabel("本次预估费用");
  await quote.getByText("¥3.97").waitFor();
  assert.match(await quote.innerText(), /108,000 tokens/);
  assert.match(await quote.innerText(), /¥36\.80\/百万 tokens/);
  await prompt.fill("@");
  await page.getByRole("option", { name: /镜头/ }).click();
  await quote.getByText("¥4.35").waitFor();
  assert.match(await quote.innerText(), /194,400 tokens/);
  assert.match(await quote.innerText(), /¥22\.40\/百万 tokens/);
  await button("加入批量任务").click();
  await quote.getByText("¥3.97").waitFor();
  for (const [label, value] of [["模型", pro.id], ["时长", "15"], ["分辨率", "1080p"]]) {
    await page.locator(".volcano-video-settings").getByLabel(label).selectOption(value);
  }
  await quote.getByText("¥44.91").waitFor();
  assert.match(await quote.innerText(), /729,000 tokens/);
  assert.match(await quote.innerText(), /¥61\.60\/百万 tokens/);
  await prompt.fill("第二条");
  await button("加入批量任务").click();
  const batch = page.getByRole("region", { name: "批量视频任务" });
  await batch.getByText(/预估合计.*¥49\.26/).waitFor();
  await page.locator(".volcano-video-settings").getByLabel("时长").selectOption("-1");
  await quote.getByText("¥11.98–¥89.81").waitFor();
  await button("批量提交").click();
  assert.match(confirmations[0], /预估合计.*¥49\.26/);
  await batch.getByRole("button", { name: "移除" }).first().click();
  await batch.getByText(/预估合计.*¥44\.91/).waitFor();
  assert.equal(posts.length, 0);
});

browserTest("history shows the completion count used for pricing, even when the total is missing or differs", async t => {
  const completed = { ...task, status: "done", estimatedMicroCny: 45031140, input: {
    ...settings, model: "doubao-seedance-2.5", duration: 15, resolution: "1080p",
  } };
  const { page } = await setup(t, { costs: true, tasks: [
    { ...completed, providerUsage: { completion_tokens: 731025 } },
    { ...completed, id: "task-2", providerUsage: { completion_tokens: 731025, total_tokens: 800000 } },
  ] });
  const usage = page.locator(".volcano-video-usage");
  await usage.first().waitFor();
  assert.equal(await usage.count(), 2);
  for (const text of await usage.allInnerTexts()) assert.match(text, /731,025 tokens.*¥45\.03/);
  assert.match(await usage.nth(1).innerText(), /800,000 tokens/);
});

browserTest("personal history loads covers only, retries a failed range and saves the exact video once", async t => {
  const bytes=Buffer.alloc(1150000);
  for(let i=0;i<bytes.length;i++) bytes[i]=i%251;
  const requests=[];
  let covers=0;
  const {page,posts,button}=await setup(t,{
    tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    result:route=>{
      const req=route.request();
      if(req.url().includes("/poster?")) { covers++; return route.fulfill({contentType:"image/png",body:image.buffer}); }
      const headers=req.headers();
      requests.push(headers);
      const match=/^bytes=(\d+)-(\d+)$/.exec(headers.range);
      if(!match || requests.length===2) return route.abort();
      const start=Number(match[1]),end=Math.min(Number(match[2]),bytes.length-1);
      return route.fulfill({status:206,headers:{etag:'"v1"',"content-range":"bytes "+start+"-"+end+"/"+bytes.length},
        contentType:"video/mp4",body:bytes.subarray(start,end+1)});
    },
  });
  const play=button("播放我的成片");
  await play.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector(".my-video-preview img")?.naturalWidth>0);
  assert.equal(covers,1);
  assert.equal(await page.locator(".my-video-preview video").count(),0);
  assert.equal(requests.length,0);
  assert.equal(await page.locator(".my-video-preview").getByRole("button",{name:"备用下载"}).count(),1);
  const saved=page.waitForEvent("download",{timeout:8000});
  await button("备用下载").click();
  const download=await saved;
  assert.equal(download.suggestedFilename(),"seedance-task-1.mp4");
  assert.deepEqual(await readFile(await download.path()),bytes);
  assert.ok(requests.every(headers=>headers["x-workbench-account"]==="account-A"));
  assert.ok(requests.slice(1).every(headers=>headers["if-range"]==='"v1"'));
  assert.equal(requests.filter(headers=>headers.range===requests[0].range).length,1);
  const retryStart = Number(/^bytes=(\d+)-/.exec(requests[1].range)[1]);
  const retried = requests.slice(2).filter(headers => headers.range.startsWith("bytes="+retryStart+"-"));
  assert.equal(retried.length,1);
  assert.equal(retried[0].range, "bytes="+retryStart+"-"+(retryStart+65535));
  assert.equal(posts.length,0);
  await play.click();
  assert.match(await page.locator(".my-video-preview video").getAttribute("src"),/task-1\/media\?v=/);
  assert.equal(await page.locator(".my-video-preview video").getAttribute("controlslist"),"nodownload");
  await button("视频画布").click();
  await page.locator(".my-video-preview video").waitFor({state:"detached"});
  await button("视频生成").click();
  await play.waitFor();
  assert.equal(await page.locator(".my-video-preview video").count(),0);
});

browserTest("slow fast-link handoff cannot trigger a second save when the owner selects backup", async t => {
  const waiting = Promise.withResolvers();
  const {page, button} = await setup(t, {
    tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    link: route => waiting.resolve(route),
    result: route => route.abort(),
  });
  await page.evaluate(() => {
    window.saves = [];
    document.addEventListener("click", e => {
      if (e.target.tagName === "A") { e.preventDefault(); window.saves.push(e.target.href); }
    });
  });
  await button("高速下载").click();
  const link = await waiting.promise;
  const started = page.waitForRequest(req => req.url().includes("/media?download"));
  await button("备用下载").click();
  await started;
  await link.fulfill({json:{source:"workbench", expiresAt:Date.now()+600000, url:"/workbench/volcano-video/downloads/task-1?ticket=fixture"}});
  await button("高速下载").waitFor();
  assert.deepEqual(await page.evaluate(() => window.saves), []);
  assert.equal(await button("高速下载").isDisabled(), true);
  await button("暂停下载").click();
  await button("继续下载").waitFor();
  assert.equal(await button("高速下载").isEnabled(), true);
});

browserTest("manual copy removes an expired ticket and lets the owner request a fresh one", async t => {
  let issue = 0;
  const {page, button} = await setup(t, {
    clock:true, tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    link:async route => {
      const now = await route.request().frame().evaluate(() => Date.now());
      return route.fulfill({json:{source:"workbench", expiresAt:now+60000,
        url:"/workbench/volcano-video/downloads/task-1?ticket=" + (++issue)}});
    },
  });
  await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:undefined}));
  const link = page.getByLabel("临时下载链接");
  await button("复制链接").click();
  assert.match(await link.inputValue(), /ticket=1$/);
  await page.clock.fastForward(90000);
  await link.waitFor({state:"detached"});
  await page.getByText(/链接已过期/).waitFor();
  await button("复制链接").click();
  assert.match(await link.inputValue(), /ticket=2$/);
});

browserTest("a submitted video is immediately visible after filtering to completed tasks", async t => {
  const { page, button, prompt, posts } = await setup(t, {tasks:[{...task,id:"prior",status:"done"}]});
  await page.getByLabel("筛选任务状态").selectOption("done");
  await prompt.fill("新提交的任务");
  await button("开始生成").click();
  await page.locator("#my-videos").getByText("新提交的任务",{exact:true}).waitFor();
  await page.locator("#my-videos .status-queued").waitFor();
  assert.equal(posts.length,1);
});

browserTest("my videos search combines prompt, filename or task ID with status and clears on new submissions", async t => {
  const {page,button,prompt} = await setup(t, {tasks:[
    {...task, id:"ABC-11", status:"done", input:{...settings,prompt:"清晨街景",referenceImages:[{fileName:"Summer.png"}]}},
    {...task, id:"def-22", status:"error",input:{...settings,prompt:"室内街景",references:[{type:"video",fileName:"冬天.mp4"}]}},
  ]});
  const search = page.getByRole("searchbox", {name:"搜索我的任务"});
  const rows = page.locator(".volcano-video-task-prompt");
  await search.fill("  suMMER  ");
  assert.deepEqual(await rows.allTextContents(), ["清晨街景"]);
  await search.fill("冬天");
  assert.deepEqual(await rows.allTextContents(), ["室内街景"]);
  await search.fill("abc-11");
  assert.deepEqual(await rows.allTextContents(), ["清晨街景"]);
  await page.getByLabel("筛选任务状态").selectOption("error");
  assert.equal(await rows.count(), 0);
  await button("清除筛选").click();
  assert.equal(await rows.count(), 2);
  await search.fill("室内");
  assert.deepEqual(await rows.allTextContents(), ["室内街景"]);
  await prompt.fill("新片");
  await button("开始生成").click();
  await page.locator("#my-videos .status-queued").waitFor();
  assert.equal(await search.inputValue(), "");
});

browserTest("narrow screens keep long scripts compact and expandable without hiding failures or short prompts", async t => {
  const script = "白色T恤，清晨阳光。\n".repeat(20) + "最后一镜";
  const { page, button } = await setup(t,{tasks:[
    {...task, status:"error",error:"上游服务暂不可用",input:{...settings,prompt:script}},
    {...task, id:"brief",status:"done"},
  ]});
  await page.addStyleTag({path:"src/styles.css"});
  await page.setViewportSize({width:390,height:760});
  const line = page.locator(".volcano-video-task-prompt").first();
  await line.waitFor();
  const contained = () => line.evaluate(el => el.scrollHeight > el.clientHeight);
  assert.equal(await contained(),true);
  assert.equal(await page.locator(".volcano-video-task-error").isVisible(),true);
  await button("展开提示词").click();
  assert.equal(await contained(),false);
  assert.equal(await line.textContent(),script);
  await button("收起提示词").click();
  assert.equal(await contained(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
});

browserTest("restoring another video cannot unlock a pending recovery and failures stay beside their video", async t => {
  const recoverable = {...task,status:"error",resumeAvailable:true};
  const {page,button} = await setup(t, {tasks:[recoverable,{...recoverable,id:"task-2"}]});
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  await page.route("**/tasks/task-1/retry", route => first.resolve(route));
  await page.route("**/tasks/task-2/retry", route => second.resolve(route));
  const rows = page.locator(".volcano-video-task");
  await button("恢复结果").first().click();
  const start = await first.promise;
  await rows.nth(1).getByRole("button",{name:"恢复结果"}).click();
  const next = await second.promise;
  assert.equal(await rows.first().getByRole("button").first().isDisabled(),true);
  await next.fulfill({status:409,json:{message:"该成片正在恢复"}});
  await rows.nth(1).getByText("该成片正在恢复").waitFor();
  assert.equal(await rows.first().getByRole("button").first().isDisabled(),true);
  await start.fulfill({json:{task}});
  await rows.first().getByText("排队中",{exact:true}).waitFor();
});

browserTest("only an explicit owner action requests a link, and copy keeps the real expiry", async t => {
  const requests=[];
  const url="https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/fixture.mp4?X-Tos-Signature=example";
  const {page,button,posts}=await setup(t,{
    tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    link:route=>{
      requests.push([route.request().method(), route.request().headers()["x-workbench-account"]]);
      return route.fulfill({json:{source:"provider",expiresAt:Date.now()+600000,url}});
    }
  });
  await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copied=text}}}));
  await button("高速下载").waitFor();
  assert.equal(requests.length,0);
  await button("复制链接").click();
  await page.waitForFunction(()=>window.copied);
  assert.equal(await page.evaluate(()=>window.copied),url);
  assert.deepEqual(requests,[["POST","account-A"]]);
  assert.match(await page.locator(".my-video-preview").innerText(),/已复制.*有效/);
  assert.equal(posts.length,0);
});

browserTest("fast download only opens the verified cloud host without a referrer",async t=>{
  let url="https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/example.mp4?X-Tos-Signature=test";
  const {page,button}=await setup(t,{
    tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    link:route=>route.fulfill({json:{source:"provider",expiresAt:Date.now()+600000,url}})
  });
  await page.route("https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/**",route=>route.fulfill({status:200}));
  await page.evaluate(()=>{
    window.opened=[];
    document.addEventListener("click",e=>{
      if (e.target.tagName==="A") {
        e.preventDefault();
        window.opened.push([e.target.href,e.target.referrerPolicy,e.target.rel]);
      }
    });
  });
  await button("高速下载").click();
  await page.waitForFunction(()=>window.opened.length===1);
  assert.deepEqual(await page.evaluate(()=>window.opened[0]),[url,"no-referrer","noopener noreferrer"]);
  url="https://example.invalid/other.mp4";
  await button("高速下载").click();
  await page.getByText(/暂时无法获取链接/).waitFor();
  assert.equal(await page.evaluate(()=>window.opened.length),1);
  assert.equal(await button("备用下载").count(),1);
});

browserTest("slow provider response still saves the video without a popup after user activation expires", async t=>{
  const url="https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/example.mp4?X-Tos-Signature=test";
  const {page,button}=await setup(t,{
    tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    link:async route=>{
      // A real delay matters here. Page evaluations during the wait can renew user activation.
      await new Promise(resolve=>setTimeout(resolve,6100));
      await route.fulfill({json:{source:"provider",expiresAt:Date.now()+600000,url}});
    }
  });
  const transfers=[];
  const handle=async route=>{
    const request=route.request();
    if(request.method()==="HEAD") return route.fulfill({status:403});
    transfers.push([request.url(),request.headers().referer]);
    return route.fulfill({contentType:"video/mp4",body:"original",headers:{"Content-Disposition":"attachment; filename=original.mp4"}});
  };
  await page.route("https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/**",handle);
  await page.context().route("https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/**",handle);
  const waiting=page.waitForEvent("download",{timeout:11000});
  await button("高速下载").click();
  const file=await waiting;
  assert.equal(await readFile(await file.path(),"utf8"),"original");
  assert.deepEqual(transfers,[[url,undefined]]);
  assert.equal(page.url(),"https://volcano.invalid/");
  assert.equal(page.context().pages().length,1);
});

browserTest("cloud DNS failure downloads the owner's archive and never sends a signed URL in the probe",async t=>{
  const url="https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/example.mp4?X-Tos-Signature=test";
  const path="/workbench/volcano-video/tasks/task-1/media?download=1";
  const server=createServer((req,res)=>{
    if(req.url!==path) return res.writeHead(404).end();
    res.writeHead(200,{"Content-Type":"video/mp4","Content-Disposition":"attachment; filename=seedance-task-1.mp4"});
    res.end("archive");
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const {page,button}=await setup(t,{
    origin:"http://127.0.0.1:"+server.address().port,
    tasks:[{...task,status:"done",results:[{url:path.split("?")[0]}]}],
    link:route=>route.fulfill({json:{source:"provider",url,expiresAt:Date.now()+600000}})
  });
  const cloud=[];
  await page.route("https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/**",route=>{
    const req=route.request();
    cloud.push([req.method(),req.url(),req.headers().referer]);
    return route.abort("namenotresolved");
  });
  await page.route("**/media?download=1",route=>route.continue());
  const waiting=page.waitForEvent("download",{timeout:5000});
  await button("高速下载").click();
  const file=await waiting;
  assert.equal(await readFile(await file.path(),"utf8"),"archive");
  assert.deepEqual(cloud,[["HEAD",new URL(url).origin+"/",undefined]]);
  assert.match(await page.locator(".personal-video-downloads small").innerText(),/存档/);
  assert.equal(await button("备用下载").count(),1);
});

browserTest("a stalled cloud probe falls back once and an account change cancels any pending download", async t=>{
  const url="https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/example.mp4?X-Tos-Signature=test";
  const {page,button}=await setup(t,{
    tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    link:route=>route.fulfill({json:{source:"provider",expiresAt:Date.now()+600000,url}})
  });
  await page.evaluate(()=>{
    window.attempts=[];
    document.addEventListener("click",e=>{
      if(e.target.tagName==="A"){e.preventDefault();window.attempts.push(e.target.href)}
    });
  });
  const probes=[];
  await page.route("https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/**",route=>{probes.push(route)});
  await button("高速下载").click();
  await page.waitForFunction(()=>window.attempts.length>0,undefined,{timeout:6000});
  const start=page.waitForRequest(req=>req.method()==="HEAD");
  await button("高速下载").click();
  const inFlight=await start;
  const stopped=page.waitForEvent("requestfailed",req=>req===inFlight);
  await page.evaluate(()=>window.show("account-B"));
  await stopped;
  assert.equal(probes.length,2);
  assert.deepEqual(await page.evaluate(()=>window.attempts),[
    "https://volcano.invalid/workbench/volcano-video/tasks/task-1/media?download=1"
  ]);
});

browserTest("expired cloud links download from the workbench and remain copyable without clipboard access", async t=>{
  // The native download manager can bypass page route interception.
  const url="/workbench/volcano-video/downloads/task-1?ticket=fixture";
  const server=createServer((req,res)=>{
    if (req.url!==url) return res.writeHead(404).end();
    res.writeHead(200,{"Content-Type":"video/mp4","Content-Disposition":"attachment; filename=seedance-task-1.mp4"});
    res.end("valid video");
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const origin="http://127.0.0.1:"+server.address().port;
  const {page,button}=await setup(t,{origin,
    tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    link:route=>route.fulfill({json:{source:"workbench",expiresAt:Date.now()+600000,url}})
  });
  await page.route("**/downloads/**",route=>route.continue());
  const event=page.waitForEvent("download",{timeout:6000});
  await button("高速下载").click();
  const download=await event;
  assert.equal(await readFile(await download.path(),"utf8"),"valid video");
  await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:undefined}));
  await button("复制链接").click();
  assert.equal(await page.getByLabel("临时下载链接").inputValue(),origin+url);
  assert.equal(await button("备用下载").count(),1);
});

browserTest("download progress survives filtering and pause, and is discarded on account switch", async t => {
  const requests=[];
  const {page,button,posts}=await setup(t,{
    tasks:[{...task,status:"done",results:[{url:"/workbench/volcano-video/tasks/task-1/media"}]}],
    result:route=>{
      if (route.request().url().includes("/poster?")) return route.abort();
      requests.push(route.request().headers());
      return route.abort();
    },
  });
  const first=page.waitForRequest(req=>req.url().includes("/media?download"));
  await button("备用下载").click();
  await first;
  const filter=page.getByLabel("筛选任务状态");
  await filter.selectOption("error");
  await filter.selectOption("done");
  await button("暂停下载").click();
  await button("继续下载").waitFor();
  const resumed=page.waitForRequest(req=>req.url().includes("/media?download"));
  await button("继续下载").click();
  await resumed;
  await page.evaluate(()=>window.show("account-B"));
  await button("备用下载").waitFor();
  assert.equal(await page.getByLabel("视频下载进度").count(),0);
  const count=requests.length;
  await page.waitForTimeout(550);
  assert.equal(requests.length,count);
  assert.ok(requests.every(headers=>headers["x-workbench-account"]==="account-A"));
  assert.equal(posts.length,0);
});

browserTest("the separate team gallery labels and filters videos without adding them to personal tasks", async t => {
  const videos=Array.from({length:14},(_,i)=>({id:"team-"+i,username:i%2?"alpha":"beta",createdAt:task.createdAt}));
  const galleryAccounts=[];
  const {page,button}=await setup(t,{capabilities:{teamGallery:true},videos,galleryAccounts,
    tasks:[{...task,status:"done",results:[{url:"/mine.mp4"}]}]});
  await button("查看团队成片").click();
  assert.equal(await page.getByLabel("本次预估费用").count(), 0);
  const gallery=page.getByRole("region",{name:"团队成片"});
  await gallery.locator("figure").first().waitFor();
  assert.equal(await gallery.locator("figure").count(),12);
  assert.equal(await page.locator(".volcano-video-task").count(),1);
  assert.match(await page.locator(".volcano-video-task figcaption").innerText(),/tester/);
  await button("加载更多成片").click();
  assert.equal(await gallery.locator("figure").count(),14);
  await gallery.getByLabel("筛选生成账号").selectOption("alpha");
  const captions=await gallery.locator("figcaption").allTextContents();
  assert.equal(captions.length,7);
  assert.ok(captions.every(text=>text.includes("alpha") && !text.includes("beta")));
  await gallery.locator("figure button").first().click();
  const player=page.getByRole("dialog").locator("video");
  await player.waitFor();
  assert.match(await player.getAttribute("src"),/\/gallery\/team-1\/media$/);
  await page.keyboard.press("Escape");
  await player.waitFor({state:"detached"});
  assert.ok(galleryAccounts.length && galleryAccounts.every(id=>id==="account-A"));
});

browserTest("both history and canvas pin task reads to the displayed account", async t=>{
  const historyAccounts=[];
  const {page,button}=await setup(t,{historyAccounts});
  await page.getByText("还没有官方视频任务").waitFor();
  await page.getByText("tester",{exact:true}).waitFor();
  assert.equal(await button("查看团队成片").count(),0);
  for (const target of [page.getByTitle("刷新任务",{exact:true}),button("视频画布")]) {
    const previous = historyAccounts.length;
    await Promise.all([page.waitForResponse(r=>r.url().endsWith("/tasks")),target.click()]);
    assert.ok(historyAccounts.length>previous);
  }
  assert.ok(historyAccounts.every(id=>id==="account-A"));
});

browserTest("local blobs and editor settings survive reload and stay separate across account and module changes", async t => {
  const { page, prompt, button, upload, expectPrompt } = await setup(t);
  await prompt.fill("批量A");
  await upload({ ...image, buffer: Buffer.concat([image.buffer, Buffer.alloc(6 * 1024 * 1024)]) });
  await button("加入批量任务").click();
  await page.getByLabel("比例").selectOption("16:9");
  await prompt.fill("编辑A");
  await page.evaluate(() => window.show("account-B"));
  await expectPrompt("");
  assert.equal(await page.getByText("批量A").count(), 0);
  await prompt.fill("编辑B");
  await page.evaluate(() => window.show(null));
  await prompt.waitFor({ state: "detached" });
  await page.evaluate(() => window.show("account-B"));
  await expectPrompt("编辑B");
  await page.reload();
  await expectPrompt("编辑A");
  assert.equal(await page.getByLabel("比例").inputValue(), "16:9");
  await prompt.fill("");
  await button("编辑").click();
  await expectPrompt("批量A");
  await page.getByText("6.0 MB").waitFor();
});

browserTest("inserting a reference preserves a new text selection before the next frame", async t => {
  const { page, prompt } = await setup(t);
  await prompt.fill("@");
  const option = page.getByRole("option", {name:/照片/});
  await option.waitFor();
  const selection = await option.evaluate(async button => {
    button.click();
    await Promise.resolve();
    const field = document.querySelector("#volcano-prompt");
    field.select();
    await new Promise(resolve => requestAnimationFrame(resolve));
    return [field.value, field.selectionStart, field.selectionEnd];
  });
  assert.deepEqual(selection, ["@图片1", 0, 4]);
});

browserTest("mixed references stay in their own sections and mentions follow library images when uploads shift", async t => {
  const { page, prompt, upload, button, expectPrompt } = await setup(t);
  await prompt.fill("@");
  await page.getByRole("option", { name: /照片/ }).click();
  assert.equal(await prompt.inputValue(), "@图片1");
  await prompt.fill("@图片1 @");
  await page.getByRole("option", { name: /镜头/ }).click();
  assert.equal(await prompt.inputValue(), "@图片1 @视频1");
  await upload(image);
  assert.equal(await prompt.inputValue(), "@图片2 @视频1");
  const images = page.getByRole("region", { name: "参考图片" });
  await images.getByText(/@图片2.*照片/).waitFor();
  await page.getByRole("region", { name: "参考视频" }).getByText(/@视频1.*镜头/).waitFor();
  await button("移除图片1").click();
  await expectPrompt("@图片1 @视频1");
  await page.reload();
  await images.locator('img[src="/photo"]').waitFor();
  await page.locator('video[src="/clip"]').waitFor();
});

browserTest("a lost POST is checked, never automatically repeated, and can replay the identical staged payload after reload", async t => {
  const { page, prompt, button, upload, posts, lookups, stages, expectPrompt } = await setup(t, { losePost: 1 });
  await prompt.fill("单笔");
  await upload(image);
  await button("开始生成").click();
  await button("按原编号重发").waitFor();
  const original = JSON.parse(posts[0]);
  assert.deepEqual(lookups, [original.idempotencyKey]);
  assert.equal(original.referenceImages[0].stagedUploadId, "upload-1");
  await page.reload();
  await expectPrompt("单笔");
  assert.equal(await prompt.isEditable(), false);
  assert.equal(posts.length, 1);
  await button("按原编号重发").click();
  await expectPrompt("");
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.equal(stages.length, 1);
  await page.reload();
  await expectPrompt("");
});

browserTest("batch keeps only unresolved items, blocks bulk replay, and recovers by lookup alone", async t => {
  const options = { losePost: 1, lookup: "offline" };
  const { page, prompt, button, posts, lookups } = await setup(t, options);
  for (const text of ["待核对", "已收到"]) {
    await prompt.fill(text);
    await button("加入批量任务").click();
  }
  await button("批量提交").click();
  await button("核对提交状态").waitFor();
  await page.locator(".volcano-video-task").waitFor();
  assert.equal(posts.length, 2);
  assert.notEqual(JSON.parse(posts[0]).idempotencyKey, JSON.parse(posts[1]).idempotencyKey);
  assert.equal(await button("批量提交").isDisabled(), true);
  await page.reload();
  await page.getByText("待核对", { exact: true }).waitFor();
  options.lookup = "found";
  await button("核对提交状态").click();
  await button("批量提交").waitFor({ state: "detached" });
  assert.equal(posts.length, 2);
  assert.deepEqual([...new Set(lookups)], [JSON.parse(posts[0]).idempotencyKey]);
});

browserTest("a failed pre-POST write leaves the unsent editor editable with a visible save error", async t => {
  const { page, prompt, button, posts } = await setup(t);
  await prompt.fill("存储已满");
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => { throw new DOMException("Full", "QuotaExceededError"); };
  });
  await button("开始生成").click();
  await page.getByText(/草稿保存失败/).waitFor();
  assert.equal(posts.length, 0);
  assert.equal(await prompt.isEditable(), true);
  assert.equal(await button("核对提交状态").count(), 0);
});

browserTest("a reference video retry checks the offset and reduces the range without submitting a generation", async t => {
  const { page, stages, posts } = await setup(t, {dropPart:2});
  const status = page.waitForResponse(r => r.request().method() === "GET" && r.url().includes("/volcano-video/uploads/"));
  await page.locator('input[accept^="video/mp4"]').setInputFiles({name:"upload.mp4",mimeType:"video/mp4",buffer:Buffer.alloc(800*1024)});
  await page.getByText(/正在续传/).waitFor();
  const receipt = await status;
  assert.equal(new URL(receipt.url()).pathname, stages[1][0]);
  assert.deepEqual(await receipt.json(), { next: 262144 });
  await page.getByText("参考视频（1/3）").waitFor();
  assert.equal(stages[1][0], stages[2][0]);
  assert.equal(stages[2][1], "bytes 262144-524287/819200");
  assert.equal(posts.length,0);
});

browserTest("a partial upload failure keeps already staged media across reload", async t => {
  const { page, prompt, button, posts, upload, expectPrompt } = await setup(t, { failStage: 2 });
  await prompt.fill("两张图片");
  await upload([image, { ...image, name: "second.png" }]);
  await button("开始生成").click();
  await page.getByText(/暂存失败/).waitFor();
  assert.equal(posts.length, 0);
  await page.reload();
  await expectPrompt("两张图片");
  await button("开始生成").click();
  await expectPrompt("");
  assert.deepEqual(JSON.parse(posts[0]).referenceImages.map(item => item.stagedUploadId), ["upload-1", "upload-3"]);
});

browserTest("missing references require new uploads and uncertain tasks have no blind retry", async t => {
  const { page, prompt, button, upload, posts } = await setup(t, { tasks: [
    { ...task, status: "error", missingReferences: true, input: { ...settings, referenceImages: [{ fileName: "expired.png" }] } },
    { ...task, id: "task-2", status: "error", submissionUncertain: true, warning: "上游是否已接单还不确定。" },
  ] });
  await page.locator(".volcano-video-task").first().waitFor();
  assert.equal(await button("重试").count(), 0);
  await page.getByText(/请勿重复提交/).waitFor();
  assert.equal(await page.getByText("待核对", { exact:true }).count(), 1);
  await page.getByLabel("筛选任务状态").selectOption("uncertain");
  assert.equal(await page.locator(".volcano-video-task").count(), 1);
  assert.equal(await page.locator(".volcano-video-task-warning").count(), 1);
  await page.getByLabel("筛选任务状态").selectOption("all");
  await button("复用提示词和参数").click();
  assert.equal(await prompt.inputValue(), "原提示");
  assert.equal(await button("开始生成").isDisabled(), true);
  await upload(image);
  await button("开始生成").click();
  await page.waitForFunction(() => !document.querySelector("textarea").value);
  const { idempotencyKey, referenceImages, references, ...submitted } = JSON.parse(posts[0]);
  assert.deepEqual(submitted, settings);
  assert.equal(referenceImages[0].fileName, "test.png");
});

browserTest("an uncertain row keeps the check action on 409, then shows the returned task and message without retry", async t => {
  const options = { tasks: [{ ...task, status: "error", submissionUncertain: true }], conflict: true };
  const { page, button, posts, actions } = await setup(t, options);
  await button("核对上游状态").click();
  await page.getByText("暂无法确认，请稍后核对").waitFor();
  options.conflict = false;
  await button("核对上游状态").click();
  await page.getByText("已找到上游任务").waitFor();
  await page.getByText("排队中", { exact: true }).waitFor();
  assert.equal(await button("核对上游状态").count(), 0);
  assert.equal(posts.length, 0);
  assert.deepEqual(actions, Array(2).fill(["POST", "/workbench/volcano-video/tasks/task-1/reconcile"]));
});

browserTest("recovering an existing result does not require expired references or an idle queue", async t => {
  const { page, button, posts, actions } = await setup(t, { tasks: [
    { ...task, status: "error", missingReferences: true, retryable: false, resumeAvailable: true },
    { ...task, id: "task-2", status: "running" },
  ] });
  await button("恢复结果").click();
  await page.getByText("排队中", { exact: true }).waitFor();
  assert.equal(posts.length, 0);
  assert.deepEqual(actions, [["POST", "/workbench/volcano-video/tasks/task-1/retry"]]);
});

browserTest("restore failure is visible and the key callback and usage view remain usable", async t => {
  const { page, button } = await setup(t, { noStorage: true, capabilities: { configured: false, configurationMessage: "请绑定测试密钥" } });
  await page.getByText(/草稿恢复失败/).waitFor();
  await page.getByText("请绑定测试密钥").waitFor();
  await button("管理密钥").click();
  assert.equal(await page.title(), "manage");
  await button("账号用量").click();
  await page.getByText("测试用量").waitFor();
  await button("视频画布").click();
  await page.getByText("视频创作画布", { exact: true }).waitFor();
});
