import {createHash} from 'node:crypto';
import type {Span} from '../model.js';

export class InputError extends Error {
  constructor(readonly code:string,message:string) {
    super(message);
  }
}
export function need(condition:unknown,code:string,message:string):asserts condition {
  if (!condition) throw new InputError(code,message);
}
export function props(raw:unknown,allowed:readonly string[],optional:readonly string[]=[]){
  need(raw!==null&&typeof raw==='object'&&!Array.isArray(raw),'shape','输入须为对象');
  const v=raw as Record<string,unknown>;
  for (const k of Object.keys(v)) {
    need(allowed.includes(k)||optional.includes(k),'unexpected','字段不受支持：'+k);
  }
  for (const k of allowed) {
    need(Object.hasOwn(v,k),'required','必填字段：'+k);
  }
  return v;
}
export function key(raw:unknown,label:string){
  need(typeof raw==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/.test(raw),'key','编号有误：'+label);
  return raw;
}
export function string(raw:unknown,label:string,max=200){
  need(typeof raw==='string'&&raw.trim()&&raw.length<=max,'string','内容为空或过长：'+label);
  return raw;
}
export function numeric(raw:unknown,min:number,max:number,label:string){
  need(typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>=min&&raw<=max,'number','整数越界：'+label);
  return raw;
}
export function readEnum<T extends string>(raw:unknown,choices:readonly T[],label:string):T {
  need(choices.some(v=>v===raw),'enum','未知选项：'+label);
  return raw as T;
}
export function array<T>(raw:unknown,min:number,max:number,read:(r:unknown)=>T) {
  need(Array.isArray(raw)&&raw.length>=min&&raw.length<=max,'array','集合数量不合适');
  return raw.map(read);
}
export function unique<T>(raw:T[],identify:(t:T)=>string){
  const seen=new Set<string>();
  for (const r of raw) {
    const value=identify(r);
    need(!seen.has(value),'duplicate','编号重复：'+value);
    seen.add(value);
  }
  return raw;
}
export function parseDate(raw:unknown) {
  need(typeof raw==='string'&&/^20\d\d-\d\d-\d\d$/.test(raw),'date','日期应为 YYYY-MM-DD');
  const date=new Date(raw+'T00:00:00Z');
  need(!Number.isNaN(date.valueOf())&&date.toISOString().slice(0,10)===raw,'date','日期不存在：'+raw);
  return raw;
}
export function chineseDate(raw:string){
  const match=/^(20\d\d)[年.-](\d{1,2})[月.-](\d{1,2})日?$/.exec(raw.normalize('NFKC'));
  if (!match) return null;
  try {
    return parseDate(match[1]+'-'+match[2].padStart(2,'0')+'-'+match[3].padStart(2,'0'));
  } catch {
    return null;
  }
}
export function parseMoney(raw:string){
  const fixed=raw.normalize('NFKC').replaceAll(',','');
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(fixed)) return null;
  const [whole,fraction='']=fixed.split('.');
  const amount=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  return amount>0&&amount<=10000000?amount:null;
}
export function json(value:unknown):string {
  if (Array.isArray(value)) return '['+value.map(v=>json(v)).join(',')+']';
  if (value&&typeof value==='object') {
    return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>lex(a,b))
      .map(([a,b])=>JSON.stringify(a)+':'+json(b)).join(',')+'}';
  }
  return JSON.stringify(value);
}
export const hash=(v:unknown)=>createHash('sha256').update(json(v)).digest('hex');
export const lex=(a:string,b:string)=>a<b?-1:a>b?1:0;

export function span(text:string,start:number,end:number):Span{
  need(start>=0&&end>=start&&end<=text.length,'span','原文坐标越界');
  return {start,end,text:text.slice(start,end)};
}
export function reference(text:string,piece:Span){
  return Number.isSafeInteger(piece.start)&&Number.isSafeInteger(piece.end)&&
    piece.start>=0&&piece.end>piece.start&&piece.end<=text.length&&text.slice(piece.start,piece.end)===piece.text;
}
export function inside(a:Span,b:Span){
  return a.start>=b.start&&a.end<=b.end;
}
export function matches(text:string,re:RegExp,parent:Span){
  return [...parent.text.matchAll(re)].map(m=>({
    match:m,
    span:span(text,parent.start+m.index!,parent.start+m.index!+m[0].length)
  }));
}
