import type {Corpus,Document,Fact,Finding,ReviewItem,Snapshot,SourceRef} from '../model.js';
import {corpus as canonicalCorpus,Places} from '../core/corpus.js';
import {array,hash,key,lex,need,props,readEnum,reference,string,unique} from '../core/value.js';
import {extract} from '../extract/interpret.js';

export interface Assignment {
  fact:Fact;
  fingerprint:string;
  decision:ReviewItem|null;
  eligibility:'active'|'context-only';
}
export interface ReviewQueue {
  edition:string;
  fingerprint:string;
  approved:number;
  rejected:number;
  pending:number;
  assignments:Assignment[];
  issues:Finding[];
}

function identity(ref:{document:string;version:number}){
  return ref.document+'@'+ref.version;
}
function validRef(index:Map<string,Document>,ref:SourceRef){
  const origin=index.get(identity(ref));
  return origin!==undefined&&reference(origin.text,ref.span);
}

function canonical(raw:unknown){
  const corpus=canonicalCorpus(raw);
  const places=new Places(corpus.districts);
  const sources=new Map(corpus.documents.map(doc=>[doc.id+'@'+doc.version,doc]));
  const extractions=corpus.documents.map(doc=>extract(doc,places));
  const facts=unique(extractions.flatMap(row=>row.facts),fact=>fact.id);
  const issues=extractions.flatMap(row=>row.issues);
  for (const entry of [...facts.map(f=>({refs:f.references,id:f.id})),...issues.map(i=>({refs:i.evidence,id:i.code}))]){
    need(entry.refs.every(ref=>validRef(sources,ref)),'evidence','提取的证据坐标无法复核：'+entry.id);
  }
  return {corpus,facts,issues,fingerprint:hash({schema:1,corpus,facts,issues})};
}

export function activeFact(fact:Fact){
  return fact.modality==='active'&&fact.period!==null&&fact.references.some(ref=>ref.role==='date');
}

export function factFingerprint(base:Pick<Snapshot,'fingerprint'>,fact:Fact){
  return hash({snapshot:base.fingerprint,fact});
}

function item(raw:unknown):ReviewItem{
  const row=props(raw,['decision','fact','fingerprint','reviewer','reason']);
  const fingerprint=string(row.fingerprint,'证据指纹',64);
  need(/^[a-f0-9]{64}$/.test(fingerprint),'fingerprint','证据指纹格式无效');
  return {
    decision:readEnum(row.decision,['approve','reject'],'核对结果'),
    fact:key(row.fact,'事实编号'),
    fingerprint,
    reviewer:string(row.reviewer,'核对人',80).trim(),
    reason:string(row.reason,'核对说明',1200).trim()
  };
}

function reviews(snapshot:Pick<Snapshot,'fingerprint'|'facts'>,raw:unknown){
  const incoming=unique(array(raw,0,snapshot.facts.length,item),r=>r.fact);
  const facts=new Map(snapshot.facts.map(f=>[f.id,f]));
  for (const review of incoming){
    const fact=facts.get(review.fact);
    need(fact,'review-target','待核对事实已不存在：'+review.fact);
    need(factFingerprint(snapshot,fact)===review.fingerprint,'review-stale','事实或来源已经变化：'+review.fact);
    need(review.decision!=='approve'||activeFact(fact),'review-context','引用、草案或生效不明的事实只能留作背景：'+fact.id);
  }
  return incoming.sort((a,b)=>lex(a.fact,b.fact));
}

export function buildSnapshot(raw:unknown,initial:unknown=[]):Snapshot{
  const base=canonical(raw);
  return {schema:1,...base,review:reviews(base,initial)};
}

export function readSnapshot(raw:unknown):Snapshot{
  const fields=props(raw,['schema','corpus','fingerprint','facts','issues','review']);
  need(fields.schema===1,'schema','快照版本不受支持');
  const computed=canonical(fields.corpus);
  need(fields.fingerprint===computed.fingerprint&&hash(fields.facts)===hash(computed.facts)&&
    hash(fields.issues)===hash(computed.issues),'snapshot-integrity','快照事实、证据或指纹未能和原文重新计算的结果对应');
  return {schema:1,...computed,review:reviews(computed,fields.review)};
}

export function reviewQueue(snapshot:Snapshot):ReviewQueue {
  const byId=new Map(snapshot.review.map(r=>[r.fact,r]));
  const assignments=snapshot.facts.map(fact=>({
    fact,fingerprint:factFingerprint(snapshot,fact),
    decision:byId.get(fact.id)??null,
    eligibility:activeFact(fact)?'active' as const:'context-only' as const
  }));
  return {
    edition:snapshot.corpus.edition,
    fingerprint:snapshot.fingerprint,
    approved:snapshot.review.filter(r=>r.decision==='approve').length,
    rejected:snapshot.review.filter(r=>r.decision==='reject').length,
    pending:assignments.filter(r=>r.eligibility==='active'&&!r.decision).length,
    assignments,issues:snapshot.issues
  };
}

export function appendReviews(snapshot:Snapshot,incoming:unknown):Snapshot{
  const next=reviews(snapshot,incoming);
  const byId=new Map(snapshot.review.map(r=>[r.fact,r]));
  for (const review of next){
    const old=byId.get(review.fact);
    need(!old||hash(old)===hash(review),'review-conflict','该事实已有不同的核对记录：'+review.fact);
    byId.set(review.fact,review);
  }
  return {...snapshot,review:[...byId.values()].sort((a,b)=>lex(a.fact,b.fact))};
}

export function sources(snapshot:Snapshot,ids:string[]){
  const targets=new Set(ids);
  const facts=new Map(snapshot.facts.map(f=>[f.id,f]));
  const texts=new Map(snapshot.corpus.documents.map(doc=>[doc.id+'@'+doc.version,doc]));
  return [...targets].map(id=>{
    const fact=facts.get(id);
    need(fact,'fact','没有找到事实：'+id);
    return {
      fact,
      review:snapshot.review.find(item=>item.fact===id)??null,
      sources:[...new Set(fact.references.map(identity))].map(ref=>texts.get(ref)!)
    };
  });
}

export function previousDocuments(old:Corpus,next:Corpus){
  const older=new Map(old.documents.map(doc=>[doc.id+'@'+doc.version,doc]));
  return next.documents.map(doc=>{
    const before=older.get(doc.id+'@'+doc.version);
    return {reference:doc.id+'@'+doc.version,status:!before?'new':hash(before)===hash(doc)?'unchanged':'changed'};
  });
}
