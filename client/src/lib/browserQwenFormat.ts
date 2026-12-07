import type { ReadingMode } from "./aiReading";

function object(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required, additionalProperties: false };
}
const string = { type: "string" };
const period = { enum: [1, 2, 3, 4, 5, 6] };
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const rows = (properties: Record<string, unknown>) => object({ rows: { type: "array", items: object(properties, Object.keys(properties)) } }, ["rows"]);
function operations(names: string[]) {
  // One short record per operation keeps grammar compilation practical on mobile GPUs.
  const item = object({
    op: { enum: names }, date: string, period, clear_all_classes: { type: "boolean" },
    target_class: string, class: string, subject: string, reason: string,
  }, ["op", "date", "clear_all_classes"]);
  return { type: "array", items: item };
}
const scheduleOps = ["clear_period_class", "set_day_reason", "set_period_reason"];
const event = object({
  date: string, title: string, category: { enum: ["ceremony", "event", "work", "student", "holiday", "other"] },
  notes: string, timeStart: string, timeEnd: string, affectsClasses: { type: "boolean" },
}, ["date", "title"]);
const scheduleSchema = object({ events: { type: "array", items: event }, ops: operations(scheduleOps) }, ["events", "ops"]);
function patchSchema(slots: (number | string)[], allClasses: boolean) {
  return object({ changes: { type: "array", items: object({
    date: string, period: { enum: slots },
    kind: { enum: [...(allClasses ? ["全クラス休講"] : []), "指定クラス休講", "授業指定", "日の備考", "時限の備考"] },
    class: string, subject: string, reason: string,
  }, ["date", "period", "kind"]) } }, ["changes"]);
}

interface Section { text: string; days: string[] }
export function sections(mode: ReadingMode, text: string): Section[] {
  if (mode !== "timetable" && mode !== "period_times") return [{ text, days: [] }];
  // Split only explicit weekday headings followed by a period. A row of column
  // headings in a pasted grid must stay together with its data.
  const matches = Array.from(text.matchAll(/([月火水木金土日])曜(?:日)?/g));
  const parts = matches.map((match, i) => ({
    text: text.slice(match.index, matches[i + 1]?.index),
    days: [weekdays["月火水木金土日".indexOf(match[1])]],
  }));
  if (parts.length && parts.length <= 7 && !text.slice(0, matches[0].index).trim() &&
      parts.every(part => /[1-6１-６]\s*(?:時限|時間目|限|校時)/.test(part.text))) return parts;
  const shared = mode === "period_times" && /(?:全曜日?|全日|毎日).{0,3}共通|曜日指定なし/.test(text);
  return [{ text, days: shared && !parts.length ? ["shared"] : mode === "period_times" ? ["shared", ...weekdays] : weekdays }];
}

export function schemaFor(mode: ReadingMode, section: Section) {
  if (mode === "schedule") return scheduleSchema;
  const marked = Array.from(new Set(Array.from(section.text.normalize("NFKC").matchAll(/([1-6])\s*(?:時限|時間目|限|校時)/g), match => Number(match[1]))));
  if (mode === "patch") {
    const allDay = /終日|全日|一日中|全(?:時限|コマ|授業)|休校|臨時休業|日の備考/.test(section.text);
    const grouped = /[1-6]\s*(?:限)?\s*(?:[〜～~・、,/-]|から|と)\s*[1-6]/.test(section.text.normalize("NFKC"));
    const slots = marked.length && !allDay ? (grouped ? period.enum : marked) : ["終日", ...period.enum];
    const allClasses = /全(?:クラス|学級|校|校生徒)|(?:すべて|全て)の(?:クラス|学級)|休校|臨時休業/.test(section.text);
    return patchSchema(slots, allClasses);
  }
  const day = { enum: section.days };
  // Anchor explicitly numbered prose. Grids, ranges and shorthand can express
  // additional slots without repeating the period label, so keep 1–6 for those.
  const otherNumber = section.text.normalize("NFKC").replace(/[1-6]\s*(?:時限|時間目|限|校時)|\d{1,2}:\d{2}/g, "");
  const slot = section.days.length === 1 && marked.length && !/[0-9〜～~]/.test(otherNumber) ? { enum: marked } : period;
  return mode === "timetable" ? rows({ day, period: slot, value: string }) : rows({ day, period: slot, start: string, end: string });
}

// Generate sparse rows for the two table formats. This avoids combinatorial grammars
// for 7 days × 6 optional cells and never asks the model to fill an empty timetable.
export function outputJSON(mode: ReadingMode, json: string): string {
  const data = JSON.parse(json);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid_json");
  if (mode === "patch") {
    if (!Array.isArray(data.changes) || !data.changes.length) throw new Error("empty_patch");
    const ops = data.changes.map((row: { date: string; period: number | "終日"; kind: string; class?: string; subject?: string; reason?: string }) => {
      const common = { date: row.date, ...(row.period !== "終日" && { period: row.period }), ...(row.reason && {reason: row.reason}) };
      switch (row.kind) {
        case "全クラス休講": return { ...common, op: "clear_period_class", clear_all_classes: true };
        case "指定クラス休講": if (row.class) return { ...common, op: "clear_period_class", target_class: row.class }; break;
        case "授業指定": if (row.class && row.period !== "終日") return { ...common, op: "set_period_class", class: row.class, ...(row.subject && {subject:row.subject}) }; break;
        case "日の備考": if (row.reason && row.period === "終日") return { ...common, op: "set_day_reason" }; break;
        case "時限の備考": if (row.reason && row.period !== "終日") return { ...common, op: "set_period_reason" }; break;
      }
      throw new Error("incomplete_operation");
    });
    return JSON.stringify({ format: "timetable-patch/v1", mode: "partial", ops });
  }
  if (mode === "schedule") {
    for (const op of data.ops) {
      if (op.op === "clear_period_class" && (!!op.target_class === (op.clear_all_classes === true))) throw new Error("missing_target");
      if (op.op !== "clear_period_class" || op.clear_all_classes === false) delete op.clear_all_classes;
    }
    return JSON.stringify(data);
  }
  if (!Array.isArray(data.rows) || !data.rows.length) throw new Error("empty");
  const grid: Record<string, Record<number, unknown>> = {};
  const clock = (t: string) => t.replace(/^(\d):/, "0$1:");
  for (const row of data.rows) {
    if (!(weekdays.includes(row.day) || (mode === "period_times" && row.day === "shared")) || !Number.isInteger(row.period) || !period.enum.includes(row.period)) throw new Error("invalid_slot");
    const slots = (grid[row.day] ??= {});
    if (row.period in slots) throw new Error("duplicate_period");
    slots[row.period] = mode === "timetable" ? row.value : { start: clock(row.start), end: clock(row.end) };
  }
  if (mode === "timetable") return JSON.stringify({weekdays: grid});
  const { shared = {}, ...by_day } = grid;
  return JSON.stringify({ mode: Object.keys(by_day).length ? "by_day" : "shared", shared, by_day });
}
