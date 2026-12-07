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
  process.stdout.write(JSON.stringify({
    completed:'原文抽取、核对交接、地区和用工条件查询、证据溯源、精确标注校验',
    cited:after.rate.chosen?.references.map(ref=>ref.span.text),
    approved:accepted.review.length,policy:gate.verdict
  })+'\n');
} finally {
  await rm(folder,{recursive:true});
}
