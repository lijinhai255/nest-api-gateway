import 'reflect-metadata';
import { readFile, stat } from 'node:fs/promises';
// database可能因前置校验失败而未创建，关闭入口必须允许undefined。
let database;
try {
  // command/file/target必须一起校验；URL/JSON错误也在同一脱敏异常范围中。
  const [command, file, target] = process.argv.slice(2);
  if (!['import', 'verify', 'hydrate-tasks', 'hydrate-audit', 'verify-audit','hydrate-channel-forms'].includes(command) || !file || !target || !process.env.DATABASE_URL || !/^gateway_go_compare(?:_[a-zA-Z0-9_]+)?$/u.test(target) || new URL(process.env.DATABASE_URL).pathname !== `/${target}`) throw new Error('Invalid comparison database arguments');
  // permissions限制原始文件为当前用户私有，错误时尚未加载数据库模块/建立连接。
  const permissions = await stat(file);
  if (!permissions.isFile() || permissions.mode & 0o077 || permissions.size > 100 * 1024 * 1024) throw new Error('Invalid private snapshot permissions or size');
  // source只在内存解析；SyntaxError可能携带整行秘密，不能逸出此catch。
  const {parseGoSnapshotJSON}=await import('../dist/infrastructure/database/go-snapshot-json.js');
  const source = parseGoSnapshotJSON(await readFile(file, 'utf8'));
  const [{ DatabaseService }, { GoSnapshotImporter }, { SecretsService }] = await Promise.all([
    import('../dist/infrastructure/database/database.service.js'), import('../dist/infrastructure/database/go-snapshot-importer.js'), import('../dist/common/secrets.service.js'),
  ]);
  database = new DatabaseService();
  await database.onModuleInit();
  const importer = new GoSnapshotImporter(database, new SecretsService());
  // 审计只选择性激活原认证归档，不能重导已经使用的用户/资金/凭证。
  const audit=command==='hydrate-audit'||command==='verify-audit'?new (await import('../dist/infrastructure/database/go-audit-hydrator.js')).GoAuditHydrator(database,new SecretsService()):undefined;
  const result = audit ? command==='hydrate-audit'?await audit.hydrate(source):await audit.verify(source) : command==='hydrate-channel-forms'?await importer.hydrateChannelForms(source) : command === 'import' ? await importer.import(source) : command === 'hydrate-tasks' ? await importer.hydrateTasks(source) : await importer.verify(source);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.ok === false) process.exitCode = 1;
} catch {
  // error 不能直接打印驱动异常，因为其中可能带来源行/连接串。
  process.stderr.write('Go snapshot operation failed; target transaction was not committed. Inspect with private, redacted diagnostics.\n'); process.exitCode = 1;
} finally {
  try { await database?.onModuleDestroy(); }
  catch { process.stderr.write('Database cleanup failed; private details were suppressed.\n'); process.exitCode = 1; }
}
