import {Places} from '../core/corpus.js';
import {array,key,lex,need,numeric,parseDate,props,readEnum,string,unique} from '../core/value.js';
import type {Clause,Document,Fact,Finding,Snapshot,Span} from '../model.js';
import {clauses,folded} from '../text/clauses.js';

interface SearchInput {
  terms:string[];
  area:string|null;
  kind:Document['kind']|null;
  before:string|null;
  eligibleOnly:boolean;
  evidenceRequired:boolean;
  maximum:number;
}
interface TextHit {
  term:string;
  span:Span;
}
interface SourceRow {
  document:Document;
  clause:Clause;
  facts:Fact[];
  issues:Finding[];
}
interface Ranked {
  row:SourceRow;
  hits:TextHit[];
  terms:number;
  approved:number;
  distance:number;
  width:number;
}

function input(raw:unknown,places:Places):SearchInput {
  const values=props(raw,['terms'],['area','kind','before','eligibleOnly','evidenceRequired','maximum']);
  const terms=unique(array(values.terms,1,10,t=>folded(string(t,'搜索短语',50)).trim().toLowerCase()),v=>v);
  const area=values.area===undefined?null:key(values.area,'地区编号');
  need(!area||places.has(area),'search-place','查询的地区未登记');
  const kind=values.kind===undefined?null:readEnum(values.kind,['notice','consultation','context'],'来源类型');
  const before=values.before===undefined?null:parseDate(values.before);
  need(values.eligibleOnly===undefined||typeof values.eligibleOnly==='boolean','search-eligible','核对筛选须为布尔值');
  need(values.evidenceRequired===undefined||typeof values.evidenceRequired==='boolean','search-evidence','证据筛选须为布尔值');
  return {
    terms,area,kind,before,eligibleOnly:values.eligibleOnly===true,evidenceRequired:values.evidenceRequired===true,
    maximum:numeric(values.maximum??25,1,100,'结果数')
  };
}
function mappedLower(text:string){
  const starts:number[]=[];
  const ends:number[]=[];
  const lower:string[]=[];
  for (let i=0;i<text.length;){
    const point=String.fromCodePoint(text.codePointAt(i)!);
    const part=folded(point).toLowerCase();
    for (let j=0;j<part.length;j++){
      starts.push(i);
      ends.push(i+point.length);
    }
    lower.push(part);
    i+=point.length;
  }
  return {lower:lower.join(''),starts,ends};
}

function occurrences(part:Span,terms:string[]){
  const folded=mappedLower(part.text);
  const matches:TextHit[]=[];
  for (const term of terms){
    let offset=0;
    while (offset<folded.lower.length){
      const hit=folded.lower.indexOf(term,offset);
      if (hit<0) break;
      const left=folded.starts[hit];
      const right=folded.ends[hit+term.length-1];
      if (right>left){
        matches.push({term,span:{start:part.start+left,end:part.start+right,text:part.text.slice(left,right)}});
      }
      offset=hit+term.length;
    }
  }
  return matches.sort((a,b)=>a.span.start-b.span.start||a.span.end-b.span.end||lex(a.term,b.term));
}

function width(hits:TextHit[],required:number){
  let smallest=Infinity;
  let left=0;
  const counts=new Map<string,number>();
  const maxima:number[]=[];
  let head=0;
  for (const [right,hit] of hits.entries()){
    counts.set(hit.term,(counts.get(hit.term)??0)+1);
    while (maxima.length>head&&hits[maxima.at(-1)!].span.end<=hit.span.end) maxima.pop();
    maxima.push(right);
    while (counts.size===required&&left<=right){
      const early=hits[left++];
      const complete=hits[maxima[head]].span.end;
      if (maxima[head]<left) head++;
      smallest=Math.min(smallest,complete-early.span.start);
      const available=counts.get(early.term)!;
      if (available===1) counts.delete(early.term);
      else counts.set(early.term,available-1);
    }
  }
  return smallest;
}

function clauseKey(item:{document:string;version:number;clause:number}){
  return item.document+'@'+item.version+'/'+item.clause;
}
function groupBy<T>(items:T[],key:(v:T)=>string){
  const buckets=new Map<string,T[]>();
  for (const row of items){
    const id=key(row);
    const cell=buckets.get(id)??[];
    cell.push(row);
    buckets.set(id,cell);
  }
  return buckets;
}

function candidates(snapshot:Snapshot,filter:SearchInput){
  const facts=groupBy(snapshot.facts,clauseKey);
  const issues=groupBy(snapshot.issues,clauseKey);
  const sources=snapshot.corpus.documents.filter(doc=>(!filter.kind||doc.kind===filter.kind)&&(!filter.before||doc.published<=filter.before));
  const approved=new Set(snapshot.review.filter(row=>row.decision==='approve').map(row=>row.fact));
  return sources.flatMap(document=>clauses(document.text).flatMap(clause=>{
    const id=clauseKey({document:document.id,version:document.version,clause:clause.number});
    const row:SourceRow={document,clause,facts:facts.get(id)??[],issues:issues.get(id)??[]};
    const approval=row.facts.filter(fact=>approved.has(fact.id)).length;
    if ((filter.eligibleOnly&&!approval)||(filter.evidenceRequired&&!row.facts.length&&!row.issues.length)) return [];
    return [{row,approval}];
  }));
}

function vicinity(places:Places,filter:SearchInput,row:SourceRow){
  if (!filter.area) return 0;
  const lineage=places.chain(filter.area);
  const represented=row.facts.length?row.facts.filter(f=>!f.scope.omit.some(excluded=>lineage.includes(excluded)))
    .map(f=>f.scope.place):[row.document.area];
  return Math.min(...represented.map(region=>{
    const index=lineage.indexOf(region);
    return index<0?Infinity:index;
  }));
}

function best(a:Ranked,b:Ranked){
  return b.terms-a.terms||a.distance-b.distance||b.approved-a.approved||a.width-b.width||
    lex(b.row.document.published,a.row.document.published)||lex(a.row.document.id,b.row.document.id)||
    b.row.document.version-a.row.document.version||a.row.clause.number-b.row.clause.number;
}

export function search(snapshot:Snapshot,raw:unknown) {
  const places=new Places(snapshot.corpus.districts);
  const filter=input(raw,places);
  const ranked:Ranked[]=[];
  for (const {row,approval} of candidates(snapshot,filter)){
    const distance=vicinity(places,filter,row);
    if (!Number.isFinite(distance)) continue;
    const hits=occurrences(row.clause.range,filter.terms);
    const terms=new Set(hits.map(hit=>hit.term)).size;
    if (!terms) continue;
    ranked.push({row,hits,terms,approved:approval,distance,width:width(hits,terms)});
  }
  const results=ranked.sort(best).slice(0,filter.maximum).map(x=>({
    clause:x.row.clause.number,
    document:x.row.document.id,version:x.row.document.version,published:x.row.document.published,
    source:x.row.clause.range,hits:x.hits,matchedTerms:x.terms,approvalCount:x.approved,
    facts:x.row.facts.map(f=>f.id),findings:x.row.issues.map(issue=>issue.code)
  }));
  return {edition:snapshot.corpus.edition,fingerprint:snapshot.fingerprint,matches:ranked.length,results};
}
