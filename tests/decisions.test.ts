import test from 'node:test';
import assert from 'node:assert/strict';
import {analyze,compare} from '../src/analysis/compare.js';
import {calendar} from '../src/analysis/calendar.js';
import {search} from '../src/analysis/search.js';
import {answer} from '../src/resolve/decision.js';
import {buildSnapshot} from '../src/review/snapshot.js';
import {compareEvidence,trace} from '../src/review/trace.js';
import {approve,choice,demo,header,one} from './support.js';

test('地区排除和层级适用从证据延伸到最终判定',async ()=>{
  const snapshot=approve(await demo());
  const lake=answer(snapshot,choice({area:'lake'}));
  assert.equal(lake.rate.chosen?.cents,232000);
  assert.equal(lake.rate.chosen?.scope.place,'lake');
  const yard=answer(snapshot,choice({area:'yard'}));
  assert.equal(yard.rate.chosen?.cents,216000);
  assert.equal(yard.rate.chosen?.scope.place,'mist');
  assert.ok(yard.rate.excluded.some(rule=>rule.reason==='area-omitted'));
  const conflict=yard.rate.conflicts;
  assert.equal(conflict.length,0);
  const lineage=answer(snapshot,choice({area:'reed'}));
  assert.equal(lineage.rate.chosen?.scope.place,'ridge');
  assert.equal(lineage.rate.chosen?.cents,228000);
});

test('金额单位、人群和用工形式各自限制候选',async ()=>{
  const snapshot=approve(await demo());
  const regular=answer(snapshot,choice());
  const probation=answer(snapshot,choice({group:'probation'}));
  const part=answer(snapshot,choice({group:'probation',mode:'part-time'}));
  assert.equal(regular.rate.chosen?.cents,216000);
  assert.equal(probation.rate.chosen?.cents,218000);
  assert.equal(part.rate.chosen?.cents,216000);
  assert.ok(part.rate.excluded.some(f=>f.reason==='employment'));
  assert.ok(regular.rate.excluded.some(f=>f.reason==='worker-group'));
  const clock=answer(snapshot,choice({area:'lake',mode:'part-time',basis:'hourly'}));
  assert.equal(clock.rate.chosen?.cents,2300);
  assert.equal(clock.rate.chosen?.scope.mode,'part-time');
  assert.ok(clock.rate.alternatives.every(f=>f.basis==='hourly'));
  assert.throws(()=>answer(snapshot,choice({area:'other'})),/地区编号/);
});

test('版本发布和生效分开，有效期末日包含在内',async ()=>{
  const snapshot=approve(await demo());
  const query=(date:string,area='mist')=>answer(snapshot,choice({date,area})).rate;
  assert.ok(query('2026-01-01').excluded.some(row=>row.reason==='unpublished-on-date'));
  assert.equal(query('2026-02-01').chosen?.cents,216000);
  assert.equal(query('2026-06-30','ridge').chosen?.cents,228000);
  assert.equal(query('2026-07-01','ridge').chosen?.cents,216000);
  assert.ok(query('2026-07-01','ridge').excluded.some(r=>r.reason==='expired'));
  assert.equal(query('2026-07-05').chosen,null);
  assert.ok(query('2026-07-10').excluded.some(rule=>rule.reason==='not-yet-effective'));
  assert.ok(query('2026-07-10').excluded.some(rule=>rule.reason==='version-superseded'));
  assert.equal(query('2026-07-15').chosen?.cents,225000);
});

test('同优先级不同标价保持冲突，等价重复值保留原始来源',()=>{
  const raw=one(header+'\n月最低工资调整为2200元/月。');
  raw.documents.push({...raw.documents[0],id:'parallel',authority:'另一独立来件',text:header+'\n月最低工资调整为2250元/月。'});
  const conflicted=answer(approve(buildSnapshot(raw)),choice()).rate;
  assert.equal(conflicted.chosen,null);
  assert.deepEqual(conflicted.conflicts.map(c=>c.cents).sort(),[220000,225000]);
  raw.documents[1].text=raw.documents[0].text;
  const same=answer(approve(buildSnapshot(raw)),choice()).rate;
  assert.equal(same.chosen?.cents,220000);
  assert.equal(same.alternatives.length,2);
  assert.deepEqual(same.conflicts,[]);
});

