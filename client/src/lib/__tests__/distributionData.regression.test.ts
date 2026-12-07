import { describe, it, expect } from 'vitest';
import { applyOverrides, buildSwapOps, type TimetableEntry } from '../timetable';
import { createNewTimetableFile, deserializeTimetableFile, generateBaseEntries, serializeTimetableFile, type GradeSubjectPlan, type SemesterMeta, type TimetableFile } from '../timetableFile';
import { buildFullReplacementOps, changeWeekPattern, renameTimetableSubject, toggleTemporaryWeekend, validateOperationTargets } from '../timetableMutations';
import { buildLessonPlanLookup, computeClassPlanProgress, mapPlanRowsToSlots, maskClosedDays } from '../teachingPlanProgress';

const semester: SemesterMeta = { semesterNumber: 2, startDate: '2026-11-16', endDate: '2026-11-27', hasSaturday: false, hasSunday: false,
  baseSchedules: [
    {label:'A週',schedule:{Mon:{1:'1年1組'}},subjectSchedule:{Mon:{1:'国語'}}},
    {label:'B週',schedule:{Mon:{1:'2年1組'}},subjectSchedule:{Mon:{1:'算数'}}},
  ],weekCycleStart:'2026-11-16',subjectSchedule:{Mon:{1:'国語'}} };
const fixture = (): TimetableFile => ({ ...createNewTimetableFile('架空検証'), semester: structuredClone(semester), base:generateBaseEntries(semester.startDate,semester.endDate,semester), subjects:[{name:'国語'},{name:'算数'}], ops:[] });
const plan: GradeSubjectPlan = {id:'1年|||国語',grade:'1年',subject:'国語',units:[{id:'u1',name:'架空単元',plannedPeriods:3,lessons:[{period:1,content:'FIRST'},{period:2,content:'SECOND'},{period:3,content:'THIRD'}]}],lessons:[]};
const lessons: TimetableEntry[] = ['2026-11-16','2026-11-17','2026-11-18'].map(date=>({date,weekday:'Mon',weekday_jp:'月',periods:[{period:1,class:'1年1組',subject:'国語'}]}));

describe('distribution data integrity',()=>{
  it('full replacement changes exactly the requested date including last day, independent of timezone',()=>{
    const before = lessons.map(day=>({...day,periods:[...day.periods,{period:2,class:'1年1組',subject:'算数'}]}));
    const ops=buildFullReplacementOps(before,{start:'2026-11-17',end:'2026-11-17'},[{op:'set_period_class',date:'2026-11-17',period:1,class:'2年1組'}]);
    const after=applyOverrides(before,ops).effective;
    expect(after[0]).toEqual(before[0]);expect(after[2]).toEqual(before[2]);
    expect(after[1].periods).toMatchObject([{class:'2年1組',subject:null},{class:null,subject:null}]);
    expect(()=>buildFullReplacementOps(before,{start:'2026-02-30',end:'2026-03-01'},[])).toThrow();
    expect(()=>buildFullReplacementOps(before,{start:'2026-11-17',end:'2026-11-17'},[{op:'clear_period_class',date:'2026-11-16',period:1}])).toThrow();
  });
  it('persists temporary Saturday entries through save/load and a basic schedule rebuild',()=>{
    const file=fixture(); const next=toggleTemporaryWeekend(file.base,[],semester,'2026-11-16','saturday');
    const roundtrip=deserializeTimetableFile(serializeTimetableFile({...file,...next})).file;
    expect(roundtrip.semester!.weekendOverrides?.['2026-11-16'].saturday).toBe(true);
    expect(roundtrip.base.find(day=>day.date==='2026-11-21')?.periods).toHaveLength(6);
    expect(generateBaseEntries(semester.startDate,semester.endDate,roundtrip.semester).some(day=>day.date==='2026-11-21')).toBe(true);
    const swap=buildSwapOps('2026-11-16',1,'1年1組','2026-11-21',1,null,undefined,'国語');
    expect(validateOperationTargets(roundtrip.base,swap,roundtrip.semester)).toEqual([]);
    expect(applyOverrides(roundtrip.base,swap).effective.find(day=>day.date==='2026-11-21')?.periods[0].subject).toBe('国語');
    expect(()=>toggleTemporaryWeekend(roundtrip.base,swap,roundtrip.semester!,'2026-11-16','saturday')).toThrow(/授業や予定/);
    expect(toggleTemporaryWeekend(roundtrip.base,[],roundtrip.semester!,'2026-11-16','saturday').base.some(day=>day.date==='2026-11-21')).toBe(false);
  });
  it('rejects both operations of swaps into a missing date, missing period or outside the term',()=>{
    const file=fixture();
    for (const [date,period] of [['2026-11-21',1],['2026-11-17',7],['2026-12-01',1]] as const) {
      const ops=buildSwapOps('2026-11-16',1,'1年1組',date,period,null);
      const rejected=validateOperationTargets(file.base,ops,file.semester);
      expect(rejected).toHaveLength(2);expect(rejected.every(item=>item.level==='error')).toBe(true);
      expect(file.base[0].periods[0].class).toBe('1年1組');
    }
  });
  it('changes only the selected week, preserves individual overrides, and resets back to automatic A/B',()=>{
    const file=fixture(); const ops=[{op:'set_period_reason' as const,date:'2026-11-16',period:1,reason:'保持'}];
    const next=changeWeekPattern(file.base,semester,'2026-11-16',1);
    const effective=applyOverrides(next.base,ops).effective;
    expect(effective[0].periods[0]).toMatchObject({class:'2年1組',subject:'算数',reason:'保持'});
    expect(next.base.filter(day=>day.date>='2026-11-23')).toEqual(file.base.filter(day=>day.date>='2026-11-23'));
    expect(changeWeekPattern(next.base,next.semester,'2026-11-16',null).base[0].periods[0].subject).toBe('国語');
  });
  it('renames subject references in all semesters, overrides, templates and plans without renaming unrelated subjects',()=>{
    const file=fixture();file.ops=[{op:'set_period_class',date:'2026-11-16',period:2,class:'1年1組',subject:'国語'}];
    file.teachingPlans=[plan];file.teachingPlanHiddenSubjects=['国語'];file.teachingPlanHiddenCombos=[plan.id];
    file.semesters=[{semester:file.semester!,base:file.base,ops:file.ops,teachingPlans:[plan]},{semester:{...semester,semesterNumber:3},base:structuredClone(file.base),ops:structuredClone(file.ops),teachingPlans:[structuredClone(plan)]}];
    const renamed=renameTimetableSubject(file,'国語',{name:'こくご',short:'国'});
    expect(renamed.base[0].periods[0].subject).toBe('こくご');
    expect(renamed.semesters![1].ops[0].subject).toBe('こくご');
    expect(renamed.semesters![1].semester.baseSchedules![0].subjectSchedule!.Mon[1]).toBe('こくご');
    expect(renamed.semesters![1].teachingPlans![0].id).toBe('1年|||こくご');
    expect(renamed.teachingPlanHiddenCombos).toEqual(['1年|||こくご']);expect(renamed.teachingPlanHiddenSubjects).toEqual(['こくご']);
    expect(renamed.subjects?.[1].name).toBe('算数');expect(file.base[0].periods[0].subject).toBe('国語');
  });
});

