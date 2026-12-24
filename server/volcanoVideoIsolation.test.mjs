import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID, scryptSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("team cost access and administrator role do not share Seedance task lists, details or media", {timeout:20000}, async t=>{
  const root=mkdtempSync(join(tmpdir(),"video-accounts-"));
  const endpoint="/workbench/volcano-video/tasks";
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
  for (const [i,user] of users.entries()) {
    const login=await fetch(base+"/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({username:user.username,password})});
    assert.equal(login.status,200);
    const cookie=login.headers.get("set-cookie").split(";")[0];
    const read=(path,headers={})=>fetch(base+path,{headers:{cookie,...headers}});
    const response=await read(endpoint,{"X-Workbench-Account":user.accountId});
    assert.match(response.headers.get("cache-control")||"",/private, no-store/);
    assert.match((await read("/auth/me")).headers.get("cache-control")||"",/no-store/);
    const list=await response.json();
    assert.deepEqual(list.tasks.map(t=>t.id),[tasks[i].id]);
    for (const [j,task] of tasks.entries()) {
      const detail=await read(endpoint+"/"+task.id);
      const media=await read(task.results[0].url,{Range:"bytes=0-5"});
      assert.equal(detail.status,i===j?200:404);
      assert.equal(media.status,i===j?206:404);
      if(i===j)assert.equal(await media.text(),"test-"+i);
    }
    assert.equal((await read(endpoint,{"X-Workbench-Account":users[(i+1)%users.length].accountId})).status,412);
  }
});
