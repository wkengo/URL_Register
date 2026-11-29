const ledgerSearch = (() => {
'use strict';

let dictionary=null;
let dictionaryPromise=null;
let generation=0;
let fieldCache=new Map();
const normalize=text=>String(text).normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g,ch=>String.fromCharCode(ch.charCodeAt(0)-96));
function segments(text){
 if(typeof Intl!=='undefined'&&Intl.Segmenter)return Array.from(new Intl.Segmenter('ja',{granularity:'grapheme'}).segment(text),x=>({text:x.segment,start:x.index,end:x.index+x.segment.length}));
 const result=[];let offset=0;
 for(const ch of text){
  if(/[\u3099\u309a\uff9e\uff9f]/.test(ch)&&result.length){result[result.length-1].text+=ch;result[result.length-1].end+=ch.length;}
  else result.push({text:ch,start:offset,end:offset+ch.length});
  offset+=ch.length;
 }
 return result;
}
function field(text){
 text=String(text||'');
 if(fieldCache.has(text))return fieldCache.get(text);
 let normalized='';const source=[];
 for(const part of segments(text)){
  const value=normalize(part.text);normalized+=value;
  for(let i=0;i<value.length;i++)source.push([part.start,part.end]);
 }
 const value={text,normalized,source,paths:null,generation:-1};
 fieldCache.set(text,value);return value;
}
function readingPaths(value){
 if(value.paths&&value.generation===generation)return value.paths;
 const text=value.normalized,paths=[];
 for(let start=0;start<text.length;start++){
  const edges=[{end:start+1,value:text[start]}];
  if(dictionary){
   const limit=Math.min(text.length,start+dictionary.maxLength);
   for(let end=start+1;end<=limit;end++){
    const word=text.slice(start,end);
    if(!Object.prototype.hasOwnProperty.call(dictionary.words,word))continue;
    edges.push({end,value:dictionary.words[word]});
    for(const reading of dictionary.alternatives?.[word]||[])edges.push({end,value:reading});
   }
  }
  paths.push(edges);
 }
 value.paths=paths;value.generation=generation;return paths;
}
function compactRanges(ranges){
 const unique=Array.from(new Map(ranges.map(r=>[r.join(':'),r])).values());
 // Remove containing spans in O(n log n), even for repeated one-letter queries.
 unique.sort((a,b)=>b[0]-a[0]||a[1]-b[1]);
 const minimal=[];let minEnd=Infinity;
 for(const range of unique){if(range[1]<minEnd){minimal.push(range);minEnd=range[1];}}
 minimal.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 const merged=[];
 for(const range of minimal){const last=merged[merged.length-1];if(last&&range[0]<=last[1])last[1]=Math.max(last[1],range[1]);else merged.push(range.slice());}
 return merged;
}
function matchRanges(value,term){
 const ranges=[];
 for(let p=value.normalized.indexOf(term);p>=0;p=value.normalized.indexOf(term,p+1))ranges.push([p,p+term.length]);
 if(dictionary && /[\u3041-\u3096]/u.test(term) && /\p{Script=Han}/u.test(value.normalized)){
  const paths=readingPaths(value),pending=[];
  for(let start=0;start<paths.length;start++){
   for(const edge of paths[start]){
    function extend(count,offset,sourceStart){
     const length=Math.min(edge.value.length-offset,term.length-count);
     if(!length||!edge.value.startsWith(term.slice(count,count+length),offset))return;
     if(count+length===term.length){ranges.push([sourceStart,edge.end]);return;}
     const states=pending[edge.end]||(pending[edge.end]=new Map());
     const starts=states.get(count+length)||new Set();starts.add(sourceStart);states.set(count+length,starts);
    }
    for(const [count,starts] of pending[start]||[])for(const origin of starts)extend(count,0,origin);
    for(let offset=edge.value.indexOf(term[0]);offset>=0;offset=edge.value.indexOf(term[0],offset+1))extend(0,offset,start);
   }
  }
 }
 return compactRanges(ranges.map(([a,b])=>[value.source[a][0],value.source[b-1][1]]));
}
const keys = ['title', 'comment', 'category', 'middle', 'type', 'source', 'url', 'searchWords'];

function analyze(row, terms) {
  const matches = {};
  for (const term of terms) {
    let found = false;
    for (const key of keys) {
      if (!row[key]) continue;
      const ranges = matchRanges(field(row[key]), term);
      if (!ranges.length) continue;
      found = true;
      (matches[key] ||= []).push(...ranges);
    }
    if (!found) return null;
  }
  return matches;
}

function highlight(element, text, ranges = []) {
  element.replaceChildren();
  let position = 0;
  const merged = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const previous = merged.at(-1);
    if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end);
    else merged.push([start, end]);
  }
  for (const [start, end] of merged) {
    element.append(document.createTextNode(text.slice(position, start)));
    const mark = document.createElement('mark');
    mark.className = 'searchhit';
    mark.textContent = text.slice(start, end);
    element.append(mark);
    position = end;
  }
  element.append(document.createTextNode(text.slice(position)));
}

async function loadDictionary() {
  if (dictionary) return;
  if (dictionaryPromise) return dictionaryPromise;
  dictionaryPromise = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch('assets/search/readings.zip?v=1', {signal: controller.signal});
      if (!response.ok) throw Error('辞書取得 HTTP ' + response.status);
      const archive = await openZip(await response.arrayBuffer());
      const data = JSON.parse(await archive.text('readings.json'));
      if (!data.words || !Number.isInteger(data.maxLength) || data.maxLength < 1 || data.maxLength > 100) {
        throw Error('辞書の内容が不正です。');
      }
      dictionary = data;
      generation++;
    } finally {
      clearTimeout(timer);
    }
  })();
  try {
    await dictionaryPromise;
  } finally {
    dictionaryPromise = null;
  }
}

return {
  analyze, highlight, loadDictionary,
  terms: text => normalize(text).trim().split(/\s+/u).filter(Boolean),
  resetCache: () => { fieldCache = new Map(); }
};
})();
