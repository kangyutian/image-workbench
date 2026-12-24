import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "ffmpeg-static";
import { createVideoGallery, galleryPoster } from "./volcanoVideoGallery.mjs";

test("gallery requires a current owner, a completed official video and an unexpired local result", async t => {
  const root = mkdtempSync(join(tmpdir(), "team-video-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const viewer = {username:"watcher", accountId:"a", modules:["official-video"], volcanoCostAccess:"none"};
  const author = {username:"creator", accountId:"b", modules:["official-video"]};
  const make = (id, patch = {}) => ({
    id, kind:"video", accountId:"b", owner:"creator", status:"done", createdAt:new Date().toISOString(),
    input:{provider:"volcano-official", prompt:"private"}, results:[{url:"/workbench/volcano-video/tasks/"+id+"/media"}],
    ...patch,
  });
  const tasks = [
    make("missing"), make("empty"), make("expired"), make("failed",{status:"error"}),
    make("remote",{results:[{url:"https://example.invalid/video.mp4"}]}),
    make("other",{input:{provider:"other"}}), make("draft",{results:[]}),
    make("unknown",{accountId:"gone"}), make("mismatch",{owner:"different"}),
    make("own",{accountId:"a",owner:"watcher"}), make("finished"),
  ];
  for (const {id} of tasks) if (id!=="missing") writeFileSync(join(root,id+".mp4"),id==="empty"?"":"test");
  utimesSync(join(root,"expired.mp4"),1,1);
  const users = [viewer,author];
  const gallery = createVideoGallery({root,getUsers:()=>users,taskStore:{
    list:()=>tasks, get:id=>tasks.find(task=>task.id===id),
  }});
  assert.deepEqual(gallery.list(viewer),[{id:"finished",username:"creator",createdAt:tasks.at(-1).createdAt}]);
  for (const {id} of tasks.slice(0,-1)) assert.equal(gallery.get(viewer,id),null);
  const file = join(root,"finished.mp4");
  execFileSync(ffmpeg,["-y","-v","error","-f","lavfi","-i","color=c=blue:s=96x96:r=12","-t","1","-an","-c:v","libx264",file]);
  const entry = gallery.get(viewer,"finished");
  const [a,b] = await Promise.all([galleryPoster(entry),galleryPoster(entry)]);
  assert.equal(a,b);
  assert.equal(a.readUInt16BE(),0xffd8);
  assert.equal(gallery.get({...viewer,modules:[]},"finished"),null);
  users.pop();
  assert.equal(gallery.get(viewer,"finished"),null);
  users.push(author);
  rmSync(file);
  assert.equal(gallery.get(viewer,"finished"),null);
});
