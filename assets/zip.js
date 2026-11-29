'use strict';

async function openZip(buffer){
 const view=new DataView(buffer);let end=-1;
 for(let p=buffer.byteLength-22;p>=Math.max(0,buffer.byteLength-65557);p--){if(view.getUint32(p,true)===0x06054b50&&p+22+view.getUint16(p+20,true)===buffer.byteLength){end=p;break;}}
 if(end<0)throw Error('辞書のファイル形式が不正です。');
 if(view.getUint16(end+4,true)||view.getUint16(end+6,true))throw Error('分割ZIP形式には対応していません。');
 const count=view.getUint16(end+10,true),size=view.getUint32(end+12,true),offset=view.getUint32(end+16,true);
 if(count===65535||offset===0xffffffff||offset+size>end)throw Error('辞書のZIP構造を読み取れません。');
 const files=new Map();let p=offset;
 for(let i=0;i<count;i++){
  if(p+46>buffer.byteLength||view.getUint32(p,true)!==0x02014b50)throw Error('辞書のZIP索引が不正です。');
  const flags=view.getUint16(p+8,true),method=view.getUint16(p+10,true),packed=view.getUint32(p+20,true),raw=view.getUint32(p+24,true),nameLen=view.getUint16(p+28,true),extraLen=view.getUint16(p+30,true),commentLen=view.getUint16(p+32,true),local=view.getUint32(p+42,true);
  if(p+46+nameLen+extraLen+commentLen>buffer.byteLength)throw Error('辞書のZIP索引が途中で切れています。');
  const name=new TextDecoder().decode(new Uint8Array(buffer,p+46,nameLen));
  if(files.has(name))throw Error('辞書内に重複したファイルがあります。');
  files.set(name,{flags,method,packed,raw,local});p+=46+nameLen+extraLen+commentLen;
 }
 let totalRead=0;
 return {async text(name){
  const f=files.get(name);if(!f)throw Error('辞書内の必要なファイルがありません：'+name);
  if(f.flags&1)throw Error('暗号化されたZIPには対応していません。');
  if(f.raw>40*1024*1024||totalRead+f.raw>80*1024*1024)throw Error('辞書内のデータが大きすぎます。');
  const q=f.local;if(q+30>buffer.byteLength||view.getUint32(q,true)!==0x04034b50)throw Error('辞書のZIP本体が不正です。');
  const start=q+30+view.getUint16(q+26,true)+view.getUint16(q+28,true);
  if(start+f.packed>buffer.byteLength)throw Error('辞書のZIP本体が途中で切れています。');
  let bytes=new Uint8Array(buffer,start,f.packed);
  if(f.method===8){
   let ds;try{ds=new DecompressionStream('deflate-raw');}catch{throw Error('このブラウザーでは辞書を展開できません。最新のMicrosoft Edgeで開いてください。');}
   const reader=new Blob([bytes]).stream().pipeThrough(ds).getReader(),chunks=[];let length=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>f.raw||length>40*1024*1024)throw Error('辞書の展開サイズが不正です。');chunks.push(value);}}catch(e){await reader.cancel().catch(()=>{});throw e;}
   bytes=new Uint8Array(length);let n=0;for(const chunk of chunks){bytes.set(chunk,n);n+=chunk.length;}
  }else if(f.method!==0)throw Error('この辞書の圧縮方式には対応していません。');
  if(bytes.length!==f.raw)throw Error('辞書の展開結果が不正です。');totalRead+=bytes.length;
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 }};
}
