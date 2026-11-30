import { executeIsolated, type RunnerInput } from './isolated-execution.js';

// chunks/bytes限定stdin，父进程另设总期限和输出上限，防止解释器损坏造成主进程阻塞。
const chunks: Buffer[] = []; let bytes = 0;
try {
 for await (const chunk of process.stdin) { bytes += chunk.length; if (bytes > 12 * 1024 * 1024) throw new Error('Input limit'); chunks.push(chunk); }
 const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RunnerInput;
 const value = await executeIsolated(input); const output = JSON.stringify({ ok: true, value });
 if (Buffer.byteLength(output) > 4 * 1024 * 1024) throw new Error('Output limit');
 process.stdout.write(output);
} catch { process.stdout.write(JSON.stringify({ ok: false, code: 'PLUGIN_EXECUTION_FAILED' })); process.exitCode = 1; }
