import test from 'node:test';
import assert from 'node:assert/strict';
import {score} from '../src/quality/score.js';
import {assessRelease,regression} from '../src/quality/gate.js';
import {readCasebook,type Casebook} from '../src/quality/annotations.js';
import {demo,fixture} from './support.js';

test('人工标注验证金额和待遇，传回证据匹配统计',async ()=>{
  const snapshot=await demo();
  const book=await fixture<Casebook>('book');
  const result=score(snapshot,book);
  assert.equal(result.overall.tally.labels,9);
  assert.equal(result.overall.tally.predictions,9);
  assert.equal(result.overall.tally.exact,9);
  assert.equal(result.overall.tally.precision,1);
  assert.equal(result.overall.tally.recall,1);
  assert.equal(result.breakdown.rate.correct,6);
  assert.equal(result.breakdown.component.correct,3);
  assert.equal(result.overall.extras.length,0);
  assert.equal(result.overall.misses.length,0);
  assert.ok(result.unexamined>0);
});

test('错值和定位不精确的标注产生不同结果',async ()=>{
  const snapshot=await demo();
  const book=await fixture<Casebook>('book');
  const label=book.labels.find(l=>l.label==='city-month')!;
  assert.equal(label.kind,'rate');
  if (label.kind!=='rate') throw new Error('样例标签类型不符');
  label.cents++;
  const mismatch=score(snapshot,book);
  assert.equal(mismatch.overall.tally.correct,8);
  assert.equal(mismatch.overall.extras.length,1);
  assert.equal(mismatch.overall.misses[0].label,'city-month');
  assert.equal(mismatch.overall.misses[0].candidates[0].reason,'amount');
  label.cents--;
  label.source.end--;
  label.source.text=label.source.text.slice(0,-1);
  const narrower=score(snapshot,book);
  assert.equal(narrower.overall.tally.correct,9);
  assert.equal(narrower.overall.tally.exact,8);
  assert.equal(narrower.overall.matched.find(m=>m.label===label.label)?.span,'within');
});

test('未全量回查的条款不参加统计，也不默认为发现错误',async ()=>{
  const snapshot=await demo();
  const book=await fixture<Casebook>('book');
  const label=book.labels.find(l=>l.label==='city-month')!;
  const narrow={edition:book.edition,examined:[label.source],labels:[label]};
  const result=score(snapshot,narrow);
  assert.equal(result.overall.tally.precision,null);
  assert.equal(result.overall.tally.recall,0);
  assert.equal(result.overlappingBoundary.length,1);
  assert.equal(result.overall.extras.length,0);
  assert.throws(()=>readCasebook({...narrow,examined:[{...label.source,text:'其他内容'}]},snapshot),/文本与原文位置/);
  assert.throws(()=>readCasebook({...book,examined:[book.examined[0],label.source]},snapshot),/不能重叠/);
});

test('发布门限和具体关注项使用可审阅原因',async ()=>{
  const snapshot=await demo();
  const policy=await fixture('quality-policy');
  const book=await fixture<Casebook>('book');
  assert.equal(assessRelease(snapshot,book,policy).verdict,'pass');
  book.labels=book.labels.filter(row=>row.label!=='night');
  const result=assessRelease(snapshot,book,policy);
  assert.equal(result.verdict,'hold');
  assert.ok(result.issues.some(row=>row.code==='insufficient-labels'));
  assert.ok(result.issues.some(row=>row.code==='precision'&&row.scope==='component'));
  const tracked=regression(snapshot,await fixture('book'),book,[
    {edition:'local-demo',label:'night',expect:'exact'},
    {edition:'local-demo',label:'city-hour',expect:'paired'}
  ]);
  assert.equal(tracked.verdict,'hold');
  assert.equal(tracked.tracked.find(row=>row.label==='night')?.status,'unlabelled');
  assert.equal(tracked.tracked.find(row=>row.label==='city-hour')?.status,'pass');
  assert.equal(tracked.tracked.find(row=>row.label==='night')?.prior,'exact');
});
