import type {AllowanceRule,AllowanceTag,Basis,Clause,Component,Document,Extraction,Extra,Fact,Finding,Mention,Rate,SharedFact,SourceRef,Treatment} from '../model.js';
import {Places} from '../core/corpus.js';
import {hash,lex,span} from '../core/value.js';
import {clauses,delimiters,maskRanges,quoted} from '../text/clauses.js';
import {basisCue,components,mentions,outsideQuotes} from '../text/mentions.js';
import {cite,context,headingReference,interpretScope,type Context,type IssueSeed} from './scope.js';

function factId(data:unknown) {
  return hash(data).slice(0,32);
}

function withRefs(parent:SharedFact,extra:SourceRef[]){
  const unique=new Map<string,SourceRef>();
  for (const ref of [...parent.references,...extra]){
    unique.set([ref.role,ref.span.start,ref.span.end].join(':'),ref);
  }
  return {...parent,references:[...unique.values()].sort((a,b)=>a.span.start-b.span.start||
    a.span.end-b.span.end||lex(a.role,b.role))};
}

function rateBasis(doc:Document,clause:Clause,term:Mention,precedingEnd:number):Basis|null{
  if (term.value==='hourly'||term.value==='monthly') return term.value;
  const visible=maskRanges(doc.text,clause.range,quoted(doc.text,clause));
  const preceding=visible.slice(precedingEnd-clause.range.start,term.span.start-clause.range.start);
  const cue=basisCue(preceding);
  if (cue.monthly!==cue.hourly) return cue.monthly?'monthly':'hourly';
  const whole=basisCue(visible);
  return whole.monthly===whole.hourly?null:whole.monthly?'monthly':'hourly';
}

function deriveRates(doc:Document,clause:Clause,terms:Mention[],parent:SharedFact,issues:IssueSeed[]){
  const rateTerms=terms.filter(t=>t.type==='amount');
  const relative=terms.filter(t=>t.type==='relative');
  const result:Rate[]=[];
  if (relative.length>0&&(rateTerms.length||basisCue(clause.range.text).monthly||basisCue(clause.range.text).hourly)){
    issues.push({code:'relative-tier',explanation:'数额需按列表、档次或其他文本对应，未自动归属。',
      refs:relative.map(t=>cite(doc,'amount',t.span))});
    return result;
  }
  const byBasis=new Map<Basis,Mention[]>();
  let previous=clause.range.start;
  for (const term of rateTerms){
    const basis=rateBasis(doc,clause,term,previous);
    previous=term.span.end;
    if (!basis||term.data===undefined){
      issues.push({code:'amount-invalid',explanation:'金额格式或计量口径不能唯一确认。',refs:[cite(doc,'amount',term.span)]});
      continue;
    }
    const same=byBasis.get(basis)??[];
    same.push(term);
    byBasis.set(basis,same);
  }
  for (const [basis,same] of byBasis){
    if (same.length>1){
      issues.push({code:'mixed-fact',explanation:'同一句的相同计量口径列出多个金额，无法唯一归属。',
        refs:same.map(t=>cite(doc,'amount',t.span))});
      continue;
    }
    const amount=same[0];
    const data=withRefs(parent,[cite(doc,'amount',amount.span)]);
    const fields={...data,kind:'rate' as const,basis,cents:amount.data!};
    result.push({...fields,id:factId(fields)});
  }
  if (!rateTerms.length&&parent.modality==='active'&&
      /(?:月最低工资|小时最低工资).*(?:调整为|定为)/.test(clause.range.text)){
    issues.push({code:'amount-missing',explanation:'条款宣布调整，但未识别到可核对的金额。',refs:[cite(doc,'clause',clause.range)]});
  }
  return result;
}

