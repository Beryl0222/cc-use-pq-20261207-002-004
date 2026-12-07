import {InputError,need} from './core/value.js';
import {inputs,publishJson} from './storage/local.js';
import {actions,knownAction,type Action} from './workbench.js';

interface Arguments {
  name:Action;
  paths:string[];
  output:string|null;
}

function usage() {
  return [
    '最低工资通知语义核对台',
    'node dist/src/cli.js 命令 输入文件... [--out 输出文件]',
    ...Object.entries(actions).map(([name,definition])=>'  '+name+' '+definition.files.join(' '))
  ].join('\n');
}

function parse(args:string[]):Arguments{
  const [name,...paths]=args;
  need(knownAction(name),'cli-command','命令不存在。使用 --help 查看可用命令。');
  const flag=paths.indexOf('--out');
  let output:string|null=null;
  if (flag>=0){
    need(flag===paths.length-2,'cli-output','--out 位于所有输入文件之后，并且只接一个输出路径');
    output=paths.pop()!;
    paths.pop();
  }
  need(paths.length===actions[name].files.length,'cli-arity','所需输入：'+actions[name].files.join('、'));
  need(paths.every(p=>p.length>0&&!p.startsWith('--')),'cli-path','输入路径不能为空，也不能使用未识别的参数');
  need(output===null||(output.length>0&&!output.startsWith('--')),'cli-path','缺少有效输出路径');
  return {name,paths,output};
}

function toWrite(name:Action,value:unknown){
  if (name==='receive') return (value as ReturnType<typeof actions.receive.apply>).snapshot;
  return value;
}

async function main(args:string[]){
  if (!args.length||(args.length===1&&['help','--help','-h'].includes(args[0]))){
    process.stdout.write(usage()+'\n');
    return;
  }
  const cmd=parse(args);
  const files=await inputs(cmd.paths);
  const result=actions[cmd.name].apply(files);
  if (cmd.output){
    const receipt=await publishJson(cmd.output,toWrite(cmd.name,result));
    const review=cmd.name==='receive'?(result as ReturnType<typeof actions.receive.apply>).receipt:undefined;
    process.stdout.write(JSON.stringify({...receipt,review})+'\n');
  } else {
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  }
}

main(process.argv.slice(2)).catch((error:unknown)=>{
  const code=error instanceof InputError?error.code:
    error instanceof Error&&'code' in error?String(error.code):'runtime';
  process.stderr.write(JSON.stringify({
    error:code,
    message:error instanceof Error?error.message:String(error)
  })+'\n');
  process.exitCode=error instanceof InputError?2:1;
});