describe('file boundary validation',()=>{
  it.each([
    (file:any)=>{file.subjects={bad:true}},
    (file:any)=>{file.base[0].periods[0].class={bad:true}},
    (file:any)=>{file.base[0].periods[0].subject=3},
    (file:any)=>{file.semester.holidays=[{date:'2026-02-30'}]},
    (file:any)=>{file.ops=[null]},
    (file:any)=>{file.teachingPlans=[{...plan,units:'bad'}]},
    (file:any)=>{file.base.push(structuredClone(file.base[0]))},
    (file:any)=>{file.base[0].periods.push({...file.base[0].periods[0]})},
  ])('rejects malformed nested input before loading',(mutate)=>{
    const file=fixture();mutate(file);expect(()=>deserializeTimetableFile(JSON.stringify(file))).toThrow(/形式が正しくありません/);
  });
  it('keeps extension fields and legacy string holidays, infers absent weekday labels',()=>{
    const file:any=fixture();file.extension={preserve:true};file.base[0].periods[0].extension='value';delete file.base[0].weekday;delete file.base[0].weekday_jp;
    file.semester.holidays=['2026-11-23'];delete file.subjects;delete file.ops;
    const result:any=deserializeTimetableFile(JSON.stringify(file)).file;
    expect(result.extension).toEqual({preserve:true});expect(result.base[0].periods[0].extension).toBe('value');
    expect(result.base[0]).toMatchObject({weekday:'Mon',weekday_jp:'月'});expect(result.subjects).toEqual([]);expect(result.ops).toEqual([]);
  });
});

describe('one teaching-plan mapping for grid and progress',()=>{
  it('applies delayed rows to both weekly content and progress dates',()=>{
    const delayed={...plan,lessons:[{id:'l1',unitId:'u1',unitPeriod:1,content:'FIRST',classOverrides:{'1年1組':{delayed:true}}}]};
    const progress=computeClassPlanProgress(delayed,'1年1組',lessons,'2026-11-19');
    const lookup=buildLessonPlanLookup([delayed],lessons);
    expect(progress.rows[0].slot?.date).toBe('2026-11-17');expect(lookup.has('1年1組|国語|2026-11-16|1')).toBe(false);
    expect(lookup.get('1年1組|国語|2026-11-17|1')?.content).toBe('FIRST');
  });
  it('keeps both lesson contents when advanced rows share one class slot',()=>{
    const advanced={...plan,lessons:[{id:'a',unitId:'u1',unitPeriod:1,content:'FIRST'},{id:'b',unitId:'u1',unitPeriod:2,content:'SECOND',classOverrides:{'1年1組':{advanced:true}}}]};
    const lookup=buildLessonPlanLookup([advanced],lessons);
    expect(lookup.get('1年1組|国語|2026-11-16|1')).toMatchObject({lessonNo:'1・2',content:'FIRST / SECOND'});
    expect(mapPlanRowsToSlots(advanced.lessons,'1年1組',3,3).rowSlot.get(2)).toBe(0);
  });
  it('excludes retained holiday lessons consistently from counts and weekly plan mapping',()=>{
    const entries=maskClosedDays(lessons,[{date:'2026-11-16',name:'休校'}]);
    expect(computeClassPlanProgress(plan,'1年1組',entries,'2026-11-19')).toMatchObject({totalSlots:2,completedCount:2});
    expect(buildLessonPlanLookup([plan],entries).get('1年1組|国語|2026-11-17|1')?.lessonNo).toBe('1');
    expect(lessons[0].periods[0].subject).toBe('国語');
  });
});
