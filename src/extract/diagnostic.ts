import type {Corpus,Document,Extraction,Finding,Mention} from '../model.js';
import {Places} from '../core/corpus.js';
import {key,lex,need,numeric,props} from '../core/value.js';
import {delimiters,quoted} from '../text/clauses.js';
import {basisCue,mentions,outsideQuotes} from '../text/mentions.js';
import {extract,originalSentence} from './interpret.js';

function filterFinding(finding:Finding,clause:number|null){
  return clause===null||finding.clause===clause;
}

function roles(extraction:Extraction){
  const counts:{[name:string]:number}=Object.create(null);
  for (const fact of extraction.facts){
    for (const ref of fact.references){
      counts[ref.role]=(counts[ref.role]??0)+1;
    }
  }
  return Object.entries(counts).sort(([a],[b])=>lex(a,b)).map(([role,count])=>({role,count}));
}

function clausesView(doc:Document,places:Places,parsed:Extraction,only:number|null){
  return parsed.clauses.filter(clause=>only===null||clause.number===only).map(clause=>{
    const all=mentions(doc,clause,places);
    const scopes=quoted(doc.text,clause);
    const visible=new Set(outsideQuotes(all,scopes));
    const recognized=all.map((term:Mention)=>({...term,insideQuotation:!visible.has(term)}));
    return {
      clause:clause.number,section:clause.section,paragraph:clause.paragraph,heading:clause.heading,
      source:originalSentence(parsed,clause.number),basisHint:basisCue(clause.range.text),
      delimiters:delimiters(doc.text,clause.range),
      recognized,
      accepted:parsed.facts.filter(fact=>fact.clause===clause.number).map(fact=>fact.id),
      findings:parsed.issues.filter(finding=>finding.clause===clause.number).map(finding=>finding.code)
    };
  });
}

export function inspectExtraction(corpus:Corpus,raw:unknown){
  const fields=props(raw,['document','version'],['clause']);
  const id=key(fields.document,'来源编号');
  const version=numeric(fields.version,1,100000,'来源版本');
  const only=fields.clause===undefined?null:numeric(fields.clause,1,120000,'条款序号');
  const document=corpus.documents.find(doc=>doc.id===id&&doc.version===version);
  need(document,'diagnostic-source','指定原文不存在');
  const places=new Places(corpus.districts);
  const parsed=extract(document,places);
  if (only!==null) need(parsed.clauses.some(c=>c.number===only),'diagnostic-clause','指定原文没有此条款');
  return {
    source:{id,version,area:document.area,kind:document.kind},
    roleCounts:roles(parsed),
    coverage:clausesView(document,places,parsed,only),
    findings:parsed.issues.filter(finding=>filterFinding(finding,only)),
    facts:parsed.facts.filter(fact=>only===null||fact.clause===only)
  };
}