function deriveComponents(doc:Document,clause:Clause,terms:Mention[],parent:SharedFact,issues:IssueSeed[]){
  const named=outsideQuotes(components(doc,clause.range),quoted(doc.text,clause));
  const verbs=terms.filter(t=>t.type==='treatment');
  const byName=new Map<string,Component[]>();
  for (const item of named){
    const before=verbs.filter(v=>v.span.end<=item.span.start).at(-1);
    const after=verbs.find(v=>v.span.start>=item.span.end);
    const distance=(verb:Mention,side:'before'|'after')=>{
      const raw=side==='before'?doc.text.slice(verb.span.end,item.span.start):doc.text.slice(item.span.end,verb.span.start);
      return /[，,：:]\s*(?:但|其中|而|另|不|应)/.test(raw)?Infinity:raw.length;
    };
    const preceding=before?distance(before,'before'):Infinity;
    const following=after?distance(after,'after'):Infinity;
    const chosen=preceding<following?before:after;
    if (!chosen||(preceding===following&&before?.value!==after?.value)||Math.min(preceding,following)>25){
      if (verbs.length) issues.push({code:'treatment-conflict',explanation:'无法确认该待遇属于哪一项计入口径。',
        refs:[cite(doc,'treatment',item.span),...verbs.map(v=>cite(doc,'treatment',v.span))]});
      continue;
    }
    const data=withRefs(parent,[cite(doc,'treatment',item.span),cite(doc,'treatment',chosen.span)]);
    const fields={...data,kind:'component' as const,component:item.value as Extra,treatment:chosen.value as Treatment};
    const existing=byName.get(item.value)??[];
    existing.push({...fields,id:factId(fields)});
    byName.set(item.value,existing);
  }
  const result:Component[]=[];
  for (const list of byName.values()){
    if (new Set(list.map(item=>item.treatment)).size>1){
      issues.push({code:'treatment-conflict',explanation:'同一待遇同时被列为计入和排除。',refs:list.flatMap(item=>item.references)});
    } else {
      result.push(list[0]);
    }
  }
  return result;
}

function allowanceTags(terms:Mention[]){
  const include=new Set<AllowanceTag>();
  const exclude=new Set<AllowanceTag>();
  for (const term of terms){
    if (term.type!=='condition'&&term.type!=='exception') continue;
    const tag=term.value as AllowanceTag;
    if (tag==='temp-night'||term.type==='exception') exclude.add(tag);
    else include.add(tag);
  }
  return {include:[...include],exclude:[...exclude]};
}

function deriveAllowanceRules(doc:Document,clause:Clause,terms:Mention[],parent:SharedFact,issues:IssueSeed[]){
  const named=outsideQuotes(components(doc,clause.range),quoted(doc.text,clause));
  const capCues=terms.filter(t=>t.type==='cap-cue');
  const capAmounts=terms.filter(t=>t.type==='cap-amount');
  const conditions=terms.filter(t=>t.type==='condition');
  const exceptions=terms.filter(t=>t.type==='exception'&&t.value==='temp-night');
  if (!named.length||(!capCues.length&&!capAmounts.length&&!conditions.length)) return [];
  const result:AllowanceRule[]=[];
  const clauseRef=cite(doc,'clause',clause.range);
  for (const item of named){
    const refs:SourceRef[]=[cite(doc,'allowance',item.span)];
    const {include,exclude}=allowanceTags([...conditions,...exceptions]);
    for (const term of conditions) refs.push(cite(doc,'condition',term.span));
    for (const term of exceptions) refs.push(cite(doc,'exception',term.span));
    const within=(piece:Mention['span'])=>piece.start>=clause.range.start&&piece.end<=clause.range.end;
    const cues=capCues.filter(c=>within(c.span));
    const amounts=capAmounts.filter(c=>within(c.span));
    if (exclude.length&&!include.length&&!cues.length&&!amounts.length) continue;
    if (!cues.length&&!amounts.length){
      issues.push({code:'cap-missing',explanation:'来件写有按上限计入，但未找到限额金额或计量周期的出处。',
        refs:[...refs,clauseRef]});
      continue;
    }
    if (cues.some(c=>c.value!=='monthly')){
      issues.push({code:'cap-basis-mismatch',explanation:'限额的计量周期不能确认，按月限额不能换算成其他口径。',
        refs:[...cues.map(c=>cite(doc,'cap-period',c.span)),clauseRef]});
      continue;
    }
    if (!cues.length){
      issues.push({code:'cap-basis-mismatch',explanation:'识别到限额金额，但缺少每月等计量周期表述。',
        refs:[...amounts.map(a=>cite(doc,'cap',a.span)),clauseRef]});
      continue;
    }
    if (amounts.length>1){
      issues.push({code:'mixed-fact',explanation:'同一限额规则列出多个金额，无法唯一归属。',
        refs:amounts.map(a=>cite(doc,'cap',a.span))});
      continue;
    }
    if (!amounts.length||amounts[0].data===undefined){
      issues.push({code:'cap-missing',explanation:'限额周期已写明，但限额金额缺失或无法解析。',
        refs:[...cues.map(c=>cite(doc,'cap-period',c.span)),clauseRef]});
      continue;
    }
    for (const cue of cues) refs.push(cite(doc,'cap-period',cue.span));
    refs.push(cite(doc,'cap',amounts[0].span));
    const data=withRefs(parent,refs);
    const fields={...data,kind:'allowance-rule' as const,component:item.value as Extra,
      include,exclude,capCents:amounts[0].data!,capBasis:'monthly' as const};
    result.push({...fields,id:factId(fields)});
  }
  return result;
}

