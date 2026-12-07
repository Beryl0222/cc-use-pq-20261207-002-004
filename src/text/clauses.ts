import type {Clause,Span} from '../model.js';
import {span} from '../core/value.js';

const closers=new Map([
  ['“','”'],['‘','’'],['「','」'],['『','』'],['《','》'],
  ['（','）'],['(',')'],['【','】'],['〔','〕'],['[',']']
]);
const innerEnds=new Set(closers.values());
const heading=/^(?:#{1,4}\s+|[一二三四五六七八九十]+[、．.]\s*|附件[一二三四五六七八九十\d]+[：:]\s*)/;
const ends=new Set(['。','！','？','；',';','!','?','.','．']);

export interface Delimited {
  range:Span;
  opening:string;
  closing:string|null;
}

export function folded(value:string){
  return value.replace(/[！-～]/g,c=>String.fromCharCode(c.charCodeAt(0)-65248)).replaceAll('　',' ');
}

function boundaries(text:string,start:number,end:number) {
  while (start<end&&/\s/.test(text[start])) start++;
  while (end>start&&/\s/.test(text[end-1])) end--;
  return [start,end] as const;
}

export function delimiters(text:string,range:Span):Delimited[]{
  const stack:Array<{opening:string;start:number}>=[];
  const result:Delimited[]=[];
  for (let i=range.start;i<range.end;i++){
    const char=text[i];
    const last=stack.at(-1);
    if (last&&closers.get(last.opening)===char){
      stack.pop();
      result.push({opening:last.opening,closing:char,range:span(text,last.start,i+1)});
    } else if (closers.has(char)){
      stack.push({opening:char,start:i});
    } else if (innerEnds.has(char)){
      result.push({opening:'',closing:char,range:span(text,i,i+1)});
    }
  }
  for (const item of stack){
    result.push({opening:item.opening,closing:null,range:span(text,item.start,range.end)});
  }
  return result.sort((a,b)=>a.range.start-b.range.start||b.range.end-a.range.end);
}

export function clauses(text:string):Clause[]{
  const result:Clause[]=[];
  let section=0;
  let paragraph=0;
  for (const row of text.matchAll(/[^\r\n]+/g)){
    const offset=row.index!;
    const [start,end]=boundaries(text,offset,offset+row[0].length);
    if (end===start) continue;
    paragraph++;
    const content=text.slice(start,end);
    if (heading.test(content)){
      section++;
      result.push({number:result.length+1,section,paragraph,range:span(text,start,end),separator:'',heading:true});
      continue;
    }
    const nested=delimiters(text,span(text,start,end));
    let cursor=start;
    const append=(boundary:number,separator:string)=>{
      const [left,right]=boundaries(text,cursor,boundary);
      if (right>left){
        result.push({number:result.length+1,section,paragraph,range:span(text,left,right),separator,heading:false});
      }
      cursor=boundary+separator.length;
    };
    let delimiterIndex=0;
    for (let i=start;i<end;i++){
      while (delimiterIndex<nested.length&&nested[delimiterIndex].range.end<=i) delimiterIndex++;
      const char=text[i];
      if (!ends.has(char)) continue;
      const enclosure=nested[delimiterIndex];
      if (enclosure&&enclosure.opening&&enclosure.range.start<i&&i<enclosure.range.end) continue;
      if ((char==='.'||char==='．')&&/[0-9０-９]/.test(text[i-1]??'')&&
        /[0-9０-９]/.test(text[i+1]??'')) continue;
      append(i,char);
    }
    append(end,'');
  }
  return result;
}

export function quoted(doc:string,clause:Clause) {
  return delimiters(doc,clause.range)
    .filter(item=>['“','‘','「','『','《'].includes(item.opening))
    .map(item=>item.range);
}

export function maskRanges(text:string,range:Span,ranges:Span[]) {
  const chars=text.slice(range.start,range.end).split('');
  for (const masked of ranges) {
    chars.fill(' ',Math.max(masked.start,range.start)-range.start,Math.min(masked.end,range.end)-range.start);
  }
  return chars.join('');
}
