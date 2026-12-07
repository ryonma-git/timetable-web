// The master key stays outside the project and every deployment artifact.
// Only the digest printed here is needed by Vercel.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const dir = join(homedir(), "Library/Application Support/TimetablePhone");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const target = join(dir, "writer.key");
try { writeFileSync(target, randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" }); }
catch (e) { if (e.code !== "EEXIST") throw e; }
const key = readFileSync(target, "utf8").trim();
if (!/^[\w-]{43}$/.test(key)) throw Error("Invalid phone key");
const token = createHmac("sha256", key).update("phone-v1/write").digest("base64url");
console.log(createHash("sha256").update(token).digest("hex"));
