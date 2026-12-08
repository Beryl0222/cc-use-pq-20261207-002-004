import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSnapshot,appendReviews,factFingerprint,activeFact} from '../src/review/snapshot.js';
import {settle,readSettlement} from '../src/resolve/settlement.js';
import {Places} from '../src/core/corpus.js';
import type {Corpus,Settlement,SettlementQuery,Snapshot} from '../src/model.js';
import {fixture} from './support.js';

async function approvedFixture():Promise<Snapshot>{
  const snap=buildSnapshot(await fixture('settlement-corpus'));
  const reviews=snap.facts.filter(activeFact).map(fact=>({
    decision:'approve' as const,fact:fact.id,fingerprint:factFingerprint(snap,fact),
    reviewer:'值班编辑',reason:'按正式条款原文核对条件、限额、周期与例外'
  }));
  return appendReviews(snap,reviews);
}

const districts:Corpus['districts']=[
  {id:'mist',label:'雾岫市',aliases:['雾岫'],parent:null},
  {id:'lake',label:'泽桥区',aliases:['泽桥'],parent:'mist'},
  {id:'yard',label:'泽桥港区',aliases:['泽桥港'],parent:'lake'}
];
function corpusWith(documents:Corpus['documents']):Corpus{
  return {edition:'unit',districts,documents};
}
function doc(id:string,text:string,area='mist',published='2026-06-05'):Corpus['documents'][number]{
  return {id,version:1,authority:'雾岫市人社局',kind:'notice',published,area,text};
}
const heading='一、雾岫市自2026年6月15日起正式施行';
const capClause='常驻夜班岗位的夜班津贴固定补助可计入，每月以500元为限；临时顶班另发的夜班津贴不计入。';

function approveAll(snap:Snapshot):Snapshot{
  return appendReviews(snap,snap.facts.filter(activeFact).map(fact=>({
    decision:'approve' as const,fact:fact.id,fingerprint:factFingerprint(snap,fact),
    reviewer:'甲',reason:'按原文核对'
  })));
}
const batch=(lines:unknown[])=>({
  area:'mist',mode:'full-time',group:'general',
  cycleFrom:'2026-06-01',cycleUntil:'2026-06-30',lines
});
const night=(id:string,serviceDate:string,cents:number,order:number,tag:'resident-night'|'temp-night'='resident-night')=>({
  id,component:'night-allowance',tag,serviceDate,cents,order
});

test('限额条款抽取条件、限额、计量周期和例外并各自回连原文',()=>{
  const snap=buildSnapshot(corpusWith([doc('n1',heading+'\n'+capClause)]));
  const rule=snap.facts.find(f=>f.kind==='allowance-rule')!;
  assert.equal(rule.component,'night-allowance');
  assert.deepEqual(rule.include,['resident-night']);
  assert.deepEqual(rule.exclude,['temp-night']);
  assert.equal(rule.capCents,50000);
  assert.equal(rule.capBasis,'monthly');
  assert.equal(rule.period?.from,'2026-06-15');
  const text=(role:string)=>rule.references.filter(r=>r.role===role).map(r=>r.span.text);
  assert.deepEqual(text('condition'),['常驻夜班岗位']);
  assert.deepEqual(text('cap'),['500元']);
  assert.deepEqual(text('cap-period'),['每月']);
  assert.deepEqual(text('exception'),['临时顶班']);
  assert.ok(text('clause').some(t=>t.includes('每月以500元为限')));
});

test('只写按上限计入而找不到上限出处时列出疑点，不产生限额事实',()=>{
  const text=heading+'\n常驻夜班岗位的夜班津贴固定补助按上限计入。';
  const snap=buildSnapshot(corpusWith([doc('vague',text,'lake','2026-06-08')]));
  assert.equal(snap.facts.some(f=>f.kind==='allowance-rule'),false);
  const issue=snap.issues.find(i=>i.code==='cap-missing')!;
  assert.ok(issue);
  assert.ok(issue.evidence.some(e=>e.span.text.includes('按上限计入')));
});

