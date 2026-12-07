import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publishJson,readJson} from '../src/storage/local.js';

test('并发写入拒绝覆盖，回读后只能得到一份完整内容',async ()=>{
  const dir=await mkdtemp(join(tmpdir(),'notice-test-'));
  try {
    const dest=join(dir,'notice.json');
    const writes=await Promise.allSettled([publishJson(dest,{rule:'甲'}),publishJson(dest,{rule:'乙'})]);
    assert.equal(writes.filter(result=>result.status==='fulfilled').length,1);
    const rejected=writes.find(result=>result.status==='rejected');
    assert.match(String(rejected?.reason),/已有内容不同/);
    const winner=await readJson(dest);
    assert.ok(['甲','乙'].includes((winner as {rule:string}).rule));
    const reused=await publishJson(dest,winner);
    assert.equal(reused.created,false);
    assert.deepEqual(await readdir(dir),['notice.json']);
  } finally {
    await rm(dir,{recursive:true});
  }
});

test('损坏的 UTF-8 与非普通文件有明确原因',async ()=>{
  const dir=await mkdtemp(join(tmpdir(),'notice-read-'));
  try {
    const target=join(dir,'bad.json');
    await writeFile(target,Buffer.from([0x7b,0xff,0x7d]));
    await assert.rejects(()=>readJson(target),/UTF-8 JSON/);
    await assert.rejects(()=>readJson(dir),/普通文件/);
  } finally {
    await rm(dir,{recursive:true});
  }
});
