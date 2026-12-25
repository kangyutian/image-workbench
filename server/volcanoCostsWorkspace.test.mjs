import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { buildSync } from "esbuild";

// A separate headless instance. No requests leave the test fixture.
const executablePath = process.env.VOLCANO_TEST_BROWSER;
test("team cost remarks and navigation work independently on long pages", { skip: !executablePath, timeout: 30000 }, async t => {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch({ executablePath, args:["--host-resolver-rules=MAP * ~NOTFOUND"] });
  t.after(() => browser.close());
  const files = buildSync({ entryPoints:["src/main.tsx"], outdir:"dist", bundle:true, write:false, jsx:"automatic",
    resolveExtensions:[".tsx",".ts",".jsx",".js",".mjs",".json"] }).outputFiles;
  const page = await browser.newPage({ viewport:{width:1360,height:720}, serviceWorkers:"block" });
  page.setDefaultTimeout(3500);
  const viewer = { role:"user", username:"manager", accountId:"viewer", modules:["official-video"], volcanoCostAccess:"team" };
  const metric = {tokens:1250, rawMicroCny:140000, microCny:51100, success:1, unknown:0, review:0, legacy:0, unpriced:0};
  const totals = {today:metric, yesterday:metric, month:metric, selected:metric};
  const accounts = Array.from({length:24}, (_,i) => ({
    accountId:"id-"+i, username:i===0?"chenlin":"staff"+i, ...totals, days:[{date:"2026-12-25",...metric}], models:[],
  }));
  const writes = [], errors = [];
  page.on("pageerror", err => errors.push(err.message));
  await page.route("**/*", async route => {
    const req=route.request(), url=new URL(req.url()), path=url.pathname;
    if (path==="/") return route.fulfill({contentType:"text/html",body:'<meta charset="utf-8"><link rel="stylesheet" href="/main.css"><div id="root"></div><script src="/main.js"></script>'});
    if (path==="/main.js" || path==="/main.css") return route.fulfill({
      contentType:path.endsWith("js")?"application/javascript":"text/css",
      body:files.find(f=>f.path.replaceAll("\\","/").endsWith(path)).text,
    });
    if (path==="/auth/me") return route.fulfill({json:{user:viewer}});
    if (path==="/workbench/volcano-video/costs/remarks") {
      const body=req.postDataJSON();
      writes.push([req.method(),req.headers()["x-workbench-account"],body.accountId,body.remark]);
      if (body.remark==="失败用例") return route.fulfill({status:400,json:{message:"备注未保存"}});
      const row=accounts.find(a=>a.accountId===body.accountId);
      row.remark=body.remark;
      return route.fulfill({json:{accountId:row.accountId,remark:row.remark}});
    }
    if (path==="/workbench/volcano-video/costs") return route.fulfill({json:{report:{
      scope:url.searchParams.get("scope"), selectedMonth:"2026-12", date:"2026-12-25", generatedAt:"2026-12-25T09:00:00Z",payBps:3650,totals,accounts,
    }}});
    return route.fulfill({json:{tasks:[],templates:[],videos:[],assets:[],capabilities:{configured:false,models:[]}}});
  });
  const openCosts = () => page.getByRole("button",{name:"火山费用",exact:true}).click();
  const button = name => page.getByRole("button",{name,exact:true});
  const row = page.locator(".cost-row").first();
  await page.goto("https://fixture.test/");
  await openCosts();
  await row.waitFor();
  const checkScroll = async (width,height) => {
    await page.setViewportSize({width,height});
    await page.evaluate(() => window.scrollTo(0,document.body.scrollHeight));
    await page.waitForFunction(() => window.scrollY > 200);
    const side = await page.locator(".app-sidebar").boundingBox();
    assert.ok(Math.abs(side.y)<1, "sidebar stays at the top within a CSS pixel");
    assert.ok(side.height<=height);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.evaluate(() => window.scrollTo(0,0));
  };
  await checkScroll(1360,720);
  await checkScroll(1024,360);
  await checkScroll(390,760);
  await page.setViewportSize({width:1360,height:720});
  await button("给 chenlin 添加备注").click();
  const input = page.getByRole("textbox",{name:"账号备注"});
  await input.fill("失败用例");
  await button("保存").click();
  await page.getByText("备注未保存").waitFor();
  assert.equal(await input.inputValue(),"失败用例");
  await input.fill("  陈琳  ");
  await input.press("Enter");
  await row.getByText("陈琳",{exact:true}).waitFor();
  assert.equal(await row.locator(".cost-detail:visible").count(),0);
  assert.deepEqual(writes.at(-1),["PATCH","viewer","id-0","陈琳"]);
  await page.reload();
  await openCosts();
  const search=page.getByRole("searchbox");
  await search.fill("陈琳");
  await row.getByText("chenlin",{exact:true}).click();
  assert.equal(await page.locator(".cost-row").count(),1);
  await row.locator(".cost-detail").waitFor();
  await button("编辑 chenlin 的备注").click();
  await input.fill("不保存");
  await input.press("Escape");
  await row.getByText("陈琳",{exact:true}).waitFor();
  assert.equal(await row.locator(".cost-detail:visible").count(),1);
  await search.fill("CHENLIN");
  await button("编辑 chenlin 的备注").click();
  await input.fill("");
  await button("保存").click();
  await button("给 chenlin 添加备注").waitFor();
  assert.equal(writes.length,3);
  assert.deepEqual(errors,[]);
});
