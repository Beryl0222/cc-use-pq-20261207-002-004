import {Places} from '../core/corpus.js';
import {hash,lex,need,parseDate,props,readEnum} from '../core/value.js';
import {classes,extras,groups,type Alternatives,type Answer,type Case,type Component,type Fact,type Ranked,type Rate,type Snapshot} from '../model.js';
import {activeFact} from '../review/snapshot.js';

export interface Indexed {
  places:Places;
  facts:Map<string,Fact[]>;
  documents:Map<string,Snapshot['corpus']['documents']>;
  reviewed:Map<string,'approve'|'reject'>;
}

export function readCase(raw:unknown,places:Places):Case{
  const v=props(raw,['area','date','mode','group','basis']);
  const area=readEnum(v.area,[...places.aliases.values()],'地区编号');
  need(places.has(area),'area','未登记地区');
  return {
    area,date:parseDate(v.date),
    mode:readEnum(v.mode,['full-time','part-time'],'用工形式'),
    group:readEnum(v.group,groups,'劳动者类型'),
    basis:readEnum(v.basis,classes,'计量口径')
  };
}

function rank<F extends Fact>(a:Ranked<F>,b:Ranked<F>){
  return a.distance-b.distance||b.group-a.group||b.employment-a.employment;
}
function choose<F extends Fact>(eligible:Ranked<F>[],excluded:Alternatives<F>['excluded'],value:(f:F)=>string):Alternatives<F>{
  const sorted=[...eligible].sort((a,b)=>rank(a,b)||lex(a.fact.id,b.fact.id));
  const first=sorted[0];
  const tied=first?sorted.filter(item=>rank(first,item)===0).map(item=>item.fact):[];
  const conflicts=new Set(tied.map(value)).size>1?tied:[];
  return {
    chosen:!first||conflicts.length?null:first.fact,
    alternatives:sorted.map(row=>row.fact),
    conflicts,
    excluded:excluded.sort((a,b)=>lex(a.id,b.id))
  };
}

export function index(snapshot:Snapshot):Indexed{
  const facts=new Map<string,Fact[]>();
  const documents=new Map<string,Snapshot['corpus']['documents']>();
  for (const document of snapshot.corpus.documents){
    const versions=documents.get(document.id)??[];
    versions.push(document);
    documents.set(document.id,versions);
  }
  for (const fact of snapshot.facts){
    const rows=facts.get(fact.scope.place)??[];
    rows.push(fact);
    facts.set(fact.scope.place,rows);
  }
  return {
    places:new Places(snapshot.corpus.districts),facts,documents,
    reviewed:new Map(snapshot.review.map(r=>[r.fact,r.decision]))
  };
}

type ReviewState=Indexed['reviewed'];
type CurrentVersions=Map<string,number>;

function versions(view:Indexed,date:string):CurrentVersions{
  const latest:CurrentVersions=new Map();
  for (const [name,documents] of view.documents){
    const available=documents.filter(doc=>doc.published<=date).at(-1);
    if (available) latest.set(name,available.version);
  }
  return latest;
}

function restriction(fact:Fact,query:Case,places:Places,current:CurrentVersions,reviewed:ReviewState){
  if (!activeFact(fact)) return 'context';
  const revision=current.get(fact.document);
  if (revision===undefined) return 'unpublished-on-date';
  if (revision!==fact.version) return 'version-superseded';
  const time=fact.period!;
  if (time.from>query.date) return 'not-yet-effective';
  if (time.until&&time.until<query.date) return 'expired';
  if (fact.scope.omit.some(area=>places.within(query.area,area))) return 'area-omitted';
  if (fact.scope.group!=='general'&&fact.scope.group!==query.group) return 'worker-group';
  if (fact.scope.mode!=='all'&&fact.scope.mode!==query.mode) return 'employment';
  switch (reviewed.get(fact.id)){
    case 'approve': return null;
    case 'reject': return 'rejected';
    default: return 'pending-review';
  }
}
function tier<F extends Fact>(fact:F,distance:number):Ranked<F>{
  return {fact,distance,group:fact.scope.group==='general'?0:1,employment:fact.scope.mode==='all'?0:1};
}

export function answerFrom(view:Indexed,raw:unknown):Answer{
  const subject=readCase(raw,view.places);
  const current=versions(view,subject.date);
  const lineage=view.places.chain(subject.area);
  const candidates=classify(view,lineage,subject,current);
  return {
    subject,
    rate:choose(candidates.rates,candidates.discardedRates,f=>String(f.cents)),
    components:extras.map(component=>({
      component,
      result:choose(candidates.components.get(component)??[],candidates.discardedComponents.get(component)??[],f=>f.treatment)
    }))
  };
}

function classify(view:Indexed,lineage:string[],subject:Case,current:CurrentVersions){
  const rates:Ranked<Rate>[]=[];
  const discardedRates:Alternatives<Rate>['excluded']=[];
  const components=new Map<Component['component'],Ranked<Component>[]>();
  const discardedComponents=new Map<Component['component'],Alternatives<Component>['excluded']>();
  for (const [distance,area] of lineage.entries()){
    for (const fact of view.facts.get(area)??[]){
      if (fact.kind==='allowance-rule') continue;
      const reason=restriction(fact,subject,view.places,current,view.reviewed);
      if (fact.kind==='rate'){
        if (subject.basis!==fact.basis) continue;
        if (reason) discardedRates.push({id:fact.id,reason});
        else rates.push(tier(fact,distance));
      } else if (reason){
        const discarded=discardedComponents.get(fact.component)??[];
        discarded.push({id:fact.id,reason});
        discardedComponents.set(fact.component,discarded);
      } else {
        const matched=components.get(fact.component)??[];
        matched.push(tier(fact,distance));
        components.set(fact.component,matched);
      }
    }
  }
  return {rates,discardedRates,components,discardedComponents};
}

export function answer(snapshot:Snapshot,raw:unknown):Answer{
  return answerFrom(index(snapshot),raw);
}

export function ruling(value:Alternatives<Fact>){
  return value.conflicts.length?'conflict':value.chosen?'resolved':'missing';
}

export function rulingFingerprint(value:Alternatives<Fact>){
  const choices=value.conflicts.length?value.conflicts:value.chosen?[value.chosen]:[];
  return hash({
    status:ruling(value),
    winners:choices.map(f=>({id:f.id,source:f.document,version:f.version})),
    withheld:value.excluded.filter(x=>x.reason==='pending-review')
  });
}
