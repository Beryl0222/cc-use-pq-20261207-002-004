import type {Clause,Document,Employment,Mention,Modality,Selector,SourceRef,Window,WorkerGroup} from '../model.js';
import {Places} from '../core/corpus.js';
import {span} from '../core/value.js';
import {dateRole} from '../text/mentions.js';

export interface Context {
  place:string;
  period:Window|null;
  mode:Employment;
  group:WorkerGroup;
  modality:Modality;
  references:SourceRef[];
  invalid:boolean;
}
export interface IssueSeed {
  code:import('../model.js').IssueCode;
  explanation:string;
  refs:SourceRef[];
}
export function cite(doc:Document,role:SourceRef['role'],piece:SourceRef['span']):SourceRef {
  return {document:doc.id,version:doc.version,role,span:piece};
}
export function context(doc:Document):Context {
  const modality=doc.kind==='consultation'?'draft':doc.kind==='context'?'reported':'unclear';
  return {place:doc.area,period:null,mode:'all',group:'general',modality,references:[],invalid:false};
}
function values<T extends string>(terms:Mention[],kind:Mention['type']){
  return [...new Set(terms.filter(v=>v.type===kind).map(v=>v.value as T))];
}
function evidence(doc:Document,terms:Mention[],type:Mention['type'],role:SourceRef['role']){
  return terms.filter(t=>t.type===type).map(t=>cite(doc,role,t.span));
}
function mergeRefs(previous:SourceRef[],own:SourceRef[]) {
  const roles=new Set(own.map(ref=>ref.role));
  return [...previous.filter(r=>!roles.has(r.role)),...own];
}

function geography(doc:Document,clause:Clause,places:Places,terms:Mention[],base:Context){
  const area=terms.filter(t=>t.type==='area');
  const omit:Mention[]=[];
  const include:Mention[]=[];
  for (const term of area){
    const before=doc.text.slice(clause.range.start,term.span.start);
    const next=doc.text.slice(term.span.end,clause.range.end);
    if (/(?:除|不含)\s*$/.test(before)&&(/^\s*(?:外|除外|[，、,]|$)/.test(next)||/不含\s*$/.test(before))){
      omit.push(term);
    } else if (/^\s*除外/.test(next)){
      omit.push(term);
    } else {
      include.push(term);
    }
  }
  const included=[...new Set(include.map(r=>r.value))];
  const chosen=included.length===1?included[0]:base.place;
  const reasons:IssueSeed[]=[];
  if (included.length>1){
    reasons.push({code:'scope-conflict',explanation:'一句中同时指定多个地区，无法把事实归给唯一地区。',refs:evidence(doc,terms,'area','scope')});
  }
  if (!places.within(chosen,doc.area)){
    reasons.push({code:'scope-conflict',explanation:'所列地区超出该来源登记地区。',refs:evidence(doc,terms,'area','scope')});
  }
  if (omit.some(t=>t.value===chosen||!places.within(t.value,chosen))){
    reasons.push({code:'scope-conflict',explanation:'排除地区不是适用地区的下级。',refs:evidence(doc,terms,'area','scope')});
  }
  const text=clause.range.text;
  if (area.length===0&&/(?:地区为|适用于|执行范围为)(?:[\u3400-\u9fff]{1,8})(?:市|区|县|乡|镇)/.test(text)){
    reasons.push({code:'scope-missing',explanation:'原文写有适用地区，但地区未在名录中登记。',refs:[cite(doc,'clause',clause.range)]});
  }
  return {chosen,omit:[...new Set(omit.map(t=>t.value))],reasons};
}

function duration(doc:Document,clause:Clause,terms:Mention[],base:Context){
  const dates=terms.filter(t=>t.type==='date');
  const starts=dates.filter(t=>dateRole(doc,clause.range,t)==='from');
  const ends=dates.filter(t=>dateRole(doc,clause.range,t)==='until');
  const refs=evidence(doc,[...starts,...ends],'date','date');
  if (dates.some(d=>!d.value)||new Set(starts.map(t=>t.value)).size>1||
      new Set(ends.map(t=>t.value)).size>1){
    return {period:null,refs,error:'日期无法解析，或同一句出现多个不同的生效或结束日期。'};
  }
  const start=starts[0]?.value??base.period?.from;
  const end=ends[0]?.value??(starts.length?null:base.period?.until??null);
  if (end&&(!start||end<start)) return {period:null,refs,error:'有效期缺少起点，或结束早于起点。'};
  return {period:start?{from:start,until:end}:null,refs,error:''};
}
function status(doc:Document,terms:Mention[],base:Context){
  const statuses=values<Modality>(terms,'modality');
  if (doc.kind==='consultation') return {value:'draft' as const,conflict:false};
  if (doc.kind==='context') return {value:'reported' as const,conflict:false};
  if (statuses.length>1) return {value:'unclear' as const,conflict:true};
  return {value:statuses[0]??base.modality,conflict:false};
}

export function interpretScope(doc:Document,clause:Clause,places:Places,terms:Mention[],base:Context){
  const {chosen,omit,reasons}=geography(doc,clause,places,terms,base);
  const {period,refs:dateRefs,error}=duration(doc,clause,terms,base);
  if (error) reasons.push({code:'date-invalid',explanation:error,refs:dateRefs});
  const modes=values<Employment>(terms,'employment');
  const groups=values<WorkerGroup>(terms,'group');
  const mode=modes[0]??base.mode;
  const group=groups[0]??base.group;
  if (modes.length>1||groups.length>1){
    reasons.push({code:'employment-conflict',explanation:'多个适用人群或用工形式之间的关系无法确认。',
      refs:[...evidence(doc,terms,'employment','mode'),...evidence(doc,terms,'group','group')]});
  }
  const {value:modality,conflict}=status(doc,terms,base);
  if (conflict){
    reasons.push({code:'modality-conflict',explanation:'同一句混有性质不同的表述，无法确定其约束效力。',refs:evidence(doc,terms,'modality','modality')});
  }
  if (terms.some(t=>t.type==='exception'&&t.value==='guard')){
    reasons.push({code:'unparsed-exception',explanation:'原文含有独立条件，当前不能判断何时适用。',refs:evidence(doc,terms,'exception','exception')});
  }
  if (terms.some(t=>t.type==='exception'&&t.value==='omit')&&omit.length===0){
    reasons.push({code:'unparsed-exception',explanation:'原文有排除约定，但未能识别其完整对象。',refs:evidence(doc,terms,'exception','exception')});
  }
  const selector:Selector={place:chosen,omit,mode,group};
  const refs:SourceRef[]=[
    ...evidence(doc,terms,'area','scope'),...dateRefs,
    ...evidence(doc,terms,'employment','mode'),...evidence(doc,terms,'group','group'),
    ...evidence(doc,terms,'modality','modality'),...evidence(doc,terms,'exception','exception')
  ];
  const inherited=mergeRefs(base.references,refs);
  const next:Context={place:chosen,period,mode,group,modality,references:inherited,invalid:base.invalid||reasons.length>0};
  return {selector,next,reasons,references:inherited,period,modality,invalid:next.invalid};
}

export function headingReference(doc:Document,clause:Clause){
  return cite(doc,'heading',span(doc.text,clause.range.start,clause.range.end));
}
