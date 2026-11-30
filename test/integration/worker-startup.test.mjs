import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import test from 'node:test';
import {Pool} from 'pg';
/** 在随机schema真实启动独立Worker，证明显式启用会持续工作且SIGTERM能关闭空闲消费者。 */
test('standalone enabled worker stays alive and closes consumers gracefully',async()=>{
 // source是临时验证PG；schema唯一，scoped只提供给本测试子进程。
 const source=process.env.DATABASE_URL;assert.ok(source);const pool=new Pool({connectionString:source}),schema=`worker_${randomUUID().replaceAll('-','')}`;await pool.query(`CREATE SCHEMA "${schema}"`);
 const scoped=new URL(source);scoped.searchParams.set('options',`-c search_path=${schema}`);
 // entry只来自本仓库编译目录；child没有HTTP监听器，也没有任何历史任务。
 const entry=fileURLToPath(new URL('../../dist/worker.js',import.meta.url)),child=spawn(process.execPath,[entry],{env:{...process.env,DATABASE_URL:scoped.href,TASK_WORKER_ENABLED:'true',TASK_WORKER_CONCURRENCY:'2'},stdio:['ignore','pipe','pipe']});
 let output='',closed=false;const exited=new Promise(resolve=>{child.once('exit',(code,signal)=>{closed=true;resolve({code,signal});});});
 /** @param chunk 仅启动状态日志片段。 @returns 有界缓存，失败时不输出底层配置或驱动异常。 */
 const collect=chunk=>{output=(output+chunk.toString('utf8')).slice(-32000);};child.stdout.on('data',collect);child.stderr.on('data',collect);
 try{
  const deadline=Date.now()+60000;while(!closed&&!output.includes('durable task consumers are running.')&&Date.now()<deadline)await pause(50);
  assert.ok(output.includes('durable task consumers are running.'),'enabled worker did not initialize within deadline');assert.equal(closed,false);
  const count=(await pool.query(`SELECT count(*)::int AS total FROM "${schema}".plugin_jobs`)).rows[0].total;assert.equal(count,0);
  child.kill('SIGTERM');const result=await Promise.race([exited,pause(15000,undefined,{ref:false}).then(()=>{throw new Error('worker did not stop gracefully');})]);assert.ok(output.includes('Worker database and task consumers closed.'),'Nest shutdown hooks did not finish');assert.ok(result.code===0||result.signal==='SIGTERM');
 }finally{if(!closed){child.kill('SIGKILL');await exited;}await pool.query(`DROP SCHEMA "${schema}" CASCADE`);await pool.end();}
});
