import { createHash, createHmac, randomBytes, createDecipheriv } from "node:crypto";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { phoneHttp } from "../phoneHttp";
import { localPhone } from "../localPhone";
import { pair, publish, revoke } from "../../shared/phonePublisher";
const realFetch = globalThis.fetch;
const rand = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("keeps the schedule and recovery key out of the API, separates readers and rejects writes from a phone", async () => {
  const master = rand(), writer = master + "." + rand();
  const [,reader,key] = (await pair(writer)).split(".");
  const other = (await pair(master + "." + rand())).split(".")[1];
  expect(other).not.toEqual(reader);
  const token = createHmac("sha256",master).update("phone-v1/write").digest("base64url");
  vi.stubEnv("PHONE_WRITER_SHA256",hash(token)); vi.stubEnv("TIMETABLE_DATABASE_URL","mock");
  let stored: string | null = null;
  const row = {version: 12, saved_at: new Date()};
  const db = {
    get: vi.fn(async (id: string) => id === hash(reader) && stored ? {...row,box:stored} : undefined),
    put: vi.fn(async (id:string, target:string, box:string | null) => {
      expect(id).toBe(hash(token)); expect(target).toBe(hash(reader)); stored=box; return row;
    }),
  };
  const server = createServer((req,res)=>void phoneHttp(req,res,()=>db));
  await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const url = "http://127.0.0.1:" + address.port;
    const data = JSON.stringify({format:"timetable-app/v1",meta:{title:"非公開"},base:[],ops:[]});
    vi.stubGlobal("fetch", (_:string, init:RequestInit) => {
      const raw = String(init.body);
      for(const secret of [reader,key,master,"非公開","updatedAt","semester"]) expect(raw).not.toContain(secret);
      return realFetch(url,init);
    });
    await publish(data,writer);
    const headers = {Authorization:"Bearer "+reader};
    expect((await realFetch(url)).status).toBe(401);
    expect((await realFetch(url,{headers:{Authorization:"Bearer "+other}})).status).toBe(401);
    expect((await realFetch(url,{headers,method:"DELETE"})).status).toBe(401);
    expect((await realFetch(url,{headers,method:"PUT"})).status).toBe(401);
    expect((await realFetch(url,{headers:{...headers,Origin:"https://untrusted.example"}})).status).toBe(403);
    const res = await realFetch(url,{headers});
    expect(res.headers.get("cache-control")).toContain("no-store");
    const bytes = Buffer.from((await res.json()).box,"base64url");
    const dec = createDecipheriv("aes-256-gcm",Buffer.from(key,"base64url"),bytes.subarray(0,12));
    dec.setAuthTag(bytes.subarray(-16));
    const clear = Buffer.concat([dec.update(bytes.subarray(12,-16)),dec.final()]).toString();
    expect(JSON.parse(clear).days).toHaveLength(71);
    expect(clear).not.toContain("非公開");
    expect((await realFetch(url,{headers:{...headers,"If-None-Match":'"12"'}})).status).toBe(304);
    await revoke(writer);
    expect((await realFetch(url,{headers})).status).toBe(401);
    expect(db.put).toHaveBeenCalledTimes(2);
  } finally {server.closeAllConnections();server.close();}
});

it("blocks cross-site and proxied access to the localhost publisher", async () => {
  const server = createServer(localPhone);
  await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok));
  try {
    const address=server.address();
    if (!address || typeof address === "string") throw Error();
    const url="http://127.0.0.1:"+address.port;
    const headers={Origin:url,"X-Timetable-Phone":"1"};
    for (const bad of [{Origin:url},{...headers,Origin:"http://localhost:9999"},{...headers,"X-Forwarded-For":"127.0.0.1"}]) {
      expect((await realFetch(url,{method:"POST",headers:bad})).status).toBe(403);
    }
    expect((await realFetch(url,{method:"POST",headers,body:'{}'})).status).toBe(400);
  } finally {server.closeAllConnections();server.close();}
});