test('按月限额不换算成按小时口径，小时写法产生口径疑点',()=>{
  const text=heading+'\n常驻夜班岗位的夜班津贴固定补助可计入，每小时以20元为限。';
  const snap=buildSnapshot(corpusWith([doc('hourly-cap',text)]));
  assert.equal(snap.facts.some(f=>f.kind==='allowance-rule'),false);
  assert.ok(snap.issues.some(i=>i.code==='cap-missing'||i.code==='cap-basis-mismatch'));
});

test('跨生效日周期：生效日前明细不消耗限额，生效日后按当月项目组累计',async ()=>{
  const snap=await approvedFixture();
  const result=settle(snap,await fixture<SettlementQuery>('settlement-batch'));
  assert.equal(result.status,'confirmed');
  const by=Object.fromEntries(result.lines.map(l=>[l.id,l]));
  assert.equal(by.L01.status,'before-effective');
  assert.equal(by.L01.includedCents,0);
  assert.equal(by.L01.excludedCents,20000);
  assert.equal(by.L03.includedCents,30000);
  assert.equal(by.L04.includedCents,15000);
  assert.equal(by.L05.status,'partly-capped');
  assert.equal(by.L05.includedCents,5000);
  assert.equal(by.L05.overCapCents,13000);
  const [bucket]=result.buckets;
  assert.equal(bucket.capCents,50000);
  assert.equal(bucket.usedCents,50000);
  assert.equal(bucket.remainingCents,0);
  assert.equal(bucket.exhausted,true);
  assert.deepEqual(bucket.lineIds,['L03','L04','L05']);
  assert.equal(bucket.period,'2026-06');
});

test('限额作用于条款指定项目组，临时顶班与其他待遇不占用额度',async ()=>{
  const snap=await approvedFixture();
  const result=settle(snap,await fixture<SettlementQuery>('settlement-batch'));
  const by=Object.fromEntries(result.lines.map(l=>[l.id,l]));
  for (const id of ['L02','L06']){
    assert.equal(by[id].status,'excluded-condition');
    assert.equal(by[id].capBucket,null);
    assert.equal(by[id].excludedCents,by[id].grossCents);
  }
  assert.equal(by.L07.status,'excluded-treatment');
  assert.equal(by.L07.component,'overtime');
  assert.equal(result.buckets[0].lineIds.includes('L02'),false);
  assert.equal(result.buckets[0].lineIds.includes('L07'),false);
});

test('剩余额度在多笔之间按服务日先后、同日按原明细顺序分摊并显示用完位置',()=>{
  const snap=approveAll(buildSnapshot(corpusWith([doc('n1',heading+'\n'+capClause)])));
  const result=settle(snap,batch([
    night('A','2026-06-16',30000,1),
    night('B','2026-06-20',15000,2),
    night('C','2026-06-20',18000,3),
    night('D','2026-06-21',5000,4)
  ]));
  const by=Object.fromEntries(result.lines.map(l=>[l.id,l]));
  assert.equal(by.A.includedCents,30000);
  assert.equal(by.B.includedCents,15000);
  assert.equal(by.C.includedCents,5000);
  assert.equal(by.C.overCapCents,13000);
  assert.equal(by.D.status,'over-cap');
  assert.equal(by.D.includedCents,0);
  assert.equal(by.D.overCapCents,5000);
  assert.deepEqual(result.buckets[0].lineIds,['A','B','C']);
  assert.ok(by.C.reasons.join('').includes('用尽'));
});

test('同一批明细重复提交不重复消耗限额，结果可重放',async ()=>{
  const snap=await approvedFixture();
  const input=await fixture<SettlementQuery>('settlement-batch');
  const first=settle(snap,input);
  const second=settle(snap,JSON.parse(JSON.stringify(input)));
  assert.deepEqual(second,first);
  assert.throws(()=>readSettlement({...input,lines:[...input.lines,input.lines[0]]},new Places(snap.corpus.districts)),/编号重复/);
});

