import { createHash, createHmac, randomUUID } from "node:crypto";
import { beijingDay, billingStart, inBillingPeriod, validCostMonth } from "./volcanoCosts.mjs";

export function deductionsConfigured(env = process.env) {
  return Boolean(env.MOMA_OPENAPI_ACCESS_KEY?.trim() && env.MOMA_OPENAPI_SECRET_KEY?.trim());
}

// MoMA OpenAPI v2 signing: only the query parameters are canonicalized.
// https://ecloud.10086.cn/op-help-center/doc/article/24283
function signedUrl(env) {
  const path = "/api/openapi-maas/model/aicc/deduction";
  const params = {
    AccessKey: env.MOMA_OPENAPI_ACCESS_KEY.trim(),
    SignatureMethod:"HmacSHA256",
    SignatureNonce: randomUUID().replaceAll("-",""),
    SignatureVersion:"V2.0",
    Timestamp:new Date().toISOString().slice(0,19)+"Z",
  };
  const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => "%"+c.charCodeAt(0).toString(16).toUpperCase());
  const query = Object.keys(params).sort().map(k=>k+"="+encode(params[k])).join("&");
  const digest = createHash("sha256").update(query).digest("hex");
  const signature = createHmac("sha256","BC_SIGNATURE&"+env.MOMA_OPENAPI_SECRET_KEY.trim())
    .update(["POST",encode(path),digest].join("\n")).digest("hex");
  return "https://ecloud.10086.cn"+path+"?"+query+"&Signature="+signature;
}

export async function readDeductions({env=process.env, month, model="2.0", tasks, request=fetch, now=new Date()}) {
  if (!deductionsConfigured(env)) throw new Error("服务器未配置移动云 OpenAPI 凭据。");
  if (!validCostMonth(month,beijingDay(now.getTime())) || !["2.0","2.5","2.5-Flash"].includes(model)) {
    throw new Error("请选择有效的月份和模型。");
  }
  const [year,number] = month.split("-").map(Number);
  const endTime = new Date(Math.min(Date.UTC(year,number,1), now.getTime()+8*3600_000))
    .toISOString().slice(0,19).replace("T"," ");
  const from = billingStart(env);
  const beginTime = (from && from > month+"-01" ? from : month+"-01")+" 00:00:00";
  if (from && beginTime >= endTime) return {month,model,endTime,unmatched:0,accounts:[]};
  // A provider ID must identify exactly one account. No assignment from current Key bindings.
  const owners = new Map();
  const excluded = new Set();
  for (const task of tasks) {
    const id = task.providerTaskId;
    if (!id || task.input?.provider !== "volcano-official" || task.volcanoCredential?.provider !== "cme") continue;
    if (from && !inBillingPeriod(task.createdAt,from)) excluded.add(id);
    owners.set(id,owners.has(id) ? null : task.accountId);
  }
  const byAccount = new Map();
  let read = 0, unmatched = 0;
  const signal = AbortSignal.timeout(25_000);
  try {
    for (let pageNo=1;pageNo<=200;pageNo++) {
      const response = await request(signedUrl(env),{
        method:"POST", redirect:"error", signal,
        headers:{"Content-Type":"application/json","pool-id":"CIDC-CORE-00"},
        body:JSON.stringify({pageNo,pageSize:100,beginTime,endTime,
          modelName:"AICC-Doubao-Seedance-"+model}),
      });
      if (!response.ok) throw new Error();
      const {state,body} = await response.json();
      const total=Number(body?.total);
      if (state!=="OK" || !Array.isArray(body?.data) || !Number.isSafeInteger(total) || total<0 || body?.total==null) throw new Error();
      for (const row of body.data) {
        if (excluded.has(row.taskId)) continue;
        const id=owners.get(row.taskId);
        if (!id) { unmatched++; continue; }
        const amount=Number(row.costAmount), tokens=Number(row.totalTokens);
        if (row.costAmount==null || row.totalTokens==null || !Number.isFinite(amount) || amount<0 || !Number.isSafeInteger(tokens) || tokens<0) throw new Error();
        const result=byAccount.get(id) || {accountId:id,count:0,points:0,tokens:0};
        result.count++;
        result.points=Number((result.points+amount).toFixed(6));
        result.tokens+=tokens;
        byAccount.set(id,result);
      }
      read+=body.data.length;
      if (read===total) return {month,model,endTime,unmatched,accounts:[...byAccount.values()]};
      if (!body.data.length || read>total) throw new Error();
    }
  } catch {
    // Provider errors may contain a signed URL. Never forward them to clients or logs.
    throw new Error("移动云扣减明细查询未完成，请检查 OpenAPI 权限和该模型的支持情况。");
  }
  throw new Error("该月扣减记录过多，本次未返回部分数据。");
}
