import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function failure(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

export function cleanVolcanoAccountKey(value) {
  const key = typeof value === "string" ? value.trim() : "";
  if (!/^[!-~]{16,512}$/.test(key)) throw failure(400, "请输入有效的视频 API Key。");
  return key;
}

export function createVolcanoAccountKeyStore(masterPath) {
  function master(create) {
    try {
      return readFileSync(masterPath);
    } catch (error) {
      if (!create || error.code !== "ENOENT") throw error;
    }
    mkdirSync(dirname(masterPath), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(masterPath, randomBytes(32), { mode: 0o600, flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    return readFileSync(masterPath);
  }

  function aad(accountId, version) {
    return Buffer.from(JSON.stringify([accountId, version]));
  }

  return {
    seal(accountId, key) {
      const version = randomUUID();
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", master(true), iv);
      cipher.setAAD(aad(accountId, version));
      const ciphertext = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
      return {
        version,
        iv: iv.toString("base64url"),
        ciphertext: ciphertext.toString("base64url"),
        tag: cipher.getAuthTag().toString("base64url"),
      };
    },
    open(accountId, record, version = record?.version) {
      if (!record || version !== record.version) throw failure(503, "任务使用的视频 API Key 已更换，请联系管理员。");
      try {
        const decipher = createDecipheriv("aes-256-gcm", master(false), Buffer.from(record.iv, "base64url"));
        decipher.setAAD(aad(accountId, version));
        decipher.setAuthTag(Buffer.from(record.tag, "base64url"));
        return Buffer.concat([decipher.update(Buffer.from(record.ciphertext, "base64url")), decipher.final()]).toString("utf8");
      } catch {
        throw failure(503, "服务器暂时无法读取该账号的视频 API Key，请联系管理员。");
      }
    },
  };
}
