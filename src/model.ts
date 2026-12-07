export const classes=['monthly','hourly'] as const;
export const modes=['full-time','part-time','all'] as const;
export const groups=['general','probation','dispatch-idle','older','platform'] as const;
export const extras=['overtime','night-allowance','heat-allowance','food-lodging','statutory-benefit'] as const;
export type Basis=typeof classes[number];
export type Employment=typeof modes[number];
export type WorkerGroup=typeof groups[number];
export type Extra=typeof extras[number];
export type Modality='active'|'draft'|'reported'|'historical'|'unclear';
export type Treatment='excluded'|'included';
export type IssueCode='amount-missing'|'amount-invalid'|'date-invalid'|'scope-missing'|'scope-conflict'|
  'employment-conflict'|'treatment-conflict'|'relative-tier'|'ambiguous-boundary'|'modality-conflict'|
  'unparsed-exception'|'mixed-fact'|'noncanonical-source'|'outside-version'|'tie'|'no-rule';

export interface Span {
  start:number;
  end:number;
  text:string;
}
export interface SourceRef {
  document:string;
  version:number;
  role:'scope'|'date'|'amount'|'mode'|'modality'|'treatment'|'group'|'exception'|'heading'|'clause';
  span:Span;
}

export interface District {
  id:string;
  label:string;
  aliases:string[];
  parent:string|null;
}
export interface Document {
  id:string;
  version:number;
  authority:string;
  kind:'notice'|'consultation'|'context';
  published:string;
  area:string;
  text:string;
}
export interface Corpus {
  edition:string;
  districts:District[];
  documents:Document[];
}
export interface Selector {
  place:string;
  omit:string[];
  mode:Employment;
  group:WorkerGroup;
}

export interface Clause {
  number:number;
  section:number;
  paragraph:number;
  range:Span;
  separator:string;
  heading:boolean;
}
export interface Mention {
  type:'area'|'date'|'amount'|'employment'|'group'|'treatment'|'modality'|'exception'|'relative';
  span:Span;
  value:string;
  data?:number;
}

export interface Window {
  from:string;
  until:string|null;
}
export interface SharedFact {
  id:string;
  document:string;
  version:number;
  authority:string;
  clause:number;
  modality:Modality;
  scope:Selector;
  period:Window|null;
  references:SourceRef[];
}

export interface Rate extends SharedFact {
  kind:'rate';
  basis:Basis;
  cents:number;
}
export interface Component extends SharedFact {
  kind:'component';
  component:Extra;
  treatment:Treatment;
}
export type Fact=Rate|Component;
export interface Finding {
  code:IssueCode;
  document:string;
  version:number;
  clause:number;
  explanation:string;
  evidence:SourceRef[];
  fact?:string;
}
export interface Extraction {
  source:Document;
  clauses:Clause[];
  facts:Fact[];
  issues:Finding[];
}
export interface ReviewItem {
  decision:'approve'|'reject';
  fact:string;
  fingerprint:string;
  reviewer:string;
  reason:string;
}
export interface Snapshot {
  schema:1;
  corpus:Corpus;
  fingerprint:string;
  facts:Fact[];
  issues:Finding[];
  review:ReviewItem[];
}

export interface Case {
  area:string;
  date:string;
  mode:Exclude<Employment,'all'>;
  group:WorkerGroup;
  basis:Basis;
}
export interface Ranked<F extends Fact> {
  fact:F;
  distance:number;
  group:number;
  employment:number;
}
export interface Alternatives<F extends Fact> {
  chosen:F|null;
  alternatives:F[];
  conflicts:F[];
  excluded:Array<{id:string;reason:string}>;
}
export interface Answer {
  subject:Case;
  rate:Alternatives<Rate>;
  components:Array<{
    component:Extra;
    result:Alternatives<Component>;
  }>;
}
