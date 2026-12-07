import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {Case,Corpus,Fact,Snapshot} from '../src/model.js';
import {activeFact,appendReviews,buildSnapshot,factFingerprint} from '../src/review/snapshot.js';

export async function fixture<T=unknown>(name:string):Promise<T>{
  return JSON.parse(await readFile(resolve('fixtures',name+'.json'),'utf8')) as T;
}
export function one(text:string,override:Partial<Corpus['documents'][number]>={}):Corpus {
  return {
    edition:'scratch',
    districts:[
      {id:'mist',label:'雾岫市',aliases:['雾岫'],parent:null},
      {id:'lake',label:'泽桥区',aliases:['泽桥'],parent:'mist'},
      {id:'yard',label:'泽桥港区',aliases:['泽桥港'],parent:'lake'}
    ],
    documents:[{
      id:'scratch',version:1,area:'mist',published:'2026-01-10',authority:'样例资料',
      kind:'notice',text,...override
    }]
  };
}
export function choice(changes:Partial<Case>={}):Case {
  return {area:'mist',date:'2026-05-15',mode:'full-time',group:'general',basis:'monthly',...changes};
}
export function approval(snapshot:Snapshot,fact:Fact,changes={}){
  return {
    decision:'approve',reviewer:'值班编辑',reason:'按原文核对适用日期及地区',
    fact:fact.id,fingerprint:factFingerprint(snapshot,fact),...changes
  };
}
export function approve(snapshot:Snapshot){
  return appendReviews(snapshot,snapshot.facts.filter(activeFact).map(fact=>approval(snapshot,fact)));
}
export async function demo(){
  return buildSnapshot(await fixture('demo'));
}
export const header='一、雾岫市自2026年2月1日起正式施行';
