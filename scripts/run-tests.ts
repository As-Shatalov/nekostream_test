import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

function discover(dir:string):string[] {
  return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
    const path=join(dir,entry.name);
    if(entry.isDirectory())return discover(path);
    return entry.isFile()&&entry.name.endsWith('.test.ts')?[path]:[];
  });
}
const tests=discover(resolve('tests')).sort();
if(!tests.length)throw new Error('No tests discovered');
console.log('Discovered '+tests.length+' test files.');
// Pass explicit paths instead of relying on shell-specific wildcard expansion.
const result=spawnSync(process.execPath,['--import','tsx','--test',...tests],{stdio:'inherit',shell:false});
if(result.error)throw result.error;
process.exitCode=result.status??1;
