import type {Fact,Snapshot,SourceRef} from '../model.js';
import {array,hash,key,lex,need,props,readEnum,string,unique} from '../core/value.js';
import {activeFact,appendReviews,factFingerprint} from './snapshot.js';

export interface ManifestEntry {
  id:string;
  fingerprint:string;
  document:string;
  version:number;
  role:string;
  summary:string;
  area:string;
  source:SourceRef[];
}
export interface Manifest {
  schema:1;
  corpus:string;
  batch:string;
  entries:ManifestEntry[];
  digest:string;
}
interface ManifestSelection {
  batch:string;
  documents:string[];
  areas:string[];
  kinds:Array<Fact['kind']>;
  maximum:number;
}

function selection(raw:unknown):ManifestSelection{
  const fields=props(raw,['batch'],['documents','areas','kinds','maximum']);
  const maximum=fields.maximum??200;
  need(typeof maximum==='number'&&Number.isSafeInteger(maximum)&&maximum>=1&&maximum<=2000,'manifest-maximum','交接数量应为 1 至 2000');
  return {
    batch:key(fields.batch,'核对批次'),
    documents:unique(array(fields.documents??[],0,150,v=>key(v,'来源编号')),v=>v),
    areas:unique(array(fields.areas??[],0,200,v=>key(v,'地区编号')),v=>v),
    kinds:unique(array(fields.kinds??['rate','component','allowance-rule'],1,3,v=>readEnum(v,['rate','component','allowance-rule'],'事实类型')),v=>v),
    maximum
  };
}

function manifestEntry(snapshot:Snapshot,fact:Fact):ManifestEntry{
  const period=fact.period!;
  const scope=[fact.scope.mode,fact.scope.group].join('/');
  const label=fact.kind==='rate'?fact.basis+' '+(fact.cents/100).toFixed(2):
    fact.kind==='component'?fact.component+' '+fact.treatment:
    fact.component+' 月限'+(fact.capCents/100).toFixed(2);
  return {
    id:fact.id,fingerprint:factFingerprint(snapshot,fact),document:fact.document,version:fact.version,
    role:fact.kind,summary:[label,scope,period.from,period.until??'持续'].join(' · '),
    area:fact.scope.place,source:fact.references
  };
}
function digestOf(body:Omit<Manifest,'digest'>){
  return hash(body);
}

export function manifest(snapshot:Snapshot,raw:unknown):Manifest{
  const filter=selection(raw);
  const districts=new Set(snapshot.corpus.districts.map(d=>d.id));
  const documents=new Set(snapshot.corpus.documents.map(d=>d.id));
  need(filter.areas.every(area=>districts.has(area)),'manifest-area','交接筛选含有未登记地区');
  need(filter.documents.every(doc=>documents.has(doc)),'manifest-doc','交接筛选含有不存在的来源');
  const reviewed=new Set(snapshot.review.map(row=>row.fact));
  const fits=(fact:Fact)=>(!filter.documents.length||filter.documents.includes(fact.document))&&
    (!filter.areas.length||filter.areas.includes(fact.scope.place))&&filter.kinds.includes(fact.kind);
  const entries=snapshot.facts.filter(fact=>activeFact(fact)&&fits(fact)&&!reviewed.has(fact.id))
    .sort((a,b)=>lex(a.document,b.document)||a.version-b.version||a.clause-b.clause||lex(a.id,b.id))
    .slice(0,filter.maximum).map(fact=>manifestEntry(snapshot,fact));
  const body={schema:1 as const,corpus:snapshot.fingerprint,batch:filter.batch,entries};
  return {...body,digest:digestOf(body)};
}

function readManifest(snapshot:Snapshot,raw:unknown):Manifest {
  const fields=props(raw,['schema','corpus','batch','entries','digest']);
  need(fields.schema===1&&fields.corpus===snapshot.fingerprint,'manifest-stale','交接单版本不适用当前快照');
  const batch=key(fields.batch,'核对批次');
  const facts=new Map(snapshot.facts.map(f=>[f.id,f]));
  const entries=unique(array(fields.entries,0,2000,v=>{
    const row=props(v,['id','fingerprint','document','version','role','summary','area','source']);
    const fact=facts.get(key(row.id,'事实编号'));
    need(fact&&activeFact(fact),'manifest-fact','交接项无法与当前可核对事实对应');
    const expected=manifestEntry(snapshot,fact);
    need(hash(row)===hash(expected),'manifest-entry','交接项内容或证据已经变化：'+expected.id);
    return expected;
  }),x=>x.id);
  const body={schema:1 as const,corpus:snapshot.fingerprint,batch,entries};
  const digest=digestOf(body);
  need(fields.digest===digest,'manifest-digest','交接单摘要不一致');
  return {...body,digest};
}

export function receive(snapshot:Snapshot,list:unknown,raw:unknown){
  const sheet=readManifest(snapshot,list);
  const fields=props(raw,['batch','manifest','decisions']);
  need(fields.batch===sheet.batch&&fields.manifest===sheet.digest,'handoff-binding','核对回单和交接单不匹配');
  const entries=new Map(sheet.entries.map(row=>[row.id,row]));
  const decisions=unique(array(fields.decisions,0,sheet.entries.length,value=>{
    const row=props(value,['fact','decision','reviewer','reason']);
    const fact=key(row.fact,'核对事实');
    const target=entries.get(fact);
    need(target,'handoff-target','回单包含交接范围之外的事实：'+fact);
    return {
      fact,fingerprint:target.fingerprint,
      decision:readEnum(row.decision,['approve','reject'],'核对结论'),
      reviewer:string(row.reviewer,'核对人',80),
      reason:string(row.reason,'核对说明',1200)
    };
  }),x=>x.fact);
  const next=appendReviews(snapshot,decisions);
  const decided=new Set(decisions.map(d=>d.fact));
  return {
    snapshot:next,
    receipt:{
      batch:sheet.batch,manifest:sheet.digest,received:decisions.length,
      applied:next.review.length-snapshot.review.length,
      remaining:sheet.entries.filter(row=>!decided.has(row.id)).map(row=>row.id)
    }
  };
}
