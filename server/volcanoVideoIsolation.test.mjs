import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import ffmpeg from "ffmpeg-static";
import { randomUUID, scryptSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("Seedance gallery shares finished videos separately and keeps original tasks and media routes private", {timeout:30000}, async t=>{
  const root=mkdtempSync(join(tmpdir(),"video-accounts-"));
  const endpoint="/workbench/volcano-video/tasks";
  const gallery="/workbench/volcano-video/gallery";
  const password=randomUUID(), salt=randomUUID();
  const passwordHash=salt+":"+scryptSync(password,salt,64).toString("hex");
  const users=["admin","team","member"].map(username=>({
    accountId:randomUUID().replaceAll("-",""), username,passwordHash,modules:["official-video"],
    role:username==="admin"?"admin":"user", volcanoCostAccess:username==="member"?"self":"team",
  }));
  mkdirSync(join(root,"dist"));
  writeFileSync(join(root,"dist/index.html"),"<html></html>");
  const data=join(root,"data");
  mkdirSync(join(data,"volcano-video-results"),{recursive:true});
  const tasks=users.map(({accountId,username},index)=>{
    const id="movie-"+index;
    writeFileSync(join(data,"volcano-video-results",id+".mp4"),"test-"+index);
    return {id,accountId,owner:username,kind:"video",status:"done",createdAt:new Date().toISOString(),
      input:{kind:"video",provider:"volcano-official",prompt:"private-"+index,modelId:"doubao-seedance-2.5",resolution:"1080p"},
      results:[{url:endpoint+"/"+id+"/media"}]};
  });
  writeFileSync(join(data,"tasks.json"),JSON.stringify({tasks}));
  writeFileSync(join(data,"users.json"),JSON.stringify({users}));
  const canvasId="a".repeat(32), exportId="b".repeat(32), assetId="c".repeat(32);
  const accountId=users[2].accountId;
  writeFileSync(join(data,"video-canvases.json"),JSON.stringify({canvases:[{id:canvasId,accountId}]}));
  mkdirSync(join(data,"video-canvas-exports"));
  writeFileSync(join(data,"video-canvas-exports",canvasId+"-"+exportId+".mp4"),"export");
  writeFileSync(join(data,"assets.json"),JSON.stringify({assets:[
    {id:assetId,accountId,videoReference:true,kind:"video",mimeType:"video/mp4"},
  ]}));
  mkdirSync(join(data,"assets"));
  writeFileSync(join(data,"assets",assetId),"sample");
  const canvasMedia="/workbench/volcano-video/canvases/"+canvasId+"/exports/"+exportId+"/media?download=1";
  const reference="/workbench/volcano-video/references/"+assetId+"/media";
  const socket=createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const server=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    cwd:root,windowsHide:true,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:tmpdir(),
      HOST:"127.0.0.1",PORT:String(port),WORKBENCH_STORAGE:"sqlite",WORKBENCH_SESSION_SECRET:randomUUID()},
  });
  t.after(async()=>{
    if (server.exitCode===null) { server.kill(); await once(server,"exit"); }
    rmSync(root,{recursive:true,force:true});
  });
  await Promise.race([once(server.stdout,"data"),once(server,"exit").then(()=>assert.fail("server failed to start"))]);
  const base="http://127.0.0.1:"+port;
  assert.equal((await fetch(base+gallery)).status,401);
  assert.equal((await fetch(base+endpoint+"/movie-0/poster")).status,401);
  let adminCookie;
  for (const [i,user] of users.entries()) {
    const login=await fetch(base+"/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({username:user.username,password})});
    assert.equal(login.status,200);
    const cookie=login.headers.get("set-cookie").split(";")[0];
    const read=(path,headers={})=>fetch(base+path,{headers:{cookie,...headers}});
    if (user.username==="team") {
      for (const url of [canvasMedia,reference]) assert.equal((await read(url,{Range:"bytes=-3"})).status,404);
    }
    if (user.username==="member") {
      for (const [url,body] of [[canvasMedia,"export"],[reference,"sample"],[tasks[i].results[0].url,"test-2"]]) {
        const head=await fetch(base+url,{method:"HEAD",headers:{cookie}});
        assert.equal(head.status,200);
        assert.equal(head.headers.get("accept-ranges"),"bytes");
        const tag=head.headers.get("etag");
        assert.match(tag,/^"[^"]+"$/);
        const last=await read(url,{Range:"bytes=-3","If-Range":tag});
        assert.equal(last.status,206);
        assert.equal(last.headers.get("content-range"),"bytes 3-5/6");
        assert.equal(await last.text(),body.slice(-3));
        if(url===canvasMedia) assert.equal(last.headers.get("content-disposition"),'attachment; filename="video-canvas-'+exportId+'.mp4"');
        const changed=await read(url,{Range:"bytes=3-","If-Range":'"stale"'});
        assert.equal(changed.status,200);
        assert.equal(await changed.text(),body);
        assert.equal((await read(url,{Range:"bytes=7-"})).status,416);
      }
    }
    const response=await read(endpoint,{"X-Workbench-Account":user.accountId});
    assert.match(response.headers.get("cache-control")||"",/private, no-store/);
    assert.match((await read("/auth/me")).headers.get("cache-control")||"",/no-store/);
    const list=await response.json();
    if (user.role==="admin") adminCookie=cookie;
    const {capabilities}=await (await read("/workbench/volcano-video/capabilities")).json();
    assert.equal(capabilities.teamGallery,true);
    const teamResponse=await read(gallery,{"X-Workbench-Account":user.accountId});
    assert.equal(teamResponse.status,200);
    assert.match(teamResponse.headers.get("cache-control"),/private, no-store/);
    assert.equal((await read(gallery,{"X-Workbench-Account":users[(i+1)%users.length].accountId})).status,412);
    const {videos}=await teamResponse.json();
    assert.deepEqual(videos.sort((a,b)=>a.id.localeCompare(b.id)),
      tasks.filter(task=>task.accountId!==user.accountId).map(({id,owner,createdAt})=>({id,username:owner,createdAt})));
    assert.deepEqual(list.tasks.map(t=>t.id),[tasks[i].id]);
    for (const [j,task] of tasks.entries()) {
      const detail=await read(endpoint+"/"+task.id);
      const media=await read(task.results[0].url,{Range:"bytes=0-5"});
      assert.equal(detail.status,i===j?200:404);
      assert.equal(media.status,i===j?206:404);
      if(i===j) {
        assert.equal(await media.text(),"test-"+i);
        const etag=media.headers.get("etag");
        assert.match(etag,/^"[^"]+"$/);
        assert.equal(media.headers.get("content-disposition"),null);
        const url=task.results[0].url+"?download=1";
        const part=await read(url,{Range:"bytes=2-4","If-Range":etag});
        assert.equal(part.status,206);
        assert.equal(part.headers.get("content-range"),"bytes 2-4/6");
        assert.equal(part.headers.get("etag"),etag);
        assert.equal(part.headers.get("content-disposition"),'attachment; filename="seedance-'+task.id+'.mp4"');
        assert.equal(await part.text(),"st-");
        const changed=await read(url,{Range:"bytes=2-4","If-Range":'"old"'});
        assert.equal(changed.status,200);
        assert.equal(await changed.text(),"test-"+i);
        assert.equal((await read(url,{Range:"bytes=6-"})).status,416);
        assert.equal((await read(url,{"X-Workbench-Account":users[(i+1)%users.length].accountId})).status,412);
      } else {
        assert.equal((await read(endpoint+"/"+task.id+"/poster")).status,404);
      }
      const shared=await read(gallery+"/"+task.id+"/media",{Range:"bytes=0-5"});
      assert.equal(shared.status,i===j?404:206);
      if(shared.status===206) assert.equal(await shared.text(),"test-"+j);
      if(i===j) assert.equal((await read(gallery+"/"+task.id+"/poster")).status,404);
    }
    assert.equal((await read(endpoint,{"X-Workbench-Account":users[(i+1)%users.length].accountId})).status,412);
    if(user.username==="member") {
      const file=join(data,"volcano-video-results",tasks[i].id+".mp4");
      execFileSync(ffmpeg,["-v","error","-y","-f","lavfi","-i","color=c=blue:s=96x96:r=12","-t","1","-an","-c:v","libx264",file],{windowsHide:true});
      const poster=await read(endpoint+"/"+tasks[i].id+"/poster?v=1");
      assert.equal(poster.status,200);
      assert.equal(poster.headers.get("content-type"),"image/jpeg");
      assert.match(poster.headers.get("cache-control"),/private, no-store/);
      assert.ok((await poster.arrayBuffer()).byteLength>0);
      const update=modules=>fetch(base+"/admin/users/member/modules",{method:"PATCH",
        headers:{cookie:adminCookie,"Content-Type":"application/json"},body:JSON.stringify({modules})});
      assert.equal((await update(["image"])).status,200);
      for(const path of [gallery, gallery+"/movie-0/media", gallery+"/movie-0/poster",canvasMedia,reference,
        endpoint+"/"+tasks[i].id+"/poster", tasks[i].results[0].url+"?download=1"]) {
        assert.equal((await read(path)).status,403);
      }
      assert.equal((await update(["official-video"])).status,200);
      assert.equal((await read(gallery)).status,200);
    }
  }
});
