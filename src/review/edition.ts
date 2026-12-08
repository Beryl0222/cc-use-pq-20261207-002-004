import {hash,lex} from '../core/value.js';
import type {Document,Fact,Snapshot,SourceRef} from '../model.js';

function sourceId(document:{id:string;version:number}){
  return document.id+'@'+document.version;
}

function byId(snapshot:Snapshot){
  return new Map(snapshot.corpus.documents.map(doc=>[sourceId(doc),doc]));
}

function refMeaning(ref:SourceRef){
  return [ref.document,ref.version,ref.role,ref.span.text];
}

function signature(fact:Fact){
  const semantic=fact.kind==='rate'?{basis:fact.basis,cents:fact.cents}:
    fact.kind==='component'?{component:fact.component,treatment:fact.treatment}:
    {component:fact.component,include:fact.include,exclude:fact.exclude,capCents:fact.capCents,capBasis:fact.capBasis};
  return hash({
    document:fact.document,version:fact.version,kind:fact.kind,modality:fact.modality,scope:fact.scope,
    period:fact.period,authority:fact.authority,semantic,roles:fact.references.map(refMeaning).map(hash).sort()
  });
}

function relate(left:Fact[],right:Fact[]){
  const previous=new Map<string,Fact[]>();
  const add=(map:Map<string,Fact[]>,fact:Fact)=>{
    const identity=signature(fact);
    const group=map.get(identity)??[];
    group.push(fact);
    map.set(identity,group);
  };
  for (const fact of left) add(previous,fact);
  const current=new Map<string,Fact[]>();
  for (const fact of right) add(current,fact);
  return {previous,current};
}

function sourceChanges(original:Map<string,Document>,revised:Map<string,Document>){
  const ids=[...new Set([...original.keys(),...revised.keys()])].sort(lex);
  return ids.map(id=>{
    const before=original.get(id);
    const after=revised.get(id);
    const status=!before?'added':!after?'removed':hash(before)===hash(after)?'unchanged':'edited';
    return {id,status};
  });
}

export function editionChanges(before:Snapshot,after:Snapshot){
  const older=byId(before);
  const newer=byId(after);
  const docs=sourceChanges(older,newer);
  const {previous,current}=relate(before.facts,after.facts);
  const review=new Map(before.review.map(r=>[r.fact,r.decision]));
  const tags=[...new Set([...previous.keys(),...current.keys()])].sort(lex);
  const changed=tags.map(tag=>{
    const left=previous.get(tag)??[];
    const right=current.get(tag)??[];
    const disposition=!left.length?'new-meaning':!right.length?'removed-meaning':
      left.length!==1||right.length!==1?'ambiguous':left[0].id===right[0].id?'same-evidence':'moved-evidence';
    return {
      tag,disposition,
      previous:left.map(f=>({id:f.id,review:review.get(f.id)??null})),
      current:right.map(f=>({id:f.id,source:f.document,version:f.version}))
    };
  });
  return {left:before.fingerprint,right:after.fingerprint,documents:docs,meaning:changed};
}
