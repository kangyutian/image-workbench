import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";

// Each tab imports a fresh copy of the real clients, sharing only the fake HTTP
// endpoint. Within a tab the modules must all use the same account binding.
const [bundle] = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from "./src/lib/accountFetch";
    export * from "./src/lib/imageApi";
    export * from "./src/lib/videoApi";
    export * from "./src/lib/cutoutApi";
    export * from "./src/lib/productSuiteApi";
    export * from "./src/lib/videoRemixApi";
    export * from "./src/lib/assetApi";
    export * from "./src/lib/videoCanvasApi";
    export * from "./src/authApi";
  ` },
  resolveExtensions: [".ts", ".mjs", ".js"], bundle: true, write: false, format: "esm",
}).outputFiles;
let tabId = 0;
const openTab = () => import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64") + "#" + ++tabId);

function sessionEvents(t, api) {
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; });
  const invalid = [];
  window.addEventListener(api.sessionInvalidEvent, event => invalid.push(event.detail));
  return invalid;
}

test("switching the shared cookie in another tab cannot submit the old tab's draft as the new user", async t => {
  const oldTab = await openTab(), newTab = await openTab();
  const invalid = sessionEvents(t, oldTab);
  const accepted = [];
  let cookie = "A";
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/workbench/tasks");
    const actor = new Headers(init.headers).get("X-Workbench-Account");
    // requireUser accepts an absent header for legacy clients.
    if (actor && actor !== cookie) return Response.json({ message: "wrong account" }, { status: 412 });
    accepted.push([cookie, JSON.parse(init.body).prompt]);
    return Response.json({ task: { id: "task" } });
  });
  oldTab.bindAccount("A");
  cookie = "B";
  newTab.bindAccount("B");
  await assert.rejects(oldTab.createVideoTask({ prompt: "old draft" }));
  await newTab.createVideoTask({ prompt: "new draft" });
  assert.deepEqual(accepted, [["B", "new draft"]]);
  assert.deepEqual(invalid, ["A"]);
});

test("image import, print staging, creation and polling all identify the displayed account", async t => {
  const api = await openTab();
  api.bindAccount("A");
  const paths = [];
  t.mock.method(globalThis, "fetch", async (path, init = {}) => {
    paths.push(path);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Workbench-Account"), "A", path);
    assert.equal(init.cache, "no-store");
    if (init.method === "POST") assert.equal(headers.get("Content-Type"), "application/json");
    if (path === "/wavespeed/import-image") return Response.json({ image: { dataUrl: "data:image/png;base64,YQ==" } });
    if (path === "/workbench/stage-image") {
      assert.equal(JSON.parse(init.body).module, "print");
      return Response.json({ media: { stagedUploadId: "upload" } });
    }
    if (path === "/workbench/tasks") return Response.json({ task: { id: "i", kind: "image", status: "queued", results: [] } });
    return Response.json({ task: { id: "i", kind: "image", status: "done", results: [{ url: "/image" }] } });
  });
  const image = await api.importImageFromUrl("https://fixture.invalid/image");
  await api.generateImage({ preset: "print-extraction", count: 1, images: [image] });
  assert.deepEqual(paths, ["/wavespeed/import-image", "/workbench/stage-image", "/workbench/tasks", "/workbench/tasks/i"]);
});

for (const [name, calls] of [
  ["video", api => [api.loadVideoTasks(), api.uploadVideoMedia({}, "video", "model"), api.retryVideoTask("v"), api.cancelVideoTask("v")]],
  ["cutout", api => [api.loadCutoutTasks(), api.createCutoutTask({ mode: "product-cutout" }, {})]],
  ["suite", api => [api.loadProductSuites(), api.createProductSuite({}), api.retryProductSuiteItem("s", "model-front"),
    api.updateProductSuitePromptSet("p", {}), api.deleteProductSuitePromptSet("p")]],
  ["remix", api => [api.loadVideoRemixes(), api.createVideoRemix({}), api.retryVideoRemixVideo("r", "shot"), api.deleteVideoRemix("r")]],
  ["admin", api => [api.listUsers(), api.setUserModules("other", ["image"]), api.setCostAccess("other", "self", "A"),
    api.getUsageSummary(), api.syncUsage()]],
]) {
  test(name + " reads and writes use the displayed actor and bypass caches", async t => {
    const api = await openTab();
    api.bindAccount("A");
    t.mock.method(globalThis, "fetch", async (path, init = {}) => {
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-Workbench-Account"), "A", path);
      assert.equal(init.cache, "no-store");
      if (init.body) assert.equal(headers.get("Content-Type"), "application/json");
      return Response.json({});
    });
    await Promise.all(calls(api));
  });
}

test("remix uploads keep the raw video bytes, MIME type and encoded name", async t => {
  const api = await openTab();
  api.bindAccount("A");
  const file = new File(["video"], "源.mp4", { type: "video/mp4" });
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Workbench-Account"), "A");
    assert.equal(init.body, file);
    assert.equal(headers.get("Content-Type"), "video/mp4");
    assert.equal(headers.get("X-File-Name"), encodeURIComponent(file.name));
    return Response.json({ project: { id: "r" } });
  });
  await api.uploadVideoRemixSource("r", file);
});

test("FormData gets a browser-generated multipart boundary even with a default JSON header", async t => {
  const api = await openTab();
  api.bindAccount("A");
  const form = new FormData();
  form.append("source", new File(["video"], "clip.mp4", { type: "video/mp4" }));
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Workbench-Account"), "A");
    assert.equal(init.body, form);
    assert.equal(headers.get("Content-Type"), null);
    assert.equal(headers.get("X-Extra"), "kept");
    const request = new Request("https://fixture.invalid/upload", init);
    assert.match(request.headers.get("Content-Type"), /^multipart\/form-data; boundary=/);
    assert.equal(await (await request.formData()).get("source").text(), "video");
    return Response.json({});
  });
  await api.accountFetch("/upload", { method: "POST", body: form, headers: new Headers({
    "Content-Type": "application/json", "X-Extra": "kept",
  }) });
});

test("session discovery and login are unbound, signed-in checks reject a changed cookie", async t => {
  const api = await openTab();
  const invalid = sessionEvents(t, api);
  const seen = [];
  t.mock.method(globalThis, "fetch", async (path, init = {}) => {
    const actor = new Headers(init.headers).get("X-Workbench-Account");
    seen.push([path, actor]);
    if (path === "/auth/login") return Response.json({ user: { accountId: "A" } });
    return Response.json({}, { status: actor ? 412 : 401 });
  });
  assert.equal(await api.getCurrentUser(), null);
  const user = await api.signIn("fixture", "fixture");
  api.bindAccount(user.accountId);
  assert.equal(await api.getCurrentUser(), null);
  assert.deepEqual(seen, [["/auth/me", null], ["/auth/login", null], ["/auth/me", "A"]]);
  assert.deepEqual(invalid, ["A"]);
});

test("a delayed logout cannot clear a newer login, while current logout still succeeds", async t => {
  const api = await openTab();
  const seen = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/auth/logout");
    seen.push(new Headers(init.headers).get("X-Workbench-Account"));
    if (seen.length === 1) api.bindAccount("B");
    return Response.json({ ok: true });
  });
  api.bindAccount("A");
  assert.equal(await api.signOut(), false);
  assert.equal(await api.signOut(), true);
  assert.deepEqual(seen, ["A", "B"]);
});

test("raw response streams stop on account replacement and still respect caller cancellation", async t => {
  const api = await openTab();
  const signals = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    signals.push(init.signal);
    return new Response("media");
  });
  api.bindAccount("A");
  const caller = new AbortController();
  await api.accountFetch("/media", { signal: caller.signal });
  caller.abort();
  assert.equal(signals[0].aborted, true);
  const next = new AbortController();
  await api.accountFetch("/media", { signal: next.signal });
  assert.equal(signals[1].aborted, false);
  api.bindAccount("B");
  assert.equal(signals[1].aborted, true);
  assert.equal(next.signal.aborted, false);
});

test("canvas requests declare JSON only on JSON writes", async t => {
  const api = await openTab();
  api.bindAccount("A");
  t.mock.method(globalThis, "fetch", async (path, init) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Workbench-Account"), "A");
    assert.equal(headers.get("Content-Type"), init.method === "POST" ? "application/json" : null);
    return Response.json({ canvases: [], canvas: { id: "c" } });
  });
  await api.loadCanvases();
  await api.createCanvas("example");
});

test("a released binding or an explicitly stale actor cannot issue a request", async t => {
  const api = await openTab();
  const transport = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const unbind = api.bindAccount("A");
  unbind();
  await assert.rejects(api.createVideoTask({}));
  api.bindAccount("B");
  await assert.rejects(api.setCostAccess("target", "team", "A"));
  assert.equal(transport.mock.callCount(), 0);
});

test("an active 401 stops pending and queued work before the login screen renders", async t => {
  const api = await openTab();
  api.bindAccount("A");
  const invalid = sessionEvents(t, api);
  let finish;
  const transport = t.mock.method(globalThis, "fetch", async path => {
    if (path === "/workbench/assets") return new Promise(resolve => { finish = resolve; });
    return Response.json({}, { status: 401 });
  });
  const pending = api.listAssets();
  await assert.rejects(api.loadVideoTasks());
  assert.deepEqual(invalid, ["A"]);
  finish(Response.json({ assets: [{ id: "old" }] }));
  await assert.rejects(pending);
  await assert.rejects(api.createVideoTask({}));
  assert.equal(transport.mock.callCount(), 2);
});

test("late success and auth failures cannot return data or invalidate a replacement login, even for the same ID", async t => {
  const api = await openTab();
  const invalid = sessionEvents(t, api);
  let finish;
  t.mock.method(globalThis, "fetch", () => new Promise(resolve => { finish = resolve; }));
  for (const status of [200, 401, 412]) {
    const release = api.bindAccount("A");
    const old = api.accountFetch("/workbench/assets");
    api.bindAccount(status === 200 ? "B" : "A");
    release();
    finish(Response.json({ assets: [{ id: "old" }] }, { status }));
    await assert.rejects(old);
    assert.deepEqual(invalid, []);
  }
});

test("a switch while preparing a remix product image stops the upload before dispatch", async t => {
  const api = await openTab();
  api.bindAccount("A");
  let finish;
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = "data:image/png;base64,YQ==";
      finish = () => this.onload();
    }
  };
  t.after(() => { delete globalThis.FileReader; });
  const transport = t.mock.method(globalThis, "fetch", async () => Response.json({ project: { id: "r", productImages: [] } }));
  const pending = api.uploadVideoRemixProductImage("r", new File(["a"], "a.png", { type: "image/png" }));
  api.bindAccount("B");
  finish();
  await assert.rejects(pending);
  assert.equal(transport.mock.callCount(), 0);
});

test("a switch while reading a staged image receipt prevents submission under the replacement account", async t => {
  const api = await openTab();
  api.bindAccount("A");
  const paths = [];
  let reading;
  const started = new Promise(resolve => { reading = resolve; });
  let finish;
  t.mock.method(globalThis, "fetch", async path => {
    paths.push(path);
    if (path !== "/workbench/stage-image") return Response.json({ task: { id: "i", status: "done", results: [{ url: "/image" }] } });
    const response = Response.json({ media: { stagedUploadId: "old" } });
    const read = response.json.bind(response);
    response.json = () => new Promise(resolve => { finish = () => resolve(read()); reading(); });
    return response;
  });
  const pending = api.generateImage({ count: 1, images: [{}] });
  await started;
  api.bindAccount("B");
  finish();
  await assert.rejects(pending);
  assert.deepEqual(paths, ["/workbench/stage-image"]);
});

test("an account switch during response decoding also drops existing asset and canvas results", async t => {
  const api = await openTab();
  t.mock.method(globalThis, "fetch", async () => {
    const response = Response.json({ assets: [{ id: "a" }], canvases: [{ id: "c" }] });
    const read = response.json.bind(response);
    response.json = async () => {
      api.bindAccount("B");
      return read();
    };
    return response;
  });
  for (const load of [api.listAssets, api.loadCanvases]) {
    api.bindAccount("A");
    await assert.rejects(load());
  }
});
