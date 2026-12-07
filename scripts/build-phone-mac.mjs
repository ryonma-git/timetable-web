import {build} from "esbuild";
import {join} from "node:path";
import {homedir} from "node:os";
await build({
  entryPoints: ["shared/phonePublisher.ts"], bundle: true, minify: true, format: "iife",
  globalName: "TimetablePhone", target: "safari16",
  outfile: join(homedir(), "Projects/TimetableMac/PhonePublisher.js")
});
