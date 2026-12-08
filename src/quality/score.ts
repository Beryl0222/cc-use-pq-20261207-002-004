import type {Component,Fact,Rate,Snapshot} from '../model.js';
import {hash,lex} from '../core/value.js';
import {activeFact} from '../review/snapshot.js';
import {contains,factLocation,intersects,locationKey,readCasebook,type ComponentLabel,type Label,type Location,type RateLabel} from './annotations.js';

interface Candidate {
  fact:Fact;
  source:Location;
}
interface Pair {
  label:string;
  fact:string;
  span:'exact'|'within';
}
interface Miss {
  label:string;
  candidates:Array<{fact:string;reason:string}>;
}
interface Unused {
  fact:string;
  source:Location;
}
interface Tally {
  labels:number;
  predictions:number;
  correct:number;
  exact:number;
  precision:number|null;
  recall:number|null;
  f1:number|null;
}

function compatible(label:Label,fact:Fact){
  if (label.place!==fact.scope.place) return 'geography';
  if (label.group!==fact.scope.group||label.mode!==fact.scope.mode) return 'audience';
  if (label.kind!==fact.kind) return 'type';
  return label.kind==='rate'?rateDifference(label,fact as Rate):componentDifference(label,fact as Component);
}
function rateDifference(label:RateLabel,fact:Rate){
  if (label.basis!==fact.basis) return 'basis';
  return label.cents===fact.cents?null:'amount';
}
function componentDifference(label:ComponentLabel,fact:Component){
  if (label.component!==fact.component) return 'component';
  return label.treatment===fact.treatment?null:'treatment';
}
function findAnchor(label:Label,fact:Fact){
  const role=fact.kind==='rate'?'amount':'treatment';
  return fact.references.some(ref=>ref.role===role&&ref.document===label.source.document&&
    ref.version===label.source.version&&ref.span.start===label.source.start&&ref.span.end===label.source.end);
}
function makeTally(labels:number,predictions:number,correct:number,exact:number):Tally{
  const precision=predictions?correct/predictions:null;
  const recall=labels?correct/labels:null;
  const f1=precision===null||recall===null?null:precision+recall?2*precision*recall/(precision+recall):0;
  return {labels,predictions,correct,exact,precision,recall,f1};
}

function assess(labels:Label[],predicted:Candidate[]){
  const used=new Set<string>();
  const matched:Pair[]=[];
  const misses:Miss[]=[];
  for (const label of labels){
    const overlap=predicted.filter(candidate=>intersects(candidate.source,label.source));
    const matching=overlap.filter(x=>!compatible(label,x.fact)&&contains(x.source,label.source));
    const sorted=matching.sort((a,b)=>Number(findAnchor(label,b.fact))-Number(findAnchor(label,a.fact))||
      a.source.end-a.source.start-(b.source.end-b.source.start)||lex(a.fact.id,b.fact.id));
    const selected=sorted.find(x=>!used.has(x.fact.id));
    if (selected){
      used.add(selected.fact.id);
      matched.push({label:label.label,fact:selected.fact.id,span:findAnchor(label,selected.fact)?'exact':'within'});
    } else {
      misses.push({label:label.label,candidates:overlap.map(x=>({
        fact:x.fact.id,reason:compatible(label,x.fact)??(used.has(x.fact.id)?'already-matched':'evidence-boundary')
      }))});
    }
  }
  const extras:Unused[]=predicted.filter(x=>!used.has(x.fact.id)).map(x=>({fact:x.fact.id,source:x.source}));
  return {matched,misses,extras,tally:makeTally(labels.length,predicted.length,matched.length,matched.filter(x=>x.span==='exact').length)};
}

export function score(snapshot:Snapshot,raw:unknown){
  const annotations=readCasebook(raw,snapshot);
  const predictions=snapshot.facts.filter(fact=>activeFact(fact)&&fact.kind!=='allowance-rule')
    .map(fact=>({fact,source:factLocation(fact)}));
  const scoped=predictions.filter(row=>annotations.examined.some(location=>contains(location,row.source)));
  const boundary=predictions.filter(row=>!scoped.includes(row)&&annotations.examined.some(location=>intersects(location,row.source)));
  const overall=assess(annotations.labels,scoped);
  return {
    edition:annotations.edition,
    snapshot:snapshot.fingerprint,
    annotations:hash(annotations),
    examined:annotations.examined.map(locationKey),
    overall,
    breakdown:{
      rate:assess(annotations.labels.filter(x=>x.kind==='rate'),scoped.filter(x=>x.fact.kind==='rate')).tally,
      component:assess(annotations.labels.filter(x=>x.kind==='component'),scoped.filter(x=>x.fact.kind==='component')).tally
    },
    overlappingBoundary:boundary.map(row=>({fact:row.fact.id,source:row.source})),
    unexamined:predictions.length-scoped.length-boundary.length
  };
}
