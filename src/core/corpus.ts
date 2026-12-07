import type {Corpus,Document,District} from '../model.js';
import {array,key,lex,need,numeric,parseDate,props,readEnum,string,unique} from './value.js';

function district(raw:unknown):District {
  const d=props(raw,['id','label','aliases','parent']);
  return {
    id:key(d.id,'地区编号'),
    label:string(d.label,'地区名称',40),
    aliases:unique(array(d.aliases,0,20,v=>string(v,'地区别名',40)),v=>v),
    parent:d.parent===null?null:key(d.parent,'上级地区')
  };
}

function document(raw:unknown):Document {
  const d=props(raw,['id','version','authority','kind','published','area','text']);
  return {
    id:key(d.id,'文件编号'),
    version:numeric(d.version,1,100000,'版本'),
    authority:string(d.authority,'发文者',120),
    kind:readEnum(d.kind,['notice','consultation','context'],'来源类型'),
    published:parseDate(d.published),
    area:key(d.area,'来源地区'),
    text:string(d.text,'文件原文',120000)
  };
}

export function corpus(raw:unknown):Corpus {
  const d=props(raw,['edition','districts','documents']);
  const districts=unique(array(d.districts,1,200,district),x=>x.id);
  const names=new Map<string,string>();
  const index=new Map(districts.map(r=>[r.id,r]));
  for (const row of districts) {
    for (const alias of [row.label,...row.aliases]) {
      const value=alias.normalize('NFKC');
      need(!names.has(value),'alias','地区名称或别名有歧义：'+alias);
      names.set(value,row.id);
    }
    if (row.parent!==null) need(index.has(row.parent),'parent','地区的上级不存在：'+row.id);
    const visited=new Set<string>();
    let current:District|undefined=row;
    while (current) {
      need(!visited.has(current.id),'cycle','地区关系存在循环：'+row.id);
      visited.add(current.id);
      current=current.parent===null?undefined:index.get(current.parent);
    }
  }
  const docs=unique(array(d.documents,1,150,document),v=>v.id+'@'+v.version);
  for (const doc of docs) {
    need(index.has(doc.area),'document-area','来源地区未登记：'+doc.id);
    const earlier=docs.find(x=>x.id===doc.id&&x.version<doc.version&&x.published>doc.published);
    need(!earlier,'publication-order','文件版本的发布日期顺序无效：'+doc.id);
  }
  return {edition:key(d.edition,'语料版本'),districts:districts.sort((a,b)=>lex(a.id,b.id)),
    documents:docs.sort((a,b)=>lex(a.id,b.id)||a.version-b.version)};
}

export class Places {
  readonly aliases:ReadonlyMap<string,string>;
  private readonly areas:ReadonlyMap<string,District>;
  constructor(districts:District[]){
    this.areas=new Map(districts.map(x=>[x.id,x]));
    this.aliases=new Map(districts.flatMap(t=>[t.label,...t.aliases].map(label=>[label.normalize('NFKC'),t.id])));
  }
  has(area:string){
    return this.areas.has(area);
  }
  chain(area:string){
    need(this.has(area),'area','地区不在名录：'+area);
    const result:string[]=[];
    let current=this.areas.get(area)!;
    while (current) {
      result.push(current.id);
      if (!current.parent) break;
      current=this.areas.get(current.parent)!;
    }
    return result;
  }
  within(child:string,parent:string){
    return this.chain(child).includes(parent);
  }
  children(parent:string){
    return [...this.areas.values()].filter(x=>x.parent===parent).map(x=>x.id).sort(lex);
  }
  label(area:string){
    return this.areas.get(area)?.label??area;
  }
}