test('同等条款给出不同限额时显示争议与两处原文，受影响汇总未确认，其他项目继续核对',async ()=>{
  const snap=await approvedFixture();
  const result=settle(snap,await fixture<SettlementQuery>('settlement-conflict'));
  assert.equal(result.status,'unconfirmed');
  const [conflict]=result.conflicts;
  assert.equal(conflict.component,'night-allowance');
  assert.deepEqual(conflict.caps.sort((a,b)=>a-b),[40000,50000,60000]);
  assert.ok(conflict.evidence.some(refs=>refs.some(r=>r.span.text==='400元')));
  assert.ok(conflict.evidence.some(refs=>refs.some(r=>r.span.text==='600元')));
  const by=Object.fromEntries(result.lines.map(l=>[l.id,l]));
  assert.equal(by.Y01.status,'unconfirmed');
  assert.equal(by.Y01.unconfirmedCents,30000);
  assert.equal(by.Y03.status,'excluded-treatment');
  assert.equal(by.Y03.excludedCents,15000);
  assert.equal(result.buckets.length,0);
});

test('核对条件未确认前限额规则不生效，批准后才计入',()=>{
  const snap=buildSnapshot(corpusWith([doc('n1',heading+'\n'+capClause)]));
  const input=batch([night('A','2026-06-16',30000,1)]);
  const pending=settle(snap,input);
  assert.equal(pending.lines[0].status,'unconfirmed');
  assert.equal(pending.lines[0].unconfirmedCents,30000);
  const approved=approveAll(snap);
  const done=settle(approved,input);
  assert.equal(done.lines[0].status,'included');
  assert.equal(done.lines[0].includedCents,30000);
});

test('单纯计入和排除通知仍按原口径受理，不套用限额',()=>{
  const text='一、雾岫市自2026年2月1日起正式施行\n加班工资不计入。';
  const snap=approveAll(buildSnapshot(corpusWith([doc('plain',text)])));
  const result=settle(snap,{
    area:'mist',mode:'full-time',group:'general',cycleFrom:'2026-06-01',cycleUntil:'2026-06-30',
    lines:[{id:'O1',component:'overtime',tag:'resident-night',serviceDate:'2026-06-10',cents:22000,order:1}]
  });
  assert.equal(result.lines[0].status,'excluded-treatment');
  assert.equal(result.buckets.length,0);
});

test('每笔明细可回查到金额或条件原句',async ()=>{
  const snap=await approvedFixture();
  const result=settle(snap,await fixture<SettlementQuery>('settlement-batch'));
  const capped=result.lines.find(l=>l.id==='L03')!;
  assert.ok(capped.evidence.some(r=>r.span.text==='常驻夜班岗位'));
  assert.ok(capped.evidence.some(r=>r.span.text==='500元'));
  const temp=result.lines.find(l=>l.id==='L06')!;
  assert.ok(temp.evidence.some(r=>r.span.text.includes('不计入')));
});

test('结算指纹随快照或明细集合变化',async ()=>{
  const snap=await approvedFixture();
  const input=await fixture<SettlementQuery>('settlement-batch');
  const first=settle(snap,input);
  const edited=settle(snap,{...input,lines:input.lines.filter(l=>l.id!=='L07')});
  assert.notEqual(first.fingerprint,edited.fingerprint);
  const changedCorpus=buildSnapshot({...snap.corpus,edition:'other'});
  assert.notEqual(changedCorpus.fingerprint,snap.fingerprint);
});

test('无适用条款的明细标为 no-rule 且金额待确认',()=>{
  const snap=approveAll(buildSnapshot(corpusWith([doc('only-rate',
    '一、雾岫市自2026年2月1日起正式施行\n月最低工资调整为2200元/月。')])));
  const result=settle(snap,batch([night('A','2026-06-16',30000,1)]));
  assert.equal(result.lines[0].status,'no-rule');
  assert.equal(result.lines[0].unconfirmedCents,30000);
});

test('合计与各桶金额对账闭合',async ()=>{
  const snap=await approvedFixture();
  const result:Settlement=settle(snap,await fixture<SettlementQuery>('settlement-batch'));
  const sum=(key:'includedCents'|'overCapCents'|'excludedCents'|'unconfirmedCents')=>
    result.lines.reduce((total,line)=>total+line[key],0);
  assert.equal(sum('includedCents'),result.totals.includedCents);
  assert.equal(sum('overCapCents'),result.totals.overCapCents);
  assert.equal(sum('excludedCents'),result.totals.excludedCents);
  assert.equal(sum('unconfirmedCents'),result.totals.unconfirmedCents);
  for (const bucket of result.buckets){
    assert.equal(bucket.usedCents+bucket.remainingCents,bucket.capCents);
  }
});
