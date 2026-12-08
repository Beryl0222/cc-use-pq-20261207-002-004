import {Places} from '../core/corpus.js';
import {hash,lex,need,parseDate,props} from '../core/value.js';
import type {Alternatives,Answer,Case,Fact,Snapshot} from '../model.js';
import {answerFrom,index,readCase,ruling} from '../resolve/decision.js';

const day=24*60*60*1000;
function following(date:string){
  return new Date(Date.parse(date)+day).toISOString().slice(0,10);
}
function previous(date:string){
  return new Date(Date.parse(date)-day).toISOString().slice(0,10);
}

type Trigger='publication'|'start'|'end'|'range';
interface ChangePoint {
  date:string;
  reasons:Array<{type:Trigger;reference:string}>;
}
interface Period {
  from:string;
  through:string;
  outcome:ReturnType<typeof summary>;
  since:ChangePoint['reasons'];
}

function candidate(fact:Fact,subject:Case,lineage:string[]){
  return lineage.includes(fact.scope.place)&&!fact.scope.omit.some(place=>lineage.includes(place))&&
    (fact.scope.mode==='all'||fact.scope.mode===subject.mode)&&
    (fact.scope.group==='general'||fact.scope.group===subject.group)&&
    fact.kind!=='allowance-rule'&&
    (fact.kind==='component'||fact.basis===subject.basis);
}

function points(snapshot:Snapshot,subject:Case,places:Places,from:string,through:string){
  const lineage=places.chain(subject.area);
  const map=new Map<string,ChangePoint>();
  const include=(date:string,type:Trigger,reference:string)=>{
    if (date<from||date>through) return;
    const event=map.get(date)??{date,reasons:[]};
    event.reasons.push({type,reference});
    map.set(date,event);
  };
  include(from,'range','');
  const actual=snapshot.facts.filter(f=>candidate(f,subject,lineage));
  const files=new Set(actual.map(f=>f.document));
  for (const document of snapshot.corpus.documents){
    if (files.has(document.id)) include(document.published,'publication',document.id+'@'+document.version);
  }
  for (const fact of actual){
    if (fact.period){
      include(fact.period.from,'start',fact.id);
      if (fact.period.until) include(following(fact.period.until),'end',fact.id);
    }
  }
  return [...map.values()].sort((a,b)=>lex(a.date,b.date));
}

function resultIdentity(result:Alternatives<Fact>){
  return {
    status:ruling(result),
    selected:result.chosen?.id??null,
    conflicts:result.conflicts.map(f=>f.id)
  };
}
function summary(result:Answer){
  return {
    amount:{...resultIdentity(result.rate),cents:result.rate.chosen?.cents??null},
    components:result.components.map(({component,result})=>({
      component,...resultIdentity(result),treatment:result.chosen?.treatment??null
    }))
  };
}

export function calendar(snapshot:Snapshot,raw:unknown){
  const fields=props(raw,['subject','from','through']);
  const subjectProps=props(fields.subject,['area','mode','group','basis']);
  const from=parseDate(fields.from);
  const through=parseDate(fields.through);
  need(from<=through,'calendar-range','观察期结束早于起点');
  const view=index(snapshot);
  const subject=readCase({...subjectProps,date:from},view.places);
  const events=points(snapshot,subject,view.places,from,through);
  const periods:Period[]=[];
  for (const [i,event] of events.entries()){
    const outcome=summary(answerFrom(view,{...subject,date:event.date}));
    const end=i+1<events.length?previous(events[i+1].date):through;
    const last=periods.at(-1);
    if (last&&hash(last.outcome)===hash(outcome)){
      last.through=end;
    } else {
      periods.push({from:event.date,through:end,outcome,since:event.reasons});
    }
  }
  return {fingerprint:snapshot.fingerprint,subject:subjectProps,from,through,events,periods};
}
