import type {Snapshot,SourceRef} from '../model.js';
import {need} from '../core/value.js';

export function factsFor(snapshot:Snapshot){
  const facts=new Map(snapshot.facts.map(f=>[f.id,f]));
  const docs=new Map(snapshot.corpus.documents.map(d=>[d.id+'@'+d.version,d]));
  const approved=new Map(snapshot.review.map(r=>[r.fact,r]));
  function cite(ref:SourceRef){
    const document=docs.get(ref.document+'@'+ref.version)!;
    return {
      role:ref.role,span:ref.span,document:document.id,version:document.version,
      authority:document.authority,kind:document.kind,published:document.published
    };
  }
  return (id:string)=>{
    const fact=facts.get(id);
    need(fact,'trace-id','证据没有对应事实：'+id);
    return {
      id,area:fact.scope.place,omit:fact.scope.omit,group:fact.scope.group,mode:fact.scope.mode,
      period:fact.period,modality:fact.modality,
      semantic:fact.kind==='rate'?{basis:fact.basis,cents:fact.cents}:
        fact.kind==='component'?{component:fact.component,treatment:fact.treatment}:
        {component:fact.component,include:fact.include,exclude:fact.exclude,capCents:fact.capCents,capBasis:fact.capBasis},
      review:approved.get(id)??null,evidence:fact.references.map(cite)
    };
  };
}
