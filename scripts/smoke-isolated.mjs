import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Pool } from 'pg';

// 本地配置仅为连接到明确的Nest库；真正烟测始终在新建随机schema内运行。
try { process.loadEnvFile('.env'); } catch (error) { if(error.code!=='ENOENT') throw error; }
if(!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for isolated smoke verification');
// schema不可由外部输入选择，防止把已有schema当烟测范围。
const schema=`smoke_${randomUUID().replaceAll('-','')}`;
const source=process.env.DATABASE_URL;
const pool=new Pool({connectionString:source,connectionTimeoutMillis:5000});
let created=false;
try {
 await pool.query(`CREATE SCHEMA "${schema}"`); created=true;
 const scoped=new URL(source);scoped.searchParams.set('options',`-c search_path=${schema}`);
 const child=spawn(process.execPath,['scripts/smoke.mjs'],{stdio:'inherit',env:{...process.env,DATABASE_URL:scoped.href}});
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code)=>resolve(code??1));});
 process.exitCode=code;
} catch { console.error('Isolated smoke verification failed; private connection details suppressed');process.exitCode=1; }
finally {
 try { if(created)await pool.query(`DROP SCHEMA "${schema}" CASCADE`); }
 catch { console.error('Smoke schema cleanup failed; private details suppressed');process.exitCode=1; }
 finally { await pool.end(); }
}
