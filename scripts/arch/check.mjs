import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {existsSync} from 'node:fs';
import {readJson} from './lib/ast.mjs';
import {scan} from './lib/scan.mjs';
import {summarizeJudgments,summarizeRules} from './lib/counts.mjs';
import {updateBaselines} from './lib/ratchet.mjs';
import {baselineMove} from './lib/move.mjs';
import {baselineAdoption,preAdoptionDefinitions} from './lib/adopt.mjs';

export function report(result,log=console.log) {
  for(const {rule,entries,callSites,violationEdges,dependencyEdges} of summarizeRules(result)) {
    log(`${rule}：${entries.length} 条违规目标；${callSites} 个调用点；${violationEdges} 条违规依赖边；${dependencyEdges} 条依赖边（全图）`);
    for(const r of entries)log(`${rule} ${r.file}:${r.line} ${r.scope} → ${r.target} [${r.reason}] ${r.expression}`);
  }
  log('R5 写入报告（只报告，不阻断；读写均列出）');
  for(const r of result.writers)log(`R5 ${r.file}:${r.line} ${r.violation===null?'无法静态判定':r.violation?'违规':'一致'} 写入模块=${r.writer} 操作=${r.access} 物理容器=${r.container} 业务拥有者=${r.owner} 目标=${r.target}`);
  log(`R8：${result.vocabulary.length} 条重复关系/裸字符串；${result.definitions.length} 个词表定义`);
  for(const r of result.vocabulary)log(`R8 ${r.file}:${r.line} ${r.shape==='bare string'?'裸 string '+r.target:r.relation+' ['+r.values.join(', ')+'] ↔ '+r.other.file+':'+r.other.line}`);
  log('R8 全部定义位置（含子集、schema、标签表）');
  for(const r of result.definitions)log(`R8 定义 ${r.file}:${r.line} ${r.shape} [${r.values.join(', ')}]`);
  const {kind,action}=summarizeJudgments(result.judgments);
  for(const [name,{runtime,scanned}] of Object.entries({kind,action})) {
    log(`R8 ${name} 字符串判断：运行源码 ${runtime.points} 点/${runtime.files} 文件；扫描范围 ${scanned.points} 点/${scanned.files} 文件`);
  }
  log(`跳过生成文件（${result.skipped.length}；自有生成源已扫描）：${result.skipped.join(', ')}`);
  log(`跳过 vendor 生成源（${result.skippedVendorSources.length}）：${result.skippedVendorSources.join(', ')}`);
}
export function main(args=process.argv.slice(2),root=resolve(import.meta.dirname,'../..')) {
  const flags=args.filter(arg=>arg!=='--');
  const write=flags.includes('--write-baseline');
  const mappingIndex=flags.findIndex(arg=>arg==='--move'||arg==='--adopt');
  let adoption,rewrite;
  if(mappingIndex!==-1) {
    const [mode,path]=flags.splice(mappingIndex,2);
    if(!write)throw Error(`${mode} 必须与 --write-baseline 一起使用`);
    if(!path||path.startsWith('--'))throw Error(`${mode} 需要对照文件路径`);
    if(flags.includes('--move')||flags.includes('--adopt'))throw Error('一次只能指定一份搬家或接管对照');
    if(mode==='--move')rewrite=baselineMove(resolve(root,path));
    else adoption=baselineAdoption(root,resolve(root,path));
  }
  if(flags.some(arg=>!['--report','--write-baseline'].includes(arg)))throw Error('只支持 --report、--write-baseline、--move <对照文件> 和 --adopt <对照文件>');
  const vocabularyFile=join(root,'arch/baseline/vocabulary.json');
  const objectTables=existsSync(vocabularyFile)&&readJson(vocabularyFile).objectTables===true;
  const result=scan(root,{objectTables});
  const beforeAdoption=adoption&&scan(root,{objectTables,excludeDirectory:adoption});
  const vocabularyOf=state=>objectTables?state.vocabulary:state.legacyVocabulary;
  if(flags.includes('--report'))report(result);
  const outcomes=updateBaselines([
    {file:join(root,'arch/baseline/rules.json'),items:result.rules},
    {file:vocabularyFile,items:vocabularyOf(result),metadata:objectTables?{objectTables}:undefined,
      adoption:adoption&&{directory:adoption,before:vocabularyOf(beforeAdoption),definitions:result.definitions,
        previousDefinitions:preAdoptionDefinitions(root,adoption,objectTables)}},
  ],write,rewrite);
  for(const r of outcomes) {
    console.log(`${r.file}：当前 ${r.items.length}；新增 ${r.added.length}；消失 ${r.removed.length}`);
    if(r.added.length&&!adoption)console.error('新增违规：',JSON.stringify(r.added));
    if(r.removed.length&&!write)console.error('旧违规已消失；请在同一提交用 --write-baseline 收紧基线：',JSON.stringify(r.removed));
  }
  const ok=write||outcomes.every(r=>r.ok);
  console.log(ok?'架构检查通过':'架构检查失败');
  return ok?0:1;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {process.exitCode=main();}catch(error){console.error(error.message);process.exitCode=1;}
}
