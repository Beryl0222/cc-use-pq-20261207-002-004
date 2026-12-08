import type {
  AllowanceRule,AllowanceTag,CapBucket,Component,Fact,RuleConflict,SettledLine,Settlement,
  SettlementQuery,Snapshot,SourceRef,WageLine,WageStatus
} from '../model.js';
import {array,hash,key,lex,need,numeric,parseDate,props,readEnum,unique} from '../core/value.js';
import {extras,groups} from '../model.js';
import {Places} from '../core/corpus.js';

const tags:AllowanceTag[]=['resident-night','temp-night'];

export function readSettlement(raw:unknown,places:Places):SettlementQuery{
  const v=props(raw,['area','mode','group','cycleFrom','cycleUntil','lines']);
  const area=readEnum(v.area,[...places.aliases.values()],'地区编号');
  need(places.has(area),'area','未登记地区');
  const mode=readEnum(v.mode,['full-time','part-time'],'用工形式');
  const group=readEnum(v.group,groups,'劳动者类型');
  const cycleFrom=parseDate(v.cycleFrom);
  const cycleUntil=parseDate(v.cycleUntil);
  need(cycleFrom<=cycleUntil,'cycle','结算周期结束早于起点');
  const lines=unique(array(v.lines,1,1000,(row:unknown)=>{
    const f=props(row,['id','component','tag','serviceDate','cents','order']);
    const serviceDate=parseDate(f.serviceDate);
    need(serviceDate>=cycleFrom&&serviceDate<=cycleUntil,'service-date','明细服务日不在结算周期内');
    const line:WageLine={
      id:key(f.id,'工资明细编号'),
      component:readEnum(f.component,extras,'待遇类型'),
      tag:readEnum(f.tag,tags,'补助性质'),
      serviceDate,
      cents:numeric(f.cents,1,100000000,'明细金额分值'),
      order:numeric(f.order,0,1000000,'明细原始顺序')
    };
    return line;
  }),line=>line.id);
  const orders=new Set(lines.map(line=>line.order));
  need(orders.size===lines.length,'duplicate-order','同一工资记录内的明细原始顺序不能重复');
  return {area,mode,group,cycleFrom,cycleUntil,lines};
}

interface Eligibility {
  fact:Fact;
  reason:string|null;
}

function versionPublishedAt(snapshot:Snapshot,document:string,date:string){
  const available=snapshot.corpus.documents
    .filter(doc=>doc.id===document&&doc.published<=date)
    .sort((a,b)=>a.version-b.version);
  return available.at(-1)?.version??null;
}

function eligibleAt(snapshot:Snapshot,fact:Fact,query:SettlementQuery,places:Places,lineage:string[],serviceDate:string):Eligibility{
  const version=versionPublishedAt(snapshot,fact.document,serviceDate);
  if (version===null) return {fact,reason:'unpublished-on-date'};
  if (version!==fact.version) return {fact,reason:'version-superseded'};
  if (fact.period===null) return {fact,reason:'no-effective-date'};
  if (fact.period.from>serviceDate) return {fact,reason:'not-yet-effective'};
  if (fact.period.until&&fact.period.until<serviceDate) return {fact,reason:'expired'};
  if (!lineage.includes(fact.scope.place)) return {fact,reason:'out-of-area'};
  if (fact.scope.omit.some(area=>places.within(query.area,area))) return {fact,reason:'area-omitted'};
  if (fact.scope.group!=='general'&&fact.scope.group!==query.group) return {fact,reason:'worker-group'};
  if (fact.scope.mode!=='all'&&fact.scope.mode!==query.mode) return {fact,reason:'employment'};
  const review=snapshot.review.find(r=>r.fact===fact.id);
  if (!review) return {fact,reason:'pending-review'};
  if (review.decision==='reject') return {fact,reason:'rejected'};
  return {fact,reason:null};
}

function ruleMatchesAt(rule:AllowanceRule,line:WageLine){
  if (rule.component!==line.component) return false;
  if (rule.exclude.includes(line.tag)) return false;
  return rule.include.includes(line.tag);
}

function periodKey(serviceDate:string){
  return serviceDate.slice(0,7);
}

