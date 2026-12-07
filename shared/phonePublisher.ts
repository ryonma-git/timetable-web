import { buildPhoneSchedule, parsePhoneAutosave } from "../client/src/lib/phoneSchedule";

const api = "https://ryonma-timetable.vercel.app/api/phone";
const encode = (value: string) => new TextEncoder().encode(value);
function base64(data: Uint8Array) {
  let raw = "";
  for (let i = 0; i < data.length; i += 8192)
    raw += String.fromCharCode(...Array.from(data.subarray(i, i + 8192)));
  return btoa(raw).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/, "");
}
async function derive(writer: string) {
  if (!/^[\w-]{43}(?:\.[\w-]{43})?$/.test(writer)) throw Error("Invalid phone writer");
  const [master, salt = ""] = writer.split(".");
  const hmac = await crypto.subtle.importKey("raw", encode(master), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  const sign = async (purpose: string) => new Uint8Array(await crypto.subtle.sign("HMAC", hmac, encode("phone-v1/" + purpose)));
  const reader = base64(await sign("read/" + salt));
  const readerDigest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(reader))))
    .map(n => n.toString(16).padStart(2,"0")).join("");
  return { token: base64(await sign("write")), reader, readerDigest, key: await sign("decrypt/" + salt) };
}

export async function pair(writer: string) {
  const {reader, key} = await derive(writer);
  return "tt1." + reader + "." + base64(key);
}
async function send(writer: string, raw?: string) {
  const { token, readerDigest, key } = await derive(writer);
  let box: string | undefined;
  if (raw !== undefined) {
    const schedule = buildPhoneSchedule(parsePhoneAutosave(raw));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM", iv}, aes, encode(JSON.stringify(schedule)));
    const combined = new Uint8Array(12 + ciphertext.byteLength);
    combined.set(iv);
    combined.set(new Uint8Array(ciphertext),12);
    box = base64(combined);
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(api, {
      method: box ? "PUT" : "DELETE", credentials: "omit", cache: "no-store", redirect: "error",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({reader: readerDigest, box}), signal: controller.signal,
    });
    if (!res.ok) throw Error("Phone mirror HTTP " + res.status);
    const result = await res.json();
    if (typeof result.savedAt !== "string" || !Number.isFinite(Date.parse(result.savedAt))) throw Error("Invalid response");
    return result.savedAt as string;
  } finally { clearTimeout(timeout); }
}
export const publish = (raw: string, writer: string) => send(writer, raw);
export async function revoke(writer: string) { await send(writer); }
