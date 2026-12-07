import {array,key,lex,need,props} from '../core/value.js';
import type {Alternatives,Answer,Fact,Snapshot} from '../model.js';
import {answer,index,answerFrom,ruling} from '../resolve/decision.js';
import {factsFor} from './trace-source.js';

const reasons:Readonly<Record<string,string>>={
  context:'内容属于背景、草案或生效情况不清楚',
  'unpublished-on-date':'该日尚无公开版本',
  'version-superseded':'该日已有同来源的新版本',
  'not-yet-effective':'尚未到生效日期',
  expired:'已超过有效期末日',
  'area-omitted':'条文明确排除此下级地区',
  'worker-group':'该条只适用于其他人群',
  employment:'该条适用于不同用工形式',
  rejected:'编辑已退回该条',
  'pending-review':'尚未有编辑核对通过'
};

function annotate(snapshot:Snapshot,set:Alternatives<Fact>,lookup:ReturnType<typeof factsFor>){
  return {
    status:ruling(set),
    chosen:set.chosen?lookup(set.chosen.id):null,
    alternatives:set.alternatives.map(row=>lookup(row.id)),
    conflicts:set.conflicts.map(row=>lookup(row.id)),
    excluded:set.excluded.map(entry=>({...entry,description:reasons[entry.reason]??entry.reason,record:lookup(entry.id)})),
    edition:snapshot.corpus.edition
  };
}

function label(result:Answer){
  const {area,date,mode,group,basis}=result.subject;
  return [area,date,mode,group,basis].join('/');
}

export function trace(snapshot:Snapshot,raw:unknown){
  const decision=answer(snapshot,raw);
  const lookup=factsFor(snapshot);
  return {
    caseId:label(decision),
    subject:decision.subject,
    amount:annotate(snapshot,decision.rate,lookup),
    treatments:decision.components.map(({component,result})=>({component,result:annotate(snapshot,result,lookup)}))
  };
}

export function compareEvidence(snapshot:Snapshot,raw:unknown){
  const fields=props(raw,['left','right'],['components']);
  const view=index(snapshot);
  const left=answerFrom(view,fields.left);
  const right=answerFrom(view,fields.right);
  const keys=array(fields.components??[],0,5,v=>key(v,'待遇类型'));
  const components=left.components.map(({component,result},position)=>({
    component,left:result,right:right.components[position].result
  })).filter(entry=>!keys.length||keys.includes(entry.component));
  need(keys.every(k=>components.some(c=>c.component===k)),'trace-component','指定了未登记的待遇');
  const shared=new Set(left.rate.alternatives.map(f=>f.id));
  const lookup=factsFor(snapshot);
  const common=right.rate.alternatives.filter(f=>shared.has(f.id)).sort((a,b)=>lex(a.id,b.id));
  return {
    left:label(left),right:label(right),sameBasis:left.subject.basis===right.subject.basis,
    rate:{left:annotate(snapshot,left.rate,lookup),right:annotate(snapshot,right.rate,lookup)},
    sharedAmounts:common.map(f=>lookup(f.id)),
    components:components.map(entry=>({
      component:entry.component,left:annotate(snapshot,entry.left,lookup),right:annotate(snapshot,entry.right,lookup)
    }))
  };
}
