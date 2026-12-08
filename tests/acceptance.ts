import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readJson} from '../src/storage/local.js';
import type {Manifest} from '../src/review/handoff.js';
import type {Answer,Snapshot} from '../src/model.js';

function run<T>(...args:string[]):T {
  const raw=execFileSync(process.execPath,['dist/src/cli.js',...args],{encoding:'utf8',timeout:15000});
  return JSON.parse(raw) as T;
}
const folder=await mkdtemp(join(tmpdir(),'wage-desk-'));
try {
  const candidate=join(folder,'candidate.json');
  const approval=join(folder,'reviewed.json');
  const sheetFile=join(folder,'assignment.json');
  const returns=join(folder,'return.json');
  run('extract','fixtures/demo.json','--out',candidate);
  const before=run<Answer>('check',candidate,'fixtures/case.json');
  assert.equal(before.rate.chosen,null);
  assert.ok(before.rate.excluded.some(row=>row.reason==='pending-review'));
  run('manifest',candidate,'fixtures/manifest-filter.json','--out',sheetFile);
  const sheet=await readJson(sheetFile) as Manifest;
  assert.ok(sheet.entries.length>3);
  assert.ok(sheet.entries.some(row=>row.area==='lake'&&row.role==='rate'));
  await writeFile(returns,JSON.stringify({
    batch:sheet.batch,manifest:sheet.digest,
    decisions:sheet.entries.map(row=>({fact:row.id,decision:'approve',reviewer:'样例核对人',reason:'已按样例原文核对日期、地区及金额口径'}))
  }),'utf8');
  const handoff=run<{review:{applied:number}}>('receive',candidate,sheetFile,returns,'--out',approval);
  assert.equal(handoff.review.applied,sheet.entries.length);
  const accepted=await readJson(approval) as Snapshot;
  assert.equal(accepted.review.length,sheet.entries.length);
  const after=run<Answer>('check',approval,'fixtures/case.json');
  assert.equal(after.rate.chosen?.cents,2300);
  assert.equal(after.rate.chosen?.document,'lake-addon');
  assert.ok(after.rate.chosen?.references.some(ref=>ref.span.text==='23元/小时'));
  assert.equal(after.components.find(row=>row.component==='heat-allowance')!.result.chosen?.treatment,'excluded');
  const gate=run<{verdict:string}>('gate',approval,'fixtures/book.json','fixtures/quality-policy.json');
  assert.equal(gate.verdict,'pass');

  const settlementSnapshot=join(folder,'settlement-snapshot.json');
  const settlementFilter=join(folder,'settlement-filter.json');
  const settlementSheet=join(folder,'settlement-manifest.json');
  const settlementReturns=join(folder,'settlement-return.json');
  const settlementApproved=join(folder,'settlement-reviewed.json');
  run('extract','fixtures/settlement-corpus.json','--out',settlementSnapshot);
  await writeFile(settlementFilter,JSON.stringify({batch:'settle-check',kinds:['rate','component','allowance-rule']}),'utf8');
  run('manifest',settlementSnapshot,settlementFilter,'--out',settlementSheet);
  const settlementTasks=await readJson(settlementSheet) as Manifest;
  await writeFile(settlementReturns,JSON.stringify({
    batch:settlementTasks.batch,manifest:settlementTasks.digest,
    decisions:settlementTasks.entries.map(row=>({fact:row.id,decision:'approve',reviewer:'结算核对人',reason:'对照原句核对条件、限额、周期与例外'}))
  }),'utf8');
  const handoffSettle=run<{review:{applied:number}}>('receive',settlementSnapshot,settlementSheet,settlementReturns,'--out',settlementApproved);
  assert.equal(handoffSettle.review.applied,settlementTasks.entries.length);
  const settled=run<{
    status:string;
    totals:Record<string,number>;
    lines:Array<{id:string;status:string;evidence:Array<{span:{text:string}}>}>;
    buckets:Array<{capCents:number;usedCents:number;exhausted:boolean;lineIds:string[]}>;
    conflicts:unknown[];
    doubts:Array<{code:string}>;
  }>('settle',settlementApproved,'fixtures/settlement-batch.json');
  assert.equal(settled.status,'confirmed');
  assert.equal(settled.totals.includedCents,50000);
  assert.equal(settled.totals.overCapCents,13000);
  assert.equal(settled.buckets[0].exhausted,true);
  assert.deepEqual(settled.buckets[0].lineIds,['L03','L04','L05']);
  const capped=settled.lines.find(line=>line.id==='L03')!;
  assert.ok(capped.evidence.some(ref=>ref.span.text==='常驻夜班岗位'));
  assert.ok(capped.evidence.some(ref=>ref.span.text==='500元'));
  const temp=settled.lines.find(line=>line.id==='L06')!;
  assert.ok(temp.evidence.some(ref=>ref.span.text.includes('不计入')));
  const disputed=run<{status:string;conflicts:Array<{caps:number[]}>;lines:Array<{id:string;status:string}>}>(
    'settle',settlementApproved,'fixtures/settlement-conflict.json');
  assert.equal(disputed.status,'unconfirmed');
  assert.deepEqual(disputed.conflicts[0].caps.sort((a,b)=>a-b),[40000,50000,60000]);
  assert.ok(disputed.lines.find(line=>line.id==='Y03')?.status==='excluded-treatment');

  process.stdout.write(JSON.stringify({
    completed:'原文抽取、核对交接、地区和用工条件查询、证据溯源、精确标注校验、限额待遇结算与争议留痕',
    cited:after.rate.chosen?.references.map(ref=>ref.span.text),
    approved:accepted.review.length,policy:gate.verdict,
    settlement:{status:settled.status,totals:settled.totals,bucket:settled.buckets[0].lineIds,
      disputedCap:disputed.conflicts[0].caps.sort((a,b)=>a-b)}
  })+'\n');
} finally {
  await rm(folder,{recursive:true});
}