function makeLine(line:WageLine,partial:Partial<SettledLine>):SettledLine{
  return {
    id:line.id,component:line.component,tag:line.tag,serviceDate:line.serviceDate,order:line.order,
    grossCents:line.cents,includedCents:0,overCapCents:0,excludedCents:0,unconfirmedCents:0,
    status:'unconfirmed',rule:null,capBucket:null,reasons:[],evidence:[],...partial
  };
}

function ruleEvidence(rule:AllowanceRule):SourceRef[]{
  return rule.references.filter(ref=>['condition','cap','cap-period','allowance','clause','exception'].includes(ref.role));
}

export function settle(snapshot:Snapshot,raw:unknown):Settlement{
  const places=new Places(snapshot.corpus.districts);
  const query=readSettlement(raw,places);
  const lineage=places.chain(query.area);
  const scopedFacts=snapshot.facts.filter(fact=>lineage.includes(fact.scope.place));
  const allowanceRules=scopedFacts.filter((f):f is AllowanceRule=>f.kind==='allowance-rule');
  const componentFacts=scopedFacts.filter((f):f is Component=>f.kind==='component');

  const settled:SettledLine[]=[];
  const bucketMap=new Map<string,CapBucket>();
  const conflictMap=new Map<string,RuleConflict>();

  const processingOrder=[...query.lines].sort((a,b)=>
    a.serviceDate<b.serviceDate?-1:a.serviceDate>b.serviceDate?1:a.order-b.order);
  for (const line of processingOrder){
    const matched=allowanceRules.filter(rule=>ruleMatchesAt(rule,line));
    const blocked=matched.map(rule=>({rule,state:eligibleAt(snapshot,rule,query,places,lineage,line.serviceDate)}));
    const eligibleRules=blocked.filter(entry=>entry.state.reason===null).map(entry=>entry.rule);
    const distinctCaps=new Set(eligibleRules.map(r=>r.capCents));

    if (eligibleRules.length>1&&distinctCaps.size>1){
      const entry=conflictMap.get(line.component)??{
        component:line.component,rules:[],caps:[],evidence:[],lineIds:[]
      };
      for (const rule of eligibleRules){
        if (!entry.rules.includes(rule.id)){
          entry.rules.push(rule.id);
          entry.caps.push(rule.capCents);
          entry.evidence.push(ruleEvidence(rule));
        }
      }
      if (!entry.lineIds.includes(line.id)) entry.lineIds.push(line.id);
      conflictMap.set(line.component,entry);
      settled.push(makeLine(line,{
        status:'unconfirmed',unconfirmedCents:line.cents,
        reasons:['同等待遇存在不同限额的正式条款，争议解决前不能确认，也不消耗任何限额。'],
        evidence:eligibleRules.flatMap(ruleEvidence)
      }));
      continue;
    }
    if (eligibleRules.length){
      const rule=eligibleRules.sort((a,b)=>lex(a.id,b.id))[0];
      const bucketId=[rule.id,periodKey(line.serviceDate)].join('/');
      const bucket=bucketMap.get(bucketId)??{
        rule:rule.id,component:rule.component,period:periodKey(line.serviceDate),
        capCents:rule.capCents,usedCents:0,remainingCents:rule.capCents,exhausted:false,lineIds:[]
      };
      const included=Math.min(line.cents,bucket.remainingCents);
      const over=line.cents-included;
      bucket.usedCents+=included;
      bucket.remainingCents=bucket.capCents-bucket.usedCents;
      bucket.exhausted=bucket.remainingCents===0;
      if (included>0) bucket.lineIds.push(line.id);
      bucketMap.set(bucketId,bucket);
      const status:WageStatus=over===0?'included':included===0?'over-cap':'partly-capped';
      const reasons=over===0?['符合条款条件，在当月限额内计入。']:
        included===0?['当月限额已被更早服务日的明细用完，本笔全部超限额。']:
        ['当月限额在本笔处分摊用尽，部分计入、部分超限额。'];
      settled.push(makeLine(line,{
        status,includedCents:included,overCapCents:over,rule:rule.id,capBucket:bucketId,
        reasons,evidence:ruleEvidence(rule)
      }));
      continue;
    }
    if (matched.length){
      const reasonText=blocked.map(b=>b.state.reason).find(Boolean)??'pending-review';
      const beforeEffective=blocked.every(b=>b.state.reason==='not-yet-effective'||b.state.reason==='version-superseded');
      if (beforeEffective){
        settled.push(makeLine(line,{
          status:'before-effective',excludedCents:line.cents,
          reasons:['服务日在限额条款生效（或可读版本）之前，按旧口径处理，不参与该条款当月限额累计。'],
          evidence:blocked.flatMap(b=>ruleEvidence(b.rule))
        }));
      } else {
        settled.push(makeLine(line,{
          status:'unconfirmed',unconfirmedCents:line.cents,
          reasons:['匹配到限额条款但当前不能适用：'+reasonText+'。'],
          evidence:blocked.flatMap(b=>ruleEvidence(b.rule))
        }));
      }
      continue;
    }
    const generic=componentFacts.filter(fact=>fact.component===line.component);
    const applicable:Component[]=[];
    const genericBlocked:string[]=[];
    for (const fact of generic){
      const state=eligibleAt(snapshot,fact,query,places,lineage,line.serviceDate);
      if (state.reason===null) applicable.push(fact);
      else genericBlocked.push(state.reason);
    }
    if (applicable.length){
      const fact=applicable.sort((a,b)=>lex(a.id,b.id))[0];
      if (fact.treatment==='excluded'){
        settled.push(makeLine(line,{
          status:line.tag==='temp-night'?'excluded-condition':'excluded-treatment',
          excludedCents:line.cents,
          reasons:[line.tag==='temp-night'?'临时顶班另发部分按条款例外不计入。':'正式条款明确排除该待遇，不参与限额累计。'],
          evidence:fact.references
        }));
      } else {
        settled.push(makeLine(line,{
          status:'included',includedCents:line.cents,
          reasons:['按单纯计入条款全额计入，不套用任何限额。'],
          evidence:fact.references
        }));
      }
      continue;
    }
    if (genericBlocked.includes('pending-review')){
      settled.push(makeLine(line,{
        status:'unconfirmed',unconfirmedCents:line.cents,
        reasons:['相关条款尚未按现有流程核对确认。']
      }));
      continue;
    }
    settled.push(makeLine(line,{
      status:'no-rule',unconfirmedCents:line.cents,
      reasons:['未发现适用于该待遇、人群、单位和服务日的正式条款。']
    }));
  }

  const byId=new Map(settled.map(line=>[line.id,line]));
  const outputLines=query.lines
    .map(line=>byId.get(line.id)!)
    .sort((a,b)=>a.serviceDate<b.serviceDate?-1:a.serviceDate>b.serviceDate?1:
      a.order-b.order);

  const buckets=[...bucketMap.values()].sort((a,b)=>lex(a.rule,b.rule)||lex(a.period,b.period));
  const conflicts=[...conflictMap.values()].map(entry=>({
    ...entry,
    rules:[...entry.rules].sort(lex),
    caps:entry.caps,
    evidence:entry.evidence,
    lineIds:[...entry.lineIds].sort(lex)
  })).sort((a,b)=>lex(a.component,b.component));
  const doubts=snapshot.issues
    .filter(issue=>issue.code==='cap-missing'||issue.code==='cap-basis-mismatch')
    .filter(issue=>{
      const doc=snapshot.corpus.documents.find(d=>d.id===issue.document&&d.version===issue.version);
      return doc!==undefined&&lineage.includes(doc.area);
    })
    .map(issue=>({
      code:issue.code,
      explanation:issue.explanation,
      lineIds:[] as string[],
      evidence:issue.evidence
    }));

  const totals=outputLines.reduce((sum,line)=>({
    includedCents:sum.includedCents+line.includedCents,
    overCapCents:sum.overCapCents+line.overCapCents,
    excludedCents:sum.excludedCents+line.excludedCents,
    unconfirmedCents:sum.unconfirmedCents+line.unconfirmedCents
  }),{includedCents:0,overCapCents:0,excludedCents:0,unconfirmedCents:0});

  const unconfirmed=outputLines.some(line=>line.unconfirmedCents>0)||conflicts.length>0||doubts.length>0;
  const fingerprint=hash({
    snapshot:snapshot.fingerprint,query:{...query,lines:query.lines.map(l=>l.id).sort(lex)}
  });
  return {
    subject:{area:query.area,mode:query.mode,group:query.group,cycleFrom:query.cycleFrom,cycleUntil:query.cycleUntil},
    fingerprint,
    status:unconfirmed?'unconfirmed':'confirmed',
    lines:outputLines,
    buckets,
    conflicts,
    doubts,
    totals
  };
}
