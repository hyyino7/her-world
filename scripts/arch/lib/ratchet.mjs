import {readJson} from './ast.mjs';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';

export function identity(item) {
  if(item.rule==='R8')return JSON.stringify(item.shape==='bare string'
    ?[item.rule,item.file,item.scope,item.target]
    :[item.rule,item.file,item.scope,item.shape,item.other.file,item.other.scope]);
  return JSON.stringify([item.rule,item.file,item.scope,item.target,item.expression]);
}
export function compareBaseline(current,baseline) {
  const counts=items=>{
    const result=new Map();
    for(const item of items){const id=identity(item);result.set(id,(result.get(id)??0)+1);}
    return result;
  };
  const actual=counts(current),saved=counts(baseline),added=[],removed=[];
  for(const [id,count] of actual)for(let i=saved.get(id)??0;i<count;i++)added.push(JSON.parse(id));
  for(const [id,count] of saved)for(let i=actual.get(id)??0;i<count;i++)removed.push(JSON.parse(id));
  return {added,removed,ok:!added.length&&!removed.length};
}

function rejectUnrelatedAdditions(items,baseline,{directory,before,definitions,previousDefinitions}) {
  const copied=file=>file?.startsWith(directory+'/');
  const location=({file,scope,line})=>JSON.stringify([file,scope,line]);
  const definition=item=>JSON.stringify([location(item),item.column,item.shape,item.expression,item.values,item.table]);
  const previous=new Set(previousDefinitions.map(definition));
  // R8 双向记录用位置引用另一端，旧格式的引用没有列号。
  const changed=new Set(definitions.filter(item=>!copied(item.file)&&!previous.has(definition(item))).map(location));
  const unrelated=items.filter(item=>item.rule!=='R8'||!(copied(item.file)||copied(item.other?.file))||
    changed.has(location(item))||(item.other&&changed.has(location(item.other))));
  const {added}=compareBaseline(unrelated,baseline);
  const withoutCopy=compareBaseline(before,baseline).added;
  if(added.length||withoutCopy.length)throw Error(`--adopt 只允许接管产生的 R8 新增：${JSON.stringify(added[0]??withoutCopy[0])}`);
}

export function updateBaselines(groups,write=false,rewrite) {
  // 全部比较完成之后才写；任一新增都会阻止其他文件被部分收紧。
  const results=groups.map(({file,items,metadata,adoption})=>{
    const exists=existsSync(file);
    if(rewrite&&!exists)throw Error(`搬家改键需要现有基线：${file}`);
    const baseline=exists?readJson(file).entries:[];
    if(adoption) {
      if(!exists)throw Error(`接管需要现有基线：${file}`);
      rejectUnrelatedAdditions(items,baseline,adoption);
    }
    return {file,items,metadata,adoption,...compareBaseline(items,rewrite?rewrite(baseline,items):baseline)};
  });
  if(rewrite&&results.some(r=>!r.ok)) {
    const differences=results.filter(r=>!r.ok).map(r=>
      `${r.file} 新增 ${r.added.length}，消失 ${r.removed.length}；首条差异 ${JSON.stringify(r.added[0]??r.removed[0])}`);
    throw Error(`搬家改键必须与新扫描一一对应：${differences.join('\n')}`);
  }
  const added=results.find(r=>!r.adoption&&r.added.length)?.added;
  if(write && added)throw Error(`--write-baseline 只能删条目，拒绝新增（缺失基线也不能重新初始化）：${JSON.stringify(added[0])}`);
  if(write)for(const {file,items,metadata} of results) {
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,JSON.stringify({schemaVersion:1,...metadata,entries:items},null,2)+'\n');
  }
  return results;
}