function structural(doc:Document,clause:Clause):IssueSeed[]{
  const unpaired=delimiters(doc.text,clause.range).filter(item=>!item.opening||!item.closing);
  return unpaired.length?[{
    code:'ambiguous-boundary',explanation:'引号或括号未配对，无法确认引文边界。',
    refs:unpaired.map(item=>cite(doc,'clause',item.range))
  }]:[];
}

function onlyContext(doc:Document,clause:Clause,terms:Mention[]) {
  if (terms.some(t=>t.type==='amount'||t.type==='treatment')) return false;
  const wording=doc.text.slice(clause.range.start,clause.range.end);
  return /^(?:自|从|适用范围|本节|本条|下列|执行地区|正式施行|各类用工)/.test(wording)||
    (!!terms.length&&clauses(wording).length===1&&/[:：]$/.test(wording));
}

function finding(doc:Document,clause:Clause,seed:IssueSeed):Finding{
  const evidence=seed.refs.length?seed.refs:[cite(doc,'clause',clause.range)];
  return {code:seed.code,document:doc.id,version:doc.version,clause:clause.number,explanation:seed.explanation,evidence};
}

function mergeRuleExceptions(doc:Document,rows:Clause[],rules:AllowanceRule[],extractions:Fact[],places:Places):AllowanceRule[]{
  const components=extractions.filter((f):f is Component=>f.kind==='component'&&f.treatment==='excluded');
  return rules.map(rule=>{
    const own=rows.find(c=>c.number===rule.clause);
    if (!own) return rule;
    const related=components.filter(fact=>{
      if (fact.component!==rule.component||fact.scope.place!==rule.scope.place) return false;
      const target=rows.find(c=>c.number===fact.clause);
      return target!==undefined&&target.section===own.section&&target.paragraph===own.paragraph;
    });
    const additions:SourceRef[]=[];
    const exclude=new Set(rule.exclude);
    for (const fact of related){
      const sentence=rows.find(c=>c.number===fact.clause)!;
      const cues=mentions(doc,sentence,places).filter(t=>t.type==='exception'&&t.value==='temp-night');
      if (cues.length){
        exclude.add('temp-night');
        for (const cue of cues) additions.push(cite(doc,'exception',cue.span));
      }
    }
    if (!additions.length) return rule;
    const fields:AllowanceRule={...rule,references:withRefs(rule,additions).references,exclude:[...exclude]};
    return {...fields,id:factId(fields)};
  });
}

