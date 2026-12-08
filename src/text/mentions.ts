import type {Clause,Document,Mention,Span} from '../model.js';
import {chineseDate,parseMoney,span} from '../core/value.js';
import {Places} from '../core/corpus.js';
import {folded} from './clauses.js';

const lexicon:ReadonlyArray<readonly [Mention['type'],string,RegExp]>=[
  ['employment','part-time',/非全日制|小时用工/g],
  ['employment','full-time',/(?<!非)全日制/g],
  ['employment','all',/各类用工|所有用工/g],
  ['group','probation',/试用期(?:人员|职工)?/g],
  ['group','dispatch-idle',/派遣待岗(?:人员)?/g],
  ['group','older',/超龄劳动者/g],
  ['group','platform',/平台从业者/g],
  ['group','general',/一般劳动者|全体劳动者/g],
  ['treatment','excluded',/不计入|不纳入|不包含|应扣除/g],
  ['treatment','included',/(?<!不)计入|(?<!不)纳入|(?<!不)包含/g],
  ['modality','draft',/拟调整|拟将|征求意见|拟定为/g],
  ['modality','reported',/报道提到|据报道|曾提议|转述称/g],
  ['modality','historical',/原标准|原执行|此前执行|曾执行/g],
  ['modality','active',/正式施行|执行标准|调整为|定为|现发布|继续执行|开始执行/g],
  ['modality','unclear',/未获批准|尚未生效|暂不施行|不调整为|未定为|取消执行|停止执行/g],
  ['exception','omit',/不含(?=[\u3400-\u9fff])|除外|除[^。；，,]{1,24}外/g],
  ['exception','guard',/另行规定|视情况|除非|但书|参照另文|特殊情形|另有约定|仅当|符合条件者/g],
  ['relative','tier',/按[一二三四五六七八九十\d]+档|同上|同前|上浮|下调|与上年持平|分别|前述标准/g],
  ['condition','resident-night',/常驻夜班岗位|固定夜班岗位|常驻夜班(?:人员|职工)?/g],
  ['condition','temp-night',/临时顶班|临时替班|顶班(?:人员|职工)?/g],
  ['exception','temp-night',/临时顶班|临时替班/g]
];
const capCuePattern=/每(?:月|个自然月)(?=[^。；;]{0,20}(?:为限|上限|封顶|不超过|限额))|按(?:月|自然月)(?=[^。；;]{0,12}(?:限额|上限|封顶))/g;
const capAmountPattern=/(?<![\d.,+-])([+-]?(?:\d[\d,]*\d|\d)(?:\.\d+)?)(\s*)元(?![^。；;，,]{0,6}(?:\/\s*小时))(?=[^。；;]{0,16}(?:为限|上限|封顶|限额|不超过))/g;
const datePattern=/20\d\d(?:年\d{1,2}月\d{1,2}日|[.-]\d{1,2}[.-]\d{1,2})(?!\d)/g;
const amountPattern=/(?<![\d.,+-])([+-]?(?:\d[\d,]*\d|\d)(?:\.\d+)?)(\s*)(?:元(\s*\/\s*(?:月|小时))?|块钱)/g;
const words:ReadonlyArray<readonly [string,RegExp]>=[
  ['overtime',/加班(?:工资|费)|延时工资/g],
  ['night-allowance',/夜班津贴|夜间津贴/g],
  ['heat-allowance',/高温津贴|防暑津贴/g],
  ['food-lodging',/食宿补助|食宿折算|餐宿补助/g],
  ['statutory-benefit',/法定福利|法定待遇/g]
];

function matched(doc:Document,parent:Span,re:RegExp){
  return [...folded(parent.text).matchAll(re)].map(m=>({
    m,span:span(doc.text,parent.start+m.index!,parent.start+m.index!+m[0].length)
  }));
}
function overlapping(a:Span,b:Span){
  return a.start<b.end&&b.start<a.end;
}
function areaMentions(doc:Document,part:Span,places:Places){
  const body=folded(part.text);
  const labels=[...places.aliases].sort(([a],[b])=>b.length-a.length);
  const result:Mention[]=[];
  for (let i=0;i<body.length;){
    const found=labels.find(([label])=>body.startsWith(label,i));
    if (!found||found[0].normalize('NFKC').length!==found[0].length){
      i++;
      continue;
    }
    result.push({type:'area',value:found[1],span:span(doc.text,part.start+i,part.start+i+found[0].length)});
    i+=found[0].length;
  }
  return result;
}

export function mentions(doc:Document,clause:Clause,places:Places){
  const part=clause.range;
  const areas=areaMentions(doc,part,places);
  const terms:Mention[]=[];
  for (const [type,value,pattern] of lexicon){
    for (const hit of matched(doc,part,pattern)) terms.push({type,value,span:hit.span});
  }
  for (const hit of matched(doc,part,datePattern)){
    terms.push({type:'date',span:hit.span,value:chineseDate(hit.m[0])??''});
  }
  const capAmounts=matched(doc,part,capAmountPattern);
  const capSpans=capAmounts.map(hit=>hit.span);
  for (const hit of matched(doc,part,amountPattern)){
    if (capSpans.some(span=>overlapping(span,hit.span))) continue;
    const suffix=hit.m[3]?.trim();
    const basis=suffix?.endsWith('小时')?'hourly':suffix?.endsWith('月')?'monthly':'unspecified';
    const raw=hit.m[1];
    const grouping=/^\d+(?:\.\d+)?$|^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
    const cents=grouping.test(raw)?parseMoney(raw):null;
    terms.push({type:'amount',value:basis,span:hit.span,data:cents??undefined});
  }
  for (const hit of matched(doc,part,capCuePattern)){
    terms.push({type:'cap-cue',value:hit.m[0].includes('月')?'monthly':'unknown',span:hit.span});
  }
  for (const hit of capAmounts){
    const raw=hit.m[1];
    const grouping=/^\d+(?:\.\d+)?$|^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
    const cents=grouping.test(raw)?parseMoney(raw):null;
    terms.push({type:'cap-amount',value:'monthly',span:hit.span,data:cents??undefined});
  }
  return [...areas,...terms].sort((a,b)=>a.span.start-b.span.start||b.span.end-a.span.end);
}

export function components(doc:Document,part:Span){
  return words.flatMap(([value,re])=>matched(doc,part,re).map(hit=>({value,span:hit.span})))
    .sort((a,b)=>a.span.start-b.span.start);
}

export function outsideQuotes<T extends {span:Span}>(terms:T[],quotes:Span[]){
  return terms.filter(term=>!quotes.some(quote=>overlapping(term.span,quote)));
}

export function basisCue(text:string){
  const body=folded(text);
  const monthly=/月最低工资|月标准|按月|每月/.test(body);
  const hourly=/小时最低工资|小时标准|按小时|每小时/.test(body);
  return {monthly,hourly};
}

export function dateRole(doc:Document,part:Span,term:Mention){
  const before=folded(doc.text.slice(part.start,term.span.start));
  const after=folded(doc.text.slice(term.span.end,part.end));
  if (/(?:截至|有效至|有效期至|至|到)\s*$/.test(before)) return 'until';
  if (/(?:自|从|起始日期[ :]*|生效日期[ :]*)\s*$/.test(before)||/^\s*(?:起执行|起施行|起生效|起实施)/.test(after)) return 'from';
  return 'mentioned';
}
