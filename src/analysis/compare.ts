import {array,hash,key,lex,need,props,unique} from '../core/value.js';
import {answerFrom,index,ruling,rulingFingerprint} from '../resolve/decision.js';
import type {Alternatives,Answer,Case,Fact,Snapshot} from '../model.js';

export interface LabelledCase {
  label:string;
  subject:unknown;
}
export function readCases(raw:unknown){
  return unique(array(raw,1,500,value=>{
    const fields=props(value,['label','subject']);
    return {label:key(fields.label,'案例编号'),subject:fields.subject};
  }),x=>x.label);
}

function publicValue(fact:Fact){
  return fact.kind==='rate'?fact.cents:fact.kind==='component'?fact.treatment:fact.capCents;
}
function values(result:Alternatives<Fact>){
  return [...new Set((result.conflicts.length?result.conflicts:result.chosen?[result.chosen]:[])
    .map(publicValue))].sort();
}

function compareAlternatives(before:Alternatives<Fact>,after:Alternatives<Fact>){
  const beforeStatus=ruling(before);
  const afterStatus=ruling(after);
  const valueChanged=hash(values(before))!==hash(values(after));
  const evidenceChanged=rulingFingerprint(before)!==rulingFingerprint(after);
  const statusChanged=beforeStatus!==afterStatus;
  return {beforeStatus,afterStatus,valueChanged,evidenceChanged,statusChanged};
}

function impact(before:Answer,after:Answer){
  const rate=compareAlternatives(before.rate,after.rate);
  const components=before.components.map(({component,result},i)=>({
    component,...compareAlternatives(result,after.components[i].result)
  }));
  const changed=[rate,...components].some(row=>row.valueChanged||row.evidenceChanged||row.statusChanged);
  return {changed,rate,components};
}

export function compare(old:Snapshot,next:Snapshot,raw:unknown) {
  const cases=readCases(raw);
  const before=index(old);
  const after=index(next);
  const rows=cases.map(({label,subject})=>{
    const previous=answerFrom(before,subject);
    const current=answerFrom(after,subject);
    return {label,subject:previous.subject,previous,current,impact:impact(previous,current)};
  });
  return {
    left:old.fingerprint,right:next.fingerprint,total:rows.length,
    changed:rows.filter(row=>row.impact.changed).length,rows
  };
}

export interface QueryRecord {
  label:string;
  answer:Answer;
}

export function analyze(snapshot:Snapshot,raw:unknown){
  const view=index(snapshot);
  const queries=readCases(raw).map(({label,subject})=>({label,answer:answerFrom(view,subject)}));
  const groups=new Map<string,{subject:Case;results:QueryRecord[]}>();
  for (const row of queries){
    const subject=row.answer.subject;
    const id=[subject.area,subject.basis,subject.mode,subject.group].join('/');
    const group=groups.get(id)??{subject,results:[]};
    group.results.push(row);
    groups.set(id,group);
  }
  return {
    fingerprint:snapshot.fingerprint,
    count:queries.length,
    groups:[...groups.entries()].sort(([a],[b])=>lex(a,b)).map(([id,group])=>({
      id,
      area:group.subject.area,
      basis:group.subject.basis,
      mode:group.subject.mode,
      worker:group.subject.group,
      statuses:statusCounts(group.results),
      checkpoints:[...group.results].sort((a,b)=>lex(a.answer.subject.date,b.answer.subject.date)||lex(a.label,b.label))
    }))
  };
}
function statusCounts(rows:QueryRecord[]){
  const summary={resolved:0,missing:0,conflict:0};
  for (const row of rows) summary[ruling(row.answer.rate)]++;
  return summary;
}

export function caseImpact(left:Snapshot,right:Snapshot,raw:unknown){
  need(left.fingerprint!==''&&right.fingerprint!=='','compare','比较需要完整快照');
  const previous=answerFrom(index(left),raw);
  const current=answerFrom(index(right),raw);
  return {previous,current,impact:impact(previous,current)};
}