test('案例轨迹给出来源者和失效原因',async ()=>{
  const snapshot=approve(await demo());
  const report=trace(snapshot,choice({area:'yard'}));
  assert.equal(report.amount.status,'resolved');
  assert.ok(report.amount.chosen?.evidence.some(ref=>ref.span.text==='2,160元/月'));
  assert.ok(report.amount.excluded.some(row=>row.description==='条文明确排除此下级地区'));
  assert.ok(report.treatments.find(row=>row.component==='overtime')?.result.chosen);
  const comparison=compareEvidence(snapshot,{
    left:choice({area:'lake'}),
    right:choice({area:'lake',basis:'hourly',mode:'part-time'}),
    components:['night-allowance']
  });
  assert.equal(comparison.sameBasis,false);
  assert.deepEqual(comparison.sharedAmounts,[]);
  assert.equal(comparison.components.length,1);
  assert.ok(comparison.components[0].left.chosen?.evidence.some(ref=>ref.span.text==='夜班津贴'));
});

test('批次对照指出金额和证据是不同种类的变化',()=>{
  const input=one(header+'\n月最低工资调整为2200元/月。');
  const before=approve(buildSnapshot(input));
  const sameText=approve(buildSnapshot({...input,edition:'second'}));
  const queries=[{label:'wages',subject:choice()},{label:'hour',subject:choice({basis:'hourly'})}];
  assert.equal(compare(before,sameText,queries).changed,0);
  input.documents[0].text='说明。\n'+input.documents[0].text;
  const moved=approve(buildSnapshot(input));
  const delta=compare(before,moved,queries);
  assert.equal(delta.changed,1);
  assert.equal(delta.rows[0].impact.rate.evidenceChanged,true);
  assert.equal(delta.rows[0].impact.rate.valueChanged,false);
  input.documents[0].text=input.documents[0].text.replace('2200','2220');
  const revised=approve(buildSnapshot(input));
  assert.equal(compare(moved,revised,queries).rows[0].impact.rate.valueChanged,true);
  const batch=analyze(before,[...queries,{label:'late',subject:choice({date:'2026-07-11'})}]);
  assert.equal(batch.count,3);
  const grouped=batch.groups.find(row=>row.basis==='monthly')!;
  assert.deepEqual(grouped.statuses,{resolved:2,missing:0,conflict:0});
  assert.deepEqual(grouped.checkpoints.map(x=>x.label),['wages','late']);
});

test('观察期正确拆分发布、生效和到期日',async ()=>{
  const snapshot=approve(await demo());
  const {date:_,...subject}=choice({area:'ridge'});
  const result=calendar(snapshot,{subject,from:'2026-06-29',through:'2026-07-18'});
  assert.deepEqual(result.periods.map(p=>[p.from,p.through,p.outcome.amount.cents]),[
    ['2026-06-29','2026-06-30',228000],['2026-07-01','2026-07-04',216000],
    ['2026-07-05','2026-07-14',null],['2026-07-15','2026-07-18',225000]
  ]);
  assert.ok(result.events.find(p=>p.date==='2026-07-01')?.reasons.some(r=>r.type==='end'));
  assert.ok(result.events.find(p=>p.date==='2026-07-05')?.reasons.some(r=>r.type==='publication'));
  assert.throws(()=>calendar(snapshot,{subject,from:'2026-07-18',through:'2026-07-01'}),/早于起点/);
});

test('检索按案例所在地区尊重排除并返回引文位置',async ()=>{
  const snapshot=approve(await demo());
  const results=search(snapshot,{terms:['月最低工资','2,320'],area:'lake',eligibleOnly:true,before:'2026-06-30'});
  assert.ok(results.results.length);
  assert.equal(results.results[0].document,'city');
  assert.equal(results.results[0].matchedTerms,2);
  assert.ok(results.results[0].hits.some(hit=>hit.span.text==='2,320'));
  const other=search(snapshot,{terms:['2,320'],area:'yard',eligibleOnly:true});
  assert.equal(other.results.length,0);
  for (const row of results.results){
    const doc=snapshot.corpus.documents.find(d=>d.id===row.document&&d.version===row.version)!;
    for (const hit of row.hits) assert.equal(hit.span.text,doc.text.slice(hit.span.start,hit.span.end));
  }
});
