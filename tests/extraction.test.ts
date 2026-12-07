import test from 'node:test';
import assert from 'node:assert/strict';
import {corpus,Places} from '../src/core/corpus.js';
import {parseDate,parseMoney} from '../src/core/value.js';
import {clauses,delimiters,folded,quoted} from '../src/text/clauses.js';
import {mentions} from '../src/text/mentions.js';
import {extract,originalSentence} from '../src/extract/interpret.js';
import {inspectExtraction} from '../src/extract/diagnostic.js';
import {buildSnapshot} from '../src/review/snapshot.js';
import {header,one,demo} from './support.js';

test('日期实际存在，闰日和非法分组各自处理',()=>{
  assert.equal(parseDate('2028-02-29'),'2028-02-29');
  assert.throws(()=>parseDate('2026-02-29'),/日期不存在/);
  assert.equal(parseMoney('２，３２０．５０'),232050);
  assert.equal(parseMoney('500.001'),null);
  assert.equal(parseMoney('-20'),null);
  assert.equal(parseMoney('0'),null);
});

test('双层引语、全角小数和 UTF-16 坐标',()=>{
  const text='简报🙂说“他引用『每小时２１．５０元；仅讨论』”。\r\n执行标准调整为22.05元/小时；下一条。';
  const result=clauses(text);
  assert.equal(result.length,3);
  assert.equal(result[0].paragraph,1);
  assert.equal(result[1].paragraph,2);
  assert.equal(result[2].separator,'。');
  assert.equal(quoted(text,result[0]).length,2);
  const delimited=delimiters(text,result[0].range);
  assert.equal(delimited[0].range.text,'“他引用『每小时２１．５０元；仅讨论』”');
  assert.equal(delimited[1].range.text,'『每小时２１．５０元；仅讨论』');
  assert.equal(result[1].range.text,'执行标准调整为22.05元/小时');
  assert.equal(folded('　ＮＬＰ１２．０'),' NLP12.0');
  for (const clause of result){
    assert.equal(clause.range.text,text.slice(clause.range.start,clause.range.end));
  }
});

test('手工标注的三个标题之间不串用适用地和日期',()=>{
  const text=[
    header,
    '月最低工资调整为2,100元/月。',
    '二、泽桥区自2026年3月1日起正式施行',
    '月最低工资调整为2,220元/月。',
    '三、雾岫市政策说明',
    '小时最低工资调整为22元/小时。'
  ].join('\n');
  const snapshot=buildSnapshot(one(text));
  const [city,district]=snapshot.facts;
  assert.equal(snapshot.facts.length,2);
  assert.equal(city.scope.place,'mist');
  assert.equal(city.period?.from,'2026-02-01');
  assert.equal(district.scope.place,'lake');
  assert.equal(district.period?.from,'2026-03-01');
  assert.equal(district.references.find(ref=>ref.role==='heading')?.span.text,'二、泽桥区自2026年3月1日起正式施行');
  assert.equal(snapshot.issues.at(-1)?.code,'date-invalid');
});

test('同段明示前缀生效，下一段独立处理',()=>{
  const text='自2026年2月6日起正式施行；月最低工资调整为2200元/月。\n小时最低工资调整为22元/小时。';
  const snapshot=buildSnapshot(one(text));
  assert.equal(snapshot.facts.length,1);
  assert.equal(snapshot.facts[0].period?.from,'2026-02-06');
  assert.equal(snapshot.issues.at(-1)?.code,'date-invalid');
});

test('金额口径同句可区分，引用的单位不会补成真实口径',()=>{
  const text=header+'\n月最低工资调整为2300元/月，小时最低工资调整为24.60元/小时。\n转述称“小时标准”700元。';
  const snapshot=buildSnapshot(one(text));
  const rates=snapshot.facts.flatMap(f=>f.kind==='rate'?[[f.basis,f.cents]]:[]);
  assert.deepEqual(rates,[['monthly',230000],['hourly',2460]]);
  assert.ok(snapshot.issues.some(f=>f.code==='amount-invalid'));
});

test('较长地区全称优先，父级别名不会重复产生命中',()=>{
  const input=corpus(one(header+'\n泽桥港区月最低工资调整为2310元/月。'));
  const places=new Places(input.districts);
  const doc=input.documents[0];
  const row=clauses(doc.text)[1];
  const geography=mentions(doc,row,places).filter(term=>term.type==='area');
  assert.equal(geography.length,1);
  assert.equal(geography[0].span.text,'泽桥港区');
  assert.equal(geography[0].value,'yard');
  const fact=extract(doc,places).facts[0];
  assert.equal(fact.scope.place,'yard');
  assert.deepEqual(places.chain('yard'),['yard','lake','mist']);
});

