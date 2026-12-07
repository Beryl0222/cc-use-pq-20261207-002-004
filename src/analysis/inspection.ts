import type {Finding,Snapshot,SourceRef} from '../model.js';
import {hash,lex,need} from '../core/value.js';
import {reviewQueue} from '../review/snapshot.js';

interface AuditLine {
  cohort:string;
  edition:string;
  document:string;
  version:number;
  kind:string;
  publication:string;
  rows:number;
  amounts:number;
  exclusions:number;
  issues:number;
  approved:number;
  rejected:number;
  pending:number;
  reviewable:number;
}
function sourceKey(doc:{document:string;version:number}){
  return doc.document+'@'+doc.version;
}
function tieredIssues(values:Finding[]){
  const codes=new Map<Finding['code'],number>();
  for (const issue of values) codes.set(issue.code,(codes.get(issue.code)??0)+1);
  return [...codes].map(([code,total])=>({code,total})).sort((a,b)=>b.total-a.total||lex(a.code,b.code));
}
function uniqueRefs(refs:SourceRef[]){
  return [...new Map(refs.map(ref=>[hash(ref),ref])).values()];
}

export function inspection(snapshot:Snapshot) {
  const queue=reviewQueue(snapshot);
  const known=new Map<string,AuditLine>();
  for (const doc of snapshot.corpus.documents){
    known.set(sourceKey({document:doc.id,version:doc.version}),{
      cohort:doc.area,edition:snapshot.corpus.edition,document:doc.id,version:doc.version,kind:doc.kind,
      publication:doc.published,rows:0,amounts:0,exclusions:0,issues:0,
      approved:0,rejected:0,pending:0,reviewable:0
    });
  }
  for (const {fact,eligibility,decision} of queue.assignments){
    const line=known.get(sourceKey(fact))!;
    line.rows++;
    if (fact.kind==='rate') line.amounts++;
    if (fact.kind==='component'&&fact.treatment==='excluded') line.exclusions++;
    if (eligibility==='active'){
      line.reviewable++;
      if (decision?.decision==='approve') line.approved++;
      else if (decision?.decision==='reject') line.rejected++;
      else line.pending++;
    }
  }
  for (const issue of queue.issues) known.get(sourceKey(issue))!.issues++;
  const documents=[...known.values()];
  return {
    fingerprint:snapshot.fingerprint,edition:queue.edition,documents,
    counts:{approved:queue.approved,rejected:queue.rejected,pending:queue.pending},
    issueTypes:tieredIssues(queue.issues),districts:snapshot.corpus.districts.length
  };
}

export function documentDossier(snapshot:Snapshot,document:string,version:number){
  const found=snapshot.corpus.documents.find(d=>d.id===document&&d.version===version);
  need(found,'source','找不到指定的原文版本');
  const review=reviewQueue(snapshot);
  const assignments=review.assignments.filter(x=>x.fact.document===document&&x.fact.version===version);
  const issues=review.issues.filter(i=>i.document===document&&i.version===version);
  const refs=uniqueRefs([...assignments.flatMap(a=>a.fact.references),...issues.flatMap(i=>i.evidence)]);
  refs.sort((a,b)=>a.span.start-b.span.start||a.span.end-b.span.end||lex(a.role,b.role));
  return {
    fingerprint:snapshot.fingerprint,document:found,assignments,issues,
    outline:refs.map(ref=>({role:ref.role,line:lineAt(found.text,ref.span.start),span:ref.span}))
  };
}

function lineAt(text:string,offset:number){
  return text.slice(0,offset).split(/\r\n|\r|\n/).length;
}