export function extract(doc:Document,places:Places):Extraction{
  const rows=clauses(doc.text);
  const facts:Fact[]=[];
  const issues:Finding[]=[];
  let section:Context=context(doc);
  let paragraph:Context=section;
  let lastParagraph=-1;
  for (const clause of rows){
    if (clause.paragraph!==lastParagraph){
      paragraph=section;
      lastParagraph=clause.paragraph;
    }
    const quotations=quoted(doc.text,clause);
    const all=mentions(doc,clause,places);
    const visible=outsideQuotes(all,quotations);
    const base=clause.heading?context(doc):paragraph;
    const view=interpretScope(doc,clause,places,visible,base);
    const seeds=[...structural(doc,clause),...view.reasons];
    if (clause.heading){
      section={...view.next,references:[headingReference(doc,clause),...view.references],
        invalid:view.invalid||seeds.length>0};
      paragraph=section;
    } else if (onlyContext(doc,clause,visible)){
      paragraph={...view.next,invalid:view.invalid||seeds.length>0};
    } else {
      const main:SharedFact={
        id:'',document:doc.id,version:doc.version,authority:doc.authority,
        clause:clause.number,modality:view.modality,scope:view.selector,period:view.period,
        references:[...view.references,cite(doc,'clause',clause.range)]
      };
      const rates=deriveRates(doc,clause,visible,main,seeds);
      const allowanceRules=deriveAllowanceRules(doc,clause,visible,main,seeds);
      const cappedComponents=new Set(allowanceRules.map(rule=>rule.component));
      const treatments=deriveComponents(doc,clause,visible,main,seeds)
        .filter(fact=>!cappedComponents.has(fact.component));
      if (treatments.length&&/仅适用于月|仅适用于小时|仅在月标准|仅在小时标准/.test(clause.range.text)){
        seeds.push({code:'unparsed-exception',explanation:'待遇规则带有单位限定，暂不能确定其适用范围。',
          refs:[cite(doc,'exception',clause.range)]});
      }
      if (quotations.length&&all.length>visible.length){
        const clipped=quotations.map(q=>cite(doc,'clause',q));
        seeds.push({code:'noncanonical-source',explanation:'原文转引的内容单列供回查。',refs:clipped});
      }
      if ((rates.length||treatments.length||allowanceRules.length)&&main.modality==='active'&&!main.period){
        seeds.push({code:'date-invalid',explanation:'正式条款缺少明确生效日期。',refs:[cite(doc,'clause',clause.range)]});
      }
      if ((rates.length||treatments.length||allowanceRules.length)&&view.invalid&&!view.reasons.length){
        seeds.push({code:'ambiguous-boundary',explanation:'本段继承了未能确认的标题或前置条款。',refs:view.references});
      }
      if (!view.invalid&&!seeds.some(s=>s.code!=='noncanonical-source')){
        facts.push(...rates,...treatments,...allowanceRules);
      }
    }
    issues.push(...seeds.map(seed=>finding(doc,clause,seed)));
  }
  const originalRules=facts.filter((f):f is AllowanceRule=>f.kind==='allowance-rule');
  const mergedRules=mergeRuleExceptions(doc,rows,originalRules,facts,places);
  if (mergedRules.some((rule,i)=>rule.id!==originalRules[i].id)){
    const ruleIds=new Set(originalRules.map(rule=>rule.id));
    const merged=facts.filter(fact=>!ruleIds.has(fact.id));
    facts.length=0;
    facts.push(...merged,...mergedRules);
  }
  return {source:doc,clauses:rows,facts,issues};
}

export function originalSentence(extraction:Extraction,number:number){
  const clause=extraction.clauses.find(c=>c.number===number);
  if (!clause) return null;
  const text=extraction.source.text;
  let tail=clause.range.end;
  if (clause.separator){
    while (tail<text.length&&/[ \t]/.test(text[tail])) tail++;
    if (text.startsWith(clause.separator,tail)) tail+=clause.separator.length;
  }
  return span(text,clause.range.start,tail);
}
