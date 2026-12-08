import {buildSnapshot,readSnapshot,reviewQueue,appendReviews,sources} from './review/snapshot.js';
import {manifest,receive} from './review/handoff.js';
import {answer} from './resolve/decision.js';
import {settle} from './resolve/settlement.js';
import {analyze,compare} from './analysis/compare.js';
import {inspection,documentDossier} from './analysis/inspection.js';
import {assessRelease,regression} from './quality/gate.js';
import {search} from './analysis/search.js';
import {trace,compareEvidence} from './review/trace.js';
import {calendar} from './analysis/calendar.js';
import {inspectExtraction} from './extract/diagnostic.js';
import {editionChanges} from './review/edition.js';
import {score} from './quality/score.js';
import {array,key,numeric,props,string} from './core/value.js';

export const actions={
  extract:{files:['语料'],apply:([input]:unknown[])=>buildSnapshot(input)},
  queue:{files:['快照'],apply:([input]:unknown[])=>reviewQueue(readSnapshot(input))},
  review:{files:['快照','核对记录'],apply:([input,reviews]:unknown[])=>appendReviews(readSnapshot(input),reviews)},
  manifest:{files:['快照','交接筛选'],apply:([input,selection]:unknown[])=>manifest(readSnapshot(input),selection)},
  receive:{files:['快照','交接单','核对回单'],apply:([input,list,decisions]:unknown[])=>receive(readSnapshot(input),list,decisions)},
  check:{files:['快照','案例'],apply:([input,query]:unknown[])=>answer(readSnapshot(input),query)},
  settle:{files:['快照','结算周期'],apply:([input,query]:unknown[])=>settle(readSnapshot(input),query)},
  analyze:{files:['快照','案例组'],apply:([input,cases]:unknown[])=>analyze(readSnapshot(input),cases)},
  compare:{files:['原快照','新快照','案例组'],apply:([before,after,cases]:unknown[])=>compare(readSnapshot(before),readSnapshot(after),cases)},
  calendar:{files:['快照','观察期'],apply:([input,query]:unknown[])=>calendar(readSnapshot(input),query)},
  diagnose:{files:['快照','来源条款'],apply:([input,query]:unknown[])=>inspectExtraction(readSnapshot(input).corpus,query)},
  edition:{files:['原快照','新快照'],apply:([left,right]:unknown[])=>editionChanges(readSnapshot(left),readSnapshot(right))},
  search:{files:['快照','搜索条件'],apply:([input,query]:unknown[])=>search(readSnapshot(input),query)},
  trace:{files:['快照','案例'],apply:([input,query]:unknown[])=>trace(readSnapshot(input),query)},
  'contrast-evidence':{files:['快照','左右案例'],apply:([input,query]:unknown[])=>compareEvidence(readSnapshot(input),query)},
  inspect:{files:['快照'],apply:([input]:unknown[])=>inspection(readSnapshot(input))},
  source:{files:['快照','来源编号与版本'],apply:([input,args]:unknown[])=>{
    const f=props(args,['document','version']);
    return documentDossier(readSnapshot(input),key(f.document,'文件编号'),numeric(f.version,1,100000,'文件版本'));
  }},
  evidence:{files:['快照','事实编号列表'],apply:([input,ids]:unknown[])=>{
    return sources(readSnapshot(input),array(ids,1,500,id=>string(id,'事实编号',64)));
  }},
  score:{files:['快照','人工标注'],apply:([input,labels]:unknown[])=>score(readSnapshot(input),labels)},
  gate:{files:['快照','人工标注','核验策略'],apply:([input,labels,policy]:unknown[])=>assessRelease(readSnapshot(input),labels,policy)},
  regression:{files:['快照','原人工标注','新人工标注','关注项'],apply:([input,left,right,samples]:unknown[])=>{
    return regression(readSnapshot(input),left,right,samples);
  }}
};

export type Action=keyof typeof actions;

export function knownAction(value:string):value is Action{
  return Object.hasOwn(actions,value);
}