test('未知地区、错档或坏金额有各自的可回查原因',async ()=>{
  const snapshot=await demo();
  const errors=snapshot.issues.filter(row=>row.document==='ambiguous');
  const codes=errors.map(row=>row.code);
  assert.ok(codes.includes('scope-conflict'));
  assert.ok(codes.includes('scope-missing'));
  assert.ok(codes.includes('relative-tier'));
  assert.ok(codes.includes('amount-invalid'));
  assert.ok(codes.includes('unparsed-exception'));
  assert.ok(codes.includes('mixed-fact'));
  assert.ok(codes.includes('ambiguous-boundary'));
  assert.equal(snapshot.facts.some(f=>f.document==='ambiguous'),false);
  const doc=snapshot.corpus.documents.find(d=>d.id==='ambiguous')!;
  for (const error of errors){
    assert.ok(error.evidence.length);
    for (const ref of error.evidence) assert.equal(doc.text.slice(ref.span.start,ref.span.end),ref.span.text);
  }
});

test('金额分组、负数及尾数错误不能截断成另一笔金额',()=>{
  for (const bad of ['2,17元/月','-2000元/月','2000.333元/月','0元/月','1,20,300元/月']){
    const snapshot=buildSnapshot(one(header+'\n月最低工资调整为'+bad+'。'));
    assert.equal(snapshot.facts.length,0,bad);
    assert.equal(snapshot.issues[0]?.code,'amount-invalid',bad);
  }
});

test('征求意见、媒体转述与暂停施行的数额不会冒充有效标准',async ()=>{
  const snapshot=await demo();
  const asDraft=snapshot.facts.filter(f=>f.document==='draft');
  assert.equal(asDraft.length,1);
  assert.equal(asDraft[0].modality,'draft');
  assert.ok(snapshot.issues.some(i=>i.document==='draft'&&i.code==='noncanonical-source'));
  assert.ok(snapshot.issues.some(i=>i.document==='brief'&&i.code==='noncanonical-source'));
  const inactive=buildSnapshot(one(header+'\n月最低工资暂不施行，执行标准为2490元/月。'));
  assert.equal(inactive.facts.length,0);
  assert.equal(inactive.issues[0]?.code,'modality-conflict');
});

test('明确排除只对真下级有效',()=>{
  const snapshot=buildSnapshot(one(header+'\n不含泽桥区，月最低工资调整为2100元/月。'));
  assert.deepEqual(snapshot.facts[0].scope.omit,['lake']);
  const invalid=buildSnapshot(one(header+'\n泽桥港区不含泽桥区，月最低工资调整为2500元/月。'));
  assert.equal(invalid.facts.length,0);
  assert.equal(invalid.issues[0]?.code,'scope-conflict');
});

test('待遇否定和纳入按相邻对象配对',()=>{
  const snapshot=buildSnapshot(one(header+'\n加班工资不计入；夜班津贴纳入；不计入高温津贴、食宿补助。'));
  const result=snapshot.facts.map(f=>f.kind==='component'?[f.component,f.treatment]:null);
  assert.deepEqual(result,[
    ['overtime','excluded'],['night-allowance','included'],['heat-allowance','excluded'],['food-lodging','excluded']
  ]);
  const special=buildSnapshot(one(header+'\n高温津贴不计入，仅适用于月标准。'));
  assert.equal(special.facts.length,0);
  assert.equal(special.issues[0]?.code,'unparsed-exception');
});

test('原句尾标点和诊断回查保持原样',()=>{
  const raw=one(header+'\n未登记文书中写“时薪20元/小时”  ；月最低工资调整为2120元/月。');
  const input=corpus(raw);
  const doc=input.documents[0];
  const parsed=extract(doc,new Places(input.districts));
  const source=originalSentence(parsed,2);
  assert.equal(source?.text,'未登记文书中写“时薪20元/小时”  ；');
  assert.equal(originalSentence(parsed,12),null);
  const diagnostic=inspectExtraction(input,{document:'scratch',version:1,clause:2});
  assert.equal(diagnostic.coverage.length,1);
  assert.ok(diagnostic.coverage[0].recognized.some(term=>term.type==='amount'&&term.insideQuotation));
  assert.equal(diagnostic.facts.length,0);
  assert.throws(()=>inspectExtraction(input,{document:'scratch',version:1,clause:12}),/没有此条款/);
});

test('源目录名录不接受循环、冲突别名或逆序发布',()=>{
  const loop=one(header);
  loop.districts[0].parent='yard';
  assert.throws(()=>corpus(loop),/循环/);
  const names=one(header);
  names.districts[1].aliases.push('雾岫');
  assert.throws(()=>corpus(names),/别名有歧义/);
  const dates=one(header);
  dates.documents.push({...dates.documents[0],version:2,published:'2026-01-01'});
  assert.throws(()=>corpus(dates),/发布日期顺序/);
});
