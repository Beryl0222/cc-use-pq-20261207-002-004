import type {Snapshot} from '../model.js';
import {array,hash,key,lex,need,numeric,props,readEnum,unique} from '../core/value.js';
import {readCasebook,type Casebook} from './annotations.js';
import {score} from './score.js';

interface Policy {
  policy:string;
  minimumLabels:number;
  minimumExact:boolean;
  thresholds:Record<'overall'|'rate'|'component',{precision:number;recall:number}|null>;
}

function ratio(value:unknown){
  need(typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1,'ratio','阈值应在 0 到 1 之间');
  return value;
}
function threshold(raw:unknown){
  if (raw===null) return null;
  const fields=props(raw,['precision','recall']);
  return {precision:ratio(fields.precision),recall:ratio(fields.recall)};
}
function readPolicy(raw:unknown):Policy {
  const fields=props(raw,['policy','minimumLabels','minimumExact','overall','rate','component']);
  need(typeof fields.minimumExact==='boolean','policy-span','证据坐标检查开关应是布尔值');
  return {
    policy:key(fields.policy,'策略编号'),
    minimumLabels:numeric(fields.minimumLabels,1,5000,'至少应有多少人工标注'),
    minimumExact:fields.minimumExact,
    thresholds:{overall:threshold(fields.overall),rate:threshold(fields.rate),component:threshold(fields.component)}
  };
}

function projected(annotation:Casebook){
  return {edition:annotation.edition,examined:annotation.examined,labels:annotation.labels};
}

function evaluation(snapshot:Snapshot,casebook:Casebook,policy:Policy){
  const report=score(snapshot,projected(casebook));
  const tests={
    overall:report.overall.tally,
    rate:report.breakdown.rate,
    component:report.breakdown.component
  };
  const issues:Array<{scope:string;code:string;actual:number|null;minimum:number|null}>=[];
  if (casebook.labels.length<policy.minimumLabels){
    issues.push({scope:'overall',code:'insufficient-labels',actual:casebook.labels.length,minimum:policy.minimumLabels});
  }
  for (const [scope,target] of Object.entries(policy.thresholds)){
    if (target===null) continue;
    const test=tests[scope as keyof typeof tests];
    for (const field of ['precision','recall'] as const){
      const actual=test[field];
      if (actual===null||actual<target[field]){
        issues.push({scope,code:field,actual,minimum:target[field]});
      }
    }
  }
  if (policy.minimumExact&&report.overall.tally.correct!==report.overall.tally.exact){
    issues.push({scope:'overall',code:'nonexact-evidence',actual:report.overall.tally.exact,minimum:report.overall.tally.correct});
  }
  if (report.overlappingBoundary.length){
    issues.push({scope:'overall',code:'partial-review-boundary',actual:report.overlappingBoundary.length,minimum:0});
  }
  return {verdict:issues.length?'hold':'pass',issues,report};
}

export function assessRelease(snapshot:Snapshot,labels:unknown,policy:unknown){
  const checks=readPolicy(policy);
  const casebook=readCasebook(labels,snapshot);
  const result=evaluation(snapshot,casebook,checks);
  return {snapshot:snapshot.fingerprint,policy:checks.policy,policyDigest:hash(checks),...result};
}

function watch(raw:unknown){
  return unique(array(raw,1,100,v=>{
    const fields=props(v,['edition','label','expect']);
    return {
      edition:key(fields.edition,'语料版本'),
      label:key(fields.label,'标注编号'),
      expect:readEnum(fields.expect,['paired','exact'],'跟踪要求')
    };
  }),row=>row.edition+'@'+row.label);
}

export function regression(snapshot:Snapshot,beforeRaw:unknown,afterRaw:unknown,samples:unknown){
  const before=readCasebook(beforeRaw,snapshot);
  const after=readCasebook(afterRaw,snapshot);
  const old=score(snapshot,projected(before));
  const next=score(snapshot,projected(after));
  const recent=new Map(next.overall.matched.map(x=>[x.label,x]));
  const earlier=new Map(old.overall.matched.map(x=>[x.label,x]));
  const inventory=new Set(after.labels.map(label=>label.label));
  const tracked=watch(samples).map(row=>{
    need(row.edition===snapshot.corpus.edition,'regression-edition','跟踪项指向其他语料版本');
    const match=recent.get(row.label);
    const previous=earlier.get(row.label);
    const status=!inventory.has(row.label)?'unlabelled':!match?'unmatched':row.expect==='exact'&&match.span!=='exact'?'inexact':'pass';
    return {...row,status,prior:previous?.span??null,current:match?.span??null};
  }).sort((a,b)=>lex(a.label,b.label));
  return {
    snapshot:snapshot.fingerprint,before:old.annotations,after:next.annotations,tracked,
    oldTally:old.overall.tally,tally:next.overall.tally,
    verdict:tracked.every(x=>x.status==='pass')?'pass':'hold'
  };
}
