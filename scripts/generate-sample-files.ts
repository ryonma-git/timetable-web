import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createSyntheticSample, type SampleKind } from "../client/src/lib/sampleTimetable";

// Reproducible downloadable examples. The UI generates its own current-year data.
const sampleDate = new Date("2026-04-07T12:00:00+09:00");
const output = path.resolve(import.meta.dirname, "../client/public/samples");
await mkdir(output, { recursive: true });
for (const kind of ["homeroom", "single", "multi", "senka", "ab_week"] as SampleKind[]) {
  const name = kind === "ab_week" ? "ab" : kind;
  await writeFile(path.join(output, `sample_${name}.timetable`), JSON.stringify(createSyntheticSample(kind, sampleDate)) + "\n");
}
