import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ slots: [] as any[], cursor: 0 }));
// Execute the real callbacks and state transitions. Browser/effect behavior is tested separately.
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual,
    useState: (initial:any) => { const i=hooks.cursor++;if(!(i in hooks.slots))hooks.slots[i]=typeof initial==='function'?initial():initial;return [hooks.slots[i],(next:any)=>{hooks.slots[i]=typeof next==='function'?next(hooks.slots[i]):next}]; },
    useRef: (initial:any) => {const i=hooks.cursor++;if(!(i in hooks.slots))hooks.slots[i]={current:initial};return hooks.slots[i]},
    useMemo:(fn:any)=>fn(),useCallback:(fn:any)=>fn,useEffect:()=>{},
  };
});
import { TimetableProvider } from '../TimetableContext';
import { buildSwapOps } from '@/lib/timetable';
import { createNewTimetableFile, deserializeTimetableFile, generateBaseEntries, serializeTimetableFile, type SemesterMeta } from '@/lib/timetableFile';

function render(): any { hooks.cursor=0;return TimetableProvider({children:null}).props.value; }
const sem:SemesterMeta={semesterNumber:2,startDate:'2026-11-16',endDate:'2026-11-27',hasSaturday:false,hasSunday:false,baseSchedules:[
  {label:'A週',schedule:{Mon:{1:'1年1組'}},subjectSchedule:{Mon:{1:'国語'}}},
  {label:'B週',schedule:{Mon:{1:'2年1組'}},subjectSchedule:{Mon:{1:'算数'}}},
],weekCycleStart:'2026-11-16'};
async function load() {
  const file={...createNewTimetableFile('合成データ'),semester:structuredClone(sem),base:generateBaseEntries(sem.startDate,sem.endDate,sem),subjects:[{name:'国語'},{name:'算数'}]};
  await render().loadTimetableFile(file);return render();
}
beforeEach(()=>{hooks.slots=[];hooks.cursor=0;vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{}})});
afterEach(()=>vi.unstubAllGlobals());

describe('document state transitions for guest workflows',()=>{
  it('annual import applies to a newly created file without semesters[] and can be undone',async()=>{
    let context=await load();
    const audit=context.applyOpsToSemester(0,[{op:'add_day_event',date:'2026-11-16',event:{id:'research',title:'架空の公開研究会'}}],'年間予定表');
    context=render();expect(audit).toHaveLength(1);expect(audit[0].level).toBe('info');
    expect(context.effectiveEntries[0].dayEvents[0].title).toBe('架空の公開研究会');
    expect(context.currentSnapshot.ops).toHaveLength(1);
    context.undo();context=render();expect(context.effectiveEntries[0].dayEvents??[]).toEqual([]);
  });
  it('rejects a bad destination without clearing the source or adding undo/history state',async()=>{
    let context=await load();
    const result=context.applyOps(buildSwapOps('2026-11-16',1,'1年1組','2026-12-01',1,null,undefined,'国語'),'invalid swap');
    context=render();expect(result.every((entry:any)=>entry.level==='error')).toBe(true);
    expect(context.effectiveEntries[0].periods[0]).toMatchObject({class:'1年1組',subject:'国語'});
    expect(context.allOps).toEqual([]);expect(context.canUndo).toBe(false);
  });
  it('rejects a swap outside the declared term even if a legacy file has that date in base',async()=>{
    let context=await load();
    const legacy={...context.currentSnapshot,base:[...context.currentSnapshot.base,{date:'2026-12-01',weekday:'Tue',weekday_jp:'火',periods:[{period:1,class:null}]}]};
    await context.loadTimetableFile(legacy);context=render();
    const audit=context.applyOps(buildSwapOps('2026-11-16',1,'1年1組','2026-12-01',1,null,undefined,'国語'),'outside term');
    context=render();expect(audit).toHaveLength(2);expect(audit.every((item:any)=>item.level==='error')).toBe(true);
    expect(context.effectiveEntries[0].periods[0].subject).toBe('国語');expect(context.allOps).toEqual([]);
    expect(context.effectiveEntries.find((day:any)=>day.date==='2026-12-01').periods[0].class).toBeNull();
  });
  it('refuses a malformed programmatic/sync document before replacing the current document',async()=>{
    let context=await load();const original=context.currentSnapshot;
    const malformed={...original,subjects:{broken:true}};
    await expect(context.loadTimetableFile(malformed)).rejects.toThrow(/形式が正しくありません/);
    context=render();expect(context.currentSnapshot.meta.title).toBe(original.meta.title);
    expect(context.subjects).toEqual([{name:'国語'},{name:'算数'}]);expect(context.effectiveEntries[0].periods[0].subject).toBe('国語');
  });
  it('persists a temporary-weekend swap in the saved snapshot',async()=>{
    let context=await load();context.toggleWeekendDay('2026-11-16','saturday');context=render();
    context.applyOps(buildSwapOps('2026-11-16',1,'1年1組','2026-11-21',1,null,undefined,'国語'),'temporary swap');context=render();
    const restored=deserializeTimetableFile(serializeTimetableFile(context.currentSnapshot)).file;
    await context.loadTimetableFile(restored);context=render();
    expect(context.weekendOverrides['2026-11-16'].saturday).toBe(true);
    expect(context.effectiveEntries.find((day:any)=>day.date==='2026-11-21').periods[0].subject).toBe('国語');
    expect(context.effectiveEntries[0].periods[0].class).toBeNull();
  });
  it('updates visible lessons when the week badge changes, retaining individual lesson edits',async()=>{
    let context=await load();context.applyOps([{op:'set_period_reason',date:'2026-11-16',period:1,reason:'保持する備考'}],'備考');context=render();
    context.updateWeekPatternOverride('2026-11-16',1);context=render();
    expect(context.effectiveEntries[0].periods[0]).toMatchObject({class:'2年1組',subject:'算数',reason:'保持する備考'});
    expect(context.currentSnapshot.base[0].periods[0].subject).toBe('算数');
  });
  it('renames live unsaved overrides together with base cells and subject statistics',async()=>{
    let context=await load();context.applyOps([{op:'set_period_class',date:'2026-11-16',period:2,class:'1年1組',subject:'国語'}],'追加');context=render();
    context.updateSubject('国語',{name:'こくご'});context=render();
    expect(context.allOps[0].subject).toBe('こくご');expect(context.effectiveEntries[0].periods[0].subject).toBe('こくご');
    expect(context.subjectStats.some((row:any)=>row.subject==='国語')).toBe(false);
    expect(context.currentSnapshot.ops[0].subject).toBe('こくご');expect(context.canUndo).toBe(false);
  });
});
