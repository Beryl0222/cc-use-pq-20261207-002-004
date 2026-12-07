import {array,key,lex,need,numeric,props,readEnum,string,unique} from '../core/value.js';
import {classes,extras,groups,modes,type Basis,type Employment,type Extra,type Fact,type Snapshot,type Treatment,type WorkerGroup} from '../model.js';
import {Places} from '../core/corpus.js';

export interface Location {
  document:string;
  version:number;
  start:number;
  end:number;
  text:string;
}
export interface LabelBase {
  label:string;
  source:Location;
  place:string;
  mode:Employment;
  group:WorkerGroup;
}
export interface RateLabel extends LabelBase {
  kind:'rate';
  basis:Basis;
  cents:number;
}
export interface ComponentLabel extends LabelBase {
  kind:'component';
  component:Extra;
  treatment:Treatment;
}
export type Label=RateLabel|ComponentLabel;
export interface Casebook {
  edition:string;
  descriptions:Record<string,string>;
  examined:Location[];
  labels:Label[];
}

function location(raw:unknown,snapshot:Snapshot):Location{
  const f=props(raw,['document','version','start','end','text']);
  const document=key(f.document,'原文编号');
  const version=numeric(f.version,1,100000,'原文版本');
  const origin=snapshot.corpus.documents.find(x=>x.id===document&&x.version===version);
  need(origin,'label-source','测例原文不存在：'+document+'@'+version);
  const start=numeric(f.start,0,origin.text.length-1,'起始位置');
  const end=numeric(f.end,start+1,origin.text.length,'结束位置');
  const text=string(f.text,'标注的原文',120000);
  need(origin.text.slice(start,end)===text,'label-span','测例的文本与原文位置不符');
  return {document,version,start,end,text};
}

function readLabel(raw:unknown,snapshot:Snapshot,places:Places):Label{
  const base=props(raw,['label','source','kind','place','mode','group'],['basis','cents','component','treatment']);
  const label=key(base.label,'标注编号');
  const source=location(base.source,snapshot);
  const place=key(base.place,'所属地区');
  need(places.has(place),'label-scope','标注地区未登记：'+place);
  const mode=readEnum(base.mode,modes,'用工方式');
  const group=readEnum(base.group,groups,'人群类型');
  const kind=readEnum(base.kind,['rate','component'],'标注类型');
  if (kind==='rate'){
    need(!Object.hasOwn(base,'component')&&!Object.hasOwn(base,'treatment'),'label-fields','金额标注只记录计量方式与分值');
    return {label,source,place,mode,group,kind,
      basis:readEnum(base.basis,classes,'金额口径'),
      cents:numeric(base.cents,1,10000000,'金额分值')};
  }
  need(!Object.hasOwn(base,'basis')&&!Object.hasOwn(base,'cents'),'label-fields','计入规则标注只记录待遇和判断');
  return {label,source,place,mode,group,kind,
    component:readEnum(base.component,extras,'待遇类型'),
    treatment:readEnum(base.treatment,['included','excluded'],'计入规则')};
}

export function intersects(a:Location,b:Location){
  return a.document===b.document&&a.version===b.version&&a.start<b.end&&b.start<a.end;
}
export function contains(a:Location,b:Location){
  return a.document===b.document&&a.version===b.version&&a.start<=b.start&&a.end>=b.end;
}
export function locationKey(location:Location){
  return [location.document,location.version,location.start,location.end].join(':');
}

export function readCasebook(raw:unknown,snapshot:Snapshot):Casebook {
  const fields=props(raw,['edition','examined','labels'],['descriptions']);
  need(fields.edition===snapshot.corpus.edition,'label-edition','标注集与语料的版本不同');
  const places=new Places(snapshot.corpus.districts);
  const examined=unique(array(fields.examined,1,500,row=>location(row,snapshot)),locationKey)
    .sort((a,b)=>lex(a.document,b.document)||a.version-b.version||a.start-b.start);
  for (let i=1;i<examined.length;i++){
    need(!intersects(examined[i-1],examined[i]),'label-overlap','已复核原文范围不能重叠');
  }
  const labels=unique(array(fields.labels,0,5000,row=>readLabel(row,snapshot,places)),x=>x.label)
    .sort((a,b)=>lex(a.label,b.label));
  const byLabel=new Set(labels.map(row=>row.label));
  for (const label of labels){
    need(examined.some(range=>contains(range,label.source)),'label-unexamined','标注不在已完整复核的范围内：'+label.label);
  }
  const descriptions:Record<string,string>=Object.create(null);
  if (fields.descriptions!==undefined){
    need(fields.descriptions&&typeof fields.descriptions==='object'&&!Array.isArray(fields.descriptions),
      'label-descriptions','标注说明必须是按编号组织的对象');
    for (const [tag,comment] of Object.entries(fields.descriptions)){
      need(byLabel.has(tag),'label-description','说明指向未知标注：'+tag);
      descriptions[tag]=string(comment,'标注说明',600);
    }
  }
  return {edition:snapshot.corpus.edition,examined,labels,descriptions};
}

export function factLocation(fact:Fact):Location{
  const own=fact.references.filter(r=>r.role==='clause').at(-1)!;
  return {document:own.document,version:own.version,...own.span};
}
