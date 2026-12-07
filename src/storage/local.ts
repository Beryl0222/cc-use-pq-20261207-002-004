import {constants} from 'node:fs';
import {open,link,mkdir,unlink,realpath,stat} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {TextDecoder} from 'node:util';
import {InputError,need} from '../core/value.js';

const maxBytes=32*1024*1024;
const decode=new TextDecoder('utf-8',{fatal:true});

function systemCode(error:unknown) {
  return error instanceof Error&&'code' in error?error.code:undefined;
}
export async function readJson(path:string) {
  const file=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try {
    const info=await file.stat({bigint:true});
    need(info.isFile(),'not-file','输入须是普通文件');
    need(info.size>0n&&info.size<=BigInt(maxBytes),'file-size','输入文件为空或过大');
    const buffer=Buffer.alloc(Number(info.size)+1);
    let length=0;
    while (length<buffer.length){
      const step=await file.read(buffer,length,buffer.length-length,null);
      if (!step.bytesRead) break;
      length+=step.bytesRead;
    }
    const current=await file.stat({bigint:true});
    need(BigInt(length)===info.size&&info.mtimeNs===current.mtimeNs&&info.ctimeNs===current.ctimeNs,
      'file-changed','读取时文件内容变化，请重试');
    try {
      return JSON.parse(decode.decode(buffer.subarray(0,length))) as unknown;
    } catch {
      throw new InputError('invalid-json','文件无法按 UTF-8 JSON 解析：'+basename(path));
    }
  } finally {
    await file.close();
  }
}

async function writeTemp(path:string,body:string) {
  const file=await open(path,'wx',0o600);
  try {
    await file.writeFile(body,'utf8');
    await file.sync();
  } finally {
    await file.close();
  }
}
async function sameJson(path:string,body:string){
  const entry=await stat(path);
  if (!entry.isFile()||entry.size!==Buffer.byteLength(body,'utf8')) return false;
  const file=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try {
    const old=await file.readFile();
    return old.equals(Buffer.from(body));
  } finally {
    await file.close();
  }
}

export async function publishJson(path:string,value:unknown){
  const dest=resolve(path);
  const parent=dirname(dest);
  await mkdir(parent,{recursive:true,mode:0o700});
  const folder=await realpath(parent);
  const final=resolve(folder,basename(dest));
  const temporary=resolve(folder,'.review-'+randomUUID()+'.tmp');
  const body=JSON.stringify(value,null,2)+'\n';
  need(Buffer.byteLength(body)<=maxBytes,'file-size','结果超过单文件大小限制');
  try {
    await writeTemp(temporary,body);
    try {
      await link(temporary,final);
    } catch (error) {
      if (systemCode(error)!=='EEXIST') throw error;
      need(await sameJson(final,body),'destination-exists','已有内容不同的目标文件，请选择新的输出路径');
      return {path:final,created:false};
    }
    const directory=await open(folder,'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    return {path:final,created:true};
  } finally {
    try {
      await unlink(temporary);
    } catch(error){
      if (systemCode(error)!=='ENOENT') throw error;
    }
  }
}

export async function inputs(paths:string[]){
  return Promise.all(paths.map(readJson));
}
