import test from 'node:test';
import assert from 'node:assert/strict';
import {appendReviews,buildSnapshot,readSnapshot,reviewQueue,sources} from '../src/review/snapshot.js';
import {manifest,receive} from '../src/review/handoff.js';
import {editionChanges} from '../src/review/edition.js';
import {inspection,documentDossier} from '../src/analysis/inspection.js';
import {answer} from '../src/resolve/decision.js';
import {approval,approve,choice,demo,header,one} from './support.js';

test('唯一指纹对语料排序稳定，对原文变化敏感',()=>{
  const a=one(header+'\n月最低工资调整为2200元/月。');
  const b={...a,districts:[...a.districts].reverse()};
  const first=buildSnapshot(a);
  const same=buildSnapshot(b);
  assert.equal(first.fingerprint,same.fingerprint);
  b.documents=[{...b.documents[0],text:b.documents[0].text.replace('2200','2201')}];
  const revised=buildSnapshot(b);
  assert.notEqual(revised.fingerprint,first.fingerprint);
  assert.notEqual(revised.facts[0].id,first.facts[0].id);
});

test('持久化快照重新提取并核对证据',async ()=>{
  const snapshot=approve(await demo());
  assert.deepEqual(readSnapshot(JSON.parse(JSON.stringify(snapshot))),snapshot);
  const [first]=snapshot.facts;
  const clipped={...first,references:first.references.map(ref=>({...ref,span:{...ref.span,text:'伪造片段'}}))};
  assert.throws(()=>readSnapshot({...snapshot,facts:[clipped,...snapshot.facts.slice(1)]}),/重新计算/);
  const edited={...snapshot,corpus:{...snapshot.corpus,edition:'next'}};
  assert.throws(()=>readSnapshot(edited),/重新计算/);
});

test('草稿不可批准，正式事实身份必须绑定完整快照',async ()=>{
  const baseline=await demo();
  const draft=baseline.facts.find(f=>f.document==='draft')!;
  assert.throws(()=>appendReviews(baseline,[approval(baseline,draft)]),/只能留作背景/);
  const city=baseline.facts.find(f=>f.document==='city')!;
  const changed=buildSnapshot({...baseline.corpus,edition:'new-edition'});
  assert.equal(changed.facts.find(f=>f.id===city.id)?.id,city.id);
  assert.throws(()=>appendReviews(changed,[approval(baseline,city)]),/已经变化/);
});

test('核对记录相同可重放，有冲突时整批拒绝',async ()=>{
  const baseline=await demo();
  const active=reviewQueue(baseline).assignments.filter(a=>a.eligibility==='active');
  const first=approval(baseline,active[0].fact);
  const second=approval(baseline,active[1].fact);
  const start=appendReviews(baseline,[first]);
  assert.deepEqual(appendReviews(start,[first]),start);
  const incompatible={...first,decision:'reject',reason:'同一位置产生不同结论'};
  assert.throws(()=>appendReviews(start,[second,incompatible]),/已有不同/);
  assert.equal(start.review.length,1);
  assert.equal(appendReviews(start,[second]).review.length,2);
});

test('警示和核对队列可从区域统计定位到原始条款',async ()=>{
  const baseline=approve(await demo());
  const stats=inspection(baseline);
  const ambiguous=stats.documents.find(x=>x.document==='ambiguous')!;
  assert.ok(ambiguous.issues>=7);
  assert.equal(ambiguous.reviewable,0);
  assert.equal(stats.counts.approved,baseline.review.length);
  assert.equal(stats.counts.pending,0);
  const dossier=documentDossier(baseline,'city',1);
  const indexes=dossier.outline.map(ref=>ref.span.start);
  assert.deepEqual(indexes,[...indexes].sort((a,b)=>a-b));
  const areaRef=dossier.outline.find(ref=>ref.span.text==='泽桥港区');
  assert.equal(areaRef?.line,5);
  const [record]=sources(baseline,[dossier.assignments[0].fact.id,dossier.assignments[0].fact.id]);
  assert.equal(record.sources[0].text,dossier.document.text);
  assert.equal(record.review?.decision,'approve');
  assert.throws(()=>documentDossier(baseline,'city',20),/找不到/);
});

test('交接筛选稳定并能分批接收',async ()=>{
  const baseline=await demo();
  const sheet=manifest(baseline,{batch:'local-test',documents:['lake-addon'],kinds:['rate']});
  assert.equal(sheet.entries.length,1);
  const [task]=sheet.entries;
  assert.equal(task.area,'lake');
  assert.ok(task.summary.includes('23.00'));
  assert.ok(task.source.some(r=>r.span.text==='23元/小时'));
  const receipt={
    batch:sheet.batch,manifest:sheet.digest,
    decisions:[{fact:task.id,decision:'approve',reviewer:'甲',reason:'对照小时标准原句'}]
  };
  const result=receive(baseline,sheet,receipt);
  assert.equal(result.receipt.applied,1);
  assert.deepEqual(result.receipt.remaining,[]);
  assert.equal(answer(result.snapshot,choice({area:'lake',basis:'hourly',mode:'part-time'})).rate.chosen?.cents,2300);
  assert.equal(receive(result.snapshot,sheet,receipt).receipt.applied,0);
  assert.equal(manifest(result.snapshot,{batch:'local-test',documents:['lake-addon'],kinds:['rate']}).entries.length,0);
});

test('交接单与回单不能跨语料、身份或条款替换',async ()=>{
  const source=await demo();
  const sheet=manifest(source,{batch:'urgent',maximum:2});
  const base={batch:sheet.batch,manifest:sheet.digest,decisions:[]};
  const changed=buildSnapshot({...source.corpus,edition:'later'});
  assert.throws(()=>receive(changed,sheet,base),/不适用/);
  assert.throws(()=>receive(source,{...sheet,digest:'different'},base),/摘要/);
  const [first,second]=sheet.entries;
  assert.throws(()=>receive(source,{...sheet,entries:[{...first,summary:'改写'},second]},base),/已经变化/);
  assert.throws(()=>receive(source,sheet,{...base,manifest:'sibling'}),/不匹配/);
  assert.throws(()=>receive(source,sheet,{...base,decisions:[
    {fact:'out-of-range',decision:'reject',reviewer:'甲',reason:'未知事实'}
  ]}),/范围之外/);
  assert.equal(source.review.length,0);
  assert.throws(()=>manifest(source,{batch:'urgent',areas:['new-place']}),/未登记/);
});

test('比较同一句迁移后的证据坐标，不继承旧核对决定',()=>{
  const before=approve(buildSnapshot(one(header+'\n月最低工资调整为2200元/月。')));
  const after=buildSnapshot(one('档案释文。\n'+header+'\n月最低工资调整为2200元/月。'));
  const delta=editionChanges(before,after);
  assert.equal(delta.documents[0].status,'edited');
  assert.equal(delta.meaning[0].disposition,'moved-evidence');
  assert.equal(delta.meaning[0].previous[0].review,'approve');
  assert.notEqual(delta.meaning[0].previous[0].id,delta.meaning[0].current[0].id);
  assert.equal(after.review.length,0);
});
