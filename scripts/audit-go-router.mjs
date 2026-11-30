import { readFile, readdir, writeFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve, relative, posix, dirname, basename, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
/** 已识别Gin注册API；Any/Match/NoRoute/Static不会被扩展成伪造的确定方法集合。 */
const registrationAPIs = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE', 'Handle', 'Any', 'Match', 'NoRoute', 'NoMethod', 'Static', 'StaticFS', 'StaticFile', 'StaticFileFS']);
/** 静态net/http方法常量；未知表达式保留unresolved。 */
const methods = Object.fromEntries(['Get', 'Post', 'Put', 'Patch', 'Delete', 'Head', 'Options', 'Connect', 'Trace'].map(name => [`http.Method${name}`, name.toUpperCase()]));
/** @param source Go文件文本。 @param file 相对文件名。 @returns 去注释token及精确行号/偏移，字符串不参与伪路由匹配。 */
function lex(source, file) {
    const tokens = [];
    let index = 0, line = 1;
    while (index < source.length) {
        const start = index, startLine = line, char = source[index];
        if (/\s/u.test(char)) {
            if (char === '\n')
                line++;
            index++;
            continue;
        }
        if (source.startsWith('//', index)) {
            while (index < source.length && source[index] !== '\n')
                index++;
            continue;
        }
        if (source.startsWith('/*', index)) {
            index += 2;
            while (index < source.length && !source.startsWith('*/', index)) {
                if (source[index] === '\n')
                    line++;
                index++;
            }
            index += 2;
            continue;
        }
        if (['"', "'", '`'].includes(char)) {
            index++;
            while (index < source.length) {
                const current = source[index++];
                if (current === '\n')
                    line++;
                if (char !== '`' && current === '\\') {
                    index++;
                    continue;
                }
                if (current === char)
                    break;
            }
            tokens.push({ text: source.slice(start, index), kind: char === "'" ? 'rune' : 'string', file, line: startLine, start, end: index });
            continue;
        }
        const identifier = /^[A-Za-z_][A-Za-z_0-9]*/u.exec(source.slice(index));
        if (identifier) {
            index += identifier[0].length;
            tokens.push({ text: identifier[0], kind: 'identifier', file, line: startLine, start, end: index });
            continue;
        }
        const numeric = /^[0-9][A-Za-z_0-9.]*/u.exec(source.slice(index));
        if (numeric) {
            index += numeric[0].length;
            tokens.push({ text: numeric[0], kind: 'number', file, line: startLine, start, end: index });
            continue;
        }
        const operator = ['...', ':=', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '<-'].find(value => source.startsWith(value, index));
        index += operator?.length ?? 1;
        tokens.push({ text: operator ?? char, kind: 'symbol', file, line: startLine, start, end: index });
    }
    const stack = [];
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (['(', '[', '{'].includes(token.text))
            stack.push(i);
        else if ([')', ']', '}'].includes(token.text)) {
            const open = stack.pop();
            if (open === undefined || '([{'.indexOf(tokens[open].text) !== ')]}'.indexOf(token.text))
                throw new Error(`Unbalanced Go tokens: ${file}:${token.line}`);
            tokens[open].peer = i;
            token.peer = open;
        }
    }
    if (stack.length)
        throw new Error(`Unbalanced Go file: ${file}`);
    return tokens;
}
/** @param tokens 平衡token片段。 @param separator 顶层分隔符。 @returns 保留嵌套表达式的分段。 */
function split(tokens, separator = ',') {
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < tokens.length; i++) {
        const text = tokens[i].text;
        if (['(', '[', '{'].includes(text))
            depth++;
        if ([')', ']', '}'].includes(text))
            depth--;
        if (text === separator && depth === 0) {
            parts.push(tokens.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(tokens.slice(start));
    return parts.filter(part => part.length);
}
/** @param token 源token。 @returns 只读证据位置。 */
function location(token) { return { file: token.file, line: token.line }; }
/** @param tokens Go表达式token。 @returns 紧凑但不拼接相邻标识符的源表达式。 */
function raw(tokens) { return tokens.map(token => token.text).reduce((text, part) => text + (/[A-Za-z0-9_]$/u.test(text) && /^[A-Za-z0-9_]/u.test(part) ? ' ' : '') + part, ''); }
/** @param value 静态值。 @returns 可读表达式，不将组对象当作字符串路径。 */
function representation(value) { return value?.kind === 'literal' ? JSON.stringify(value.value) : value?.kind === 'list' ? value.items.map(representation).join(',') : value?.expression; }
/** @param tokens 表达式。 @param env 当前作用域及helper实参。 @returns 展开静态别名/字段后的证据表达式。 */
function render(tokens, env) {
    const output = [];
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i], value = env.get(token.text);
        if (token.kind === 'identifier' && tokens[i - 1]?.text !== '.' && value) {
            if (value.kind === 'record' && tokens[i + 1]?.text === '.' && value.fields[tokens[i + 2]?.text]) {
                output.push({ text: representation(value.fields[tokens[i + 2].text]) ?? raw(tokens.slice(i, i + 3)) });
                i += 2;
                continue;
            }
            const replacement = representation(value);
            if (replacement !== undefined) {
                output.push({ text: replacement });
                continue;
            }
        }
        output.push(token);
    }
    return raw(output);
}
/** @param parent 父组已确定模板。 @param child 相对静态模板。 @returns Gin joinPaths风格路径，保留相对路径末尾斜线。 */
function join(parent, child) { if (!child)
    return parent || '/'; const path = posix.join(parent || '/', child); return child.endsWith('/') && !path.endsWith('/') ? `${path}/` : path; }
/** @param path 路由/前端模板。 @returns 仅命名参数等价形状；catch-all另行排除。 */
function shape(path) { return (path.replace(/:[A-Za-z_][A-Za-z_0-9]*/gu, '{}').replace(/\{[^}]+\}/gu, '{}').replace(/\/+$/u, '') || '/'); }
/** @param left Go模板。 @param right 前端模板。 @returns 参数可替换时的潜在同路由；不证明变量实际取值或业务覆盖。 */
function possibleTemplate(left, right) { const a = shape(left).split('/'), b = shape(right).split('/'); return a.length === b.length && a.every((part, index) => part === b[index] || part === '{}' || b[index] === '{}'); }
/** @param path 已解析模板。 @param file 声明文件。 @returns 仅协议/模块分类，不代表可执行能力。 */
function protocol(path, file) { if (file.includes('task-plugin-protocol'))
    return 'task.host-protocol'; if (path.includes('/mj'))
    return 'midjourney'; if (path.startsWith('/v1/tasks'))
    return 'task.generic'; if (path.startsWith('/v1beta'))
    return 'gemini'; if (path.includes('/dashboard/billing'))
    return 'legacy.openai.billing'; if (path === '/v1/realtime' || path === '/v1/responses')
    return 'openai.http-or-websocket'; if (path.startsWith('/v1'))
    return 'openai-compatible.relay'; if (path.startsWith('/pg'))
    return 'playground'; if (path.startsWith('/api/') && /(?:webhook|\/epay\/(?:notify|return))/u.test(path))
    return 'payment.callback'; if (path.startsWith('/api/oauth/'))
    return 'identity.oauth'; if (path.startsWith('/api/'))
    return `console.${path.split('/')[2]}`; return 'web-or-other'; }
/** @param parts 参数token。 @returns 参数名与variadic标记，支持Go method, relativePath string分组声明。 */
function parameters(parts) { const result = [], pending = []; for (const part of split(parts)) {
    if (part.length === 1) {
        pending.push(part[0].text);
        continue;
    }
    for (const name of [...pending, part[0].text])
        result.push({ name, variadic: part.some(token => token.text === '...') });
    pending.length = 0;
} return result; }
/**
 * 有限静态解释Go生产router，不执行Go/插件/网络，不把注册声明认定为功能实现。
 * @param sources 相对路径到Go生产文件文本，调用方负责排除测试。
 * @param frontend 原前端method/path模板，仅比较形状；默认不比较。
 * @returns 可解析路由、动态unknown与每个注册点去向及源码证据。
 */
export function analyzeGoRouter(sources, frontend = []) {
    const files = Object.entries(sources).sort(([a], [b]) => a.localeCompare(b)).map(([file, text]) => ({ file, tokens: lex(text, file) }));
    const functions = new Map(), globals = new Map(), sites = [], routes = [], unknown = [], visited = new Map();
    // definitions只提取顶层函数；函数literal不冒充可直接调用的注册函数。
    for (const file of files) {
        const tokens = file.tokens;
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.text === 'func') {
                let nameIndex = i + 1;
                if (tokens[nameIndex]?.text === '(')
                    nameIndex = tokens[nameIndex].peer + 1;
                if (tokens[nameIndex]?.kind === 'identifier' && tokens[nameIndex + 1]?.text === '(') {
                    const argsOpen = nameIndex + 1, argsClose = tokens[argsOpen].peer;
                    let body = argsClose + 1;
                    while (body < tokens.length && tokens[body].text !== '{')
                        body++;
                    if (body < tokens.length) {
                        const definition = { name: tokens[nameIndex].text, tokens, params: parameters(tokens.slice(argsOpen + 1, argsClose)), body, end: tokens[body].peer, source: location(token) };
                        functions.set(definition.name, definition);
                        i = definition.end;
                        continue;
                    }
                }
            }
            if (['{', '(', '['].includes(token.text) && token.peer !== undefined)
                i = token.peer;
        }
    }
    // 注册点独立于解释器收集，遗漏/不支持的点必进入unknown而非静默消失。
    for (const file of files)
        for (let i = 0; i < file.tokens.length - 3; i++)
            if (file.tokens[i + 1].text === '.' && registrationAPIs.has(file.tokens[i + 2].text) && file.tokens[i + 3].text === '(') {
                const close = file.tokens[i + 3].peer;
                sites.push({ token: file.tokens[i], api: file.tokens[i + 2].text, args: file.tokens.slice(i + 4, close), expression: raw(file.tokens.slice(i, close + 1)) });
            }
    /** @param tokens 静态表/表达式。 @param env 作用域。 @param context 当前注册调用链。 @returns 有限静态值，不能求值的表达式保持expr。 */
    function evaluate(tokens, env, context) {
        if (tokens.at(-1)?.text === '...')
            tokens = tokens.slice(0, -1);
        if (!tokens.length)
            return { kind: 'unknown', expression: '<empty>' };
        const first = tokens[0], expression = render(tokens, env), base = { expression, source: location(first) };
        if (tokens.length === 1) {
            if (env.has(first.text))
                return env.get(first.text);
            if (first.kind === 'string') {
                try {
                    return { kind: 'literal', value: first.text.startsWith('`') ? first.text.slice(1, -1) : JSON.parse(first.text), ...base };
                }
                catch {
                    return { kind: 'unknown', ...base };
                }
            }
        }
        if (Object.hasOwn(methods, expression))
            return { kind: 'literal', value: methods[expression], ...base };
        if (tokens.length === 3 && tokens[1].text === '.' && env.get(first.text)?.kind === 'record')
            return env.get(first.text).fields[tokens[2].text] ?? { kind: 'unknown', ...base };
        const additions = split(tokens, '+');
        if (additions.length > 1) {
            const values = additions.map(part => evaluate(part, env, context));
            if (values.every(value => value.kind === 'literal' && typeof value.value === 'string'))
                return { kind: 'literal', value: values.map(value => value.value).join(''), ...base };
        }
        let callOpen = -1;
        for (let i = 0; i < tokens.length; i++) {
            if (tokens[i].text === '(') {
                callOpen = i;
                break;
            }
            if (['[', '{'].includes(tokens[i].text))
                break;
        }
        if (callOpen > 0 && tokens.at(-1).text === ')') {
            const callee = raw(tokens.slice(0, callOpen)), args = split(tokens.slice(callOpen + 1, -1));
            if (callOpen === 3 && tokens[1].text === '.' && tokens[2].text === 'Group') {
                const parent = env.get(first.text), path = evaluate(args[0] ?? [], env, context);
                if (parent?.kind === 'group') {
                    const extra = args.slice(1).flatMap(arg => expand(evaluate(arg, env, context)));
                    return { kind: 'group', path: parent.path !== null && path.kind === 'literal' && typeof path.value === 'string' ? join(parent.path, path.value) : null, middleware: [...parent.middleware, ...extra.map(evidence)], unresolvedMiddleware: [...(parent.unresolvedMiddleware ?? [])], source: location(first) };
                }
            }
            if (callee === 'append')
                return { kind: 'list', items: args.flatMap(arg => expand(evaluate(arg, env, context))), ...base };
            if (functions.has(callee)) {
                const values = args.map(arg => evaluate(arg, env, context));
                if (values.some(value => value.kind === 'group'))
                    invoke(callee, values, context, first);
            }
        }
        const brace = tokens.findIndex(token => token.text === '{');
        if (brace > 0 && tokens.at(-1)?.text === '}' && raw(tokens.slice(0, brace)).startsWith('[]'))
            return { kind: 'list', items: split(tokens.slice(brace + 1, -1)).map(part => evaluate(part, env, context)), ...base };
        return { kind: 'expr', ...base };
    }
    /** @param value 可能variadic的handler。 @returns 平铺handler表达式值。 */
    function expand(value) { return value?.kind === 'list' ? value.items.flatMap(expand) : [value]; }
    /** @param value 已绑定的handler/中间件。 @returns 保留源位置的证据，不声称理解自定义函数体。 */
    function evidence(value) { return { expression: representation(value) ?? value?.expression ?? '<unresolved>', ...(value?.source ?? {}), ...(value?.expression?.startsWith('func(') ? { inline: true } : {}) }; }
    /** @param token 注册点。 @param kind resolved/unknown。 @returns 更新所有注册点去向。 */
    function mark(token, kind) { const key = `${token.file}:${token.start}`, counts = visited.get(key) ?? { resolved: 0, unknown: 0 }; counts[kind]++; visited.set(key, counts); }
    /** @param group 当前组。 @param api Gin API。 @param args 实参。 @param token 源位置。 @param env 作用域。 @param context 调用链。 @returns 生成真实模板声明或明确unknown。 */
    function register(group, api, args, token, env, context) {
        let method = api, pathValue, handlers = [];
        if (api === 'Handle') {
            const value = evaluate(args[0] ?? [], env, context);
            method = value.kind === 'literal' ? value.value : null;
            pathValue = evaluate(args[1] ?? [], env, context);
            handlers = args.slice(2);
        }
        else if (/^[A-Z]+$/u.test(api)) {
            pathValue = evaluate(args[0] ?? [], env, context);
            handlers = args.slice(1);
        }
        else
            method = null;
        const path = group?.path !== null && group?.kind === 'group' && pathValue?.kind === 'literal' && typeof pathValue.value === 'string' ? join(group.path, pathValue.value) : null;
        if (!method || !path || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE'].includes(method)) {
            mark(token, 'unknown');
            unknown.push({ source: location(token), registration_api: api, expression: context.expression, reason: !method ? 'method/fallback/expansion is not a single statically known HTTP method' : !group || group.path === null ? 'router group/base path is unresolved' : 'path expression is runtime-dependent', reachability: 'traversed-with-conditions', conditions: context.conditions, call_chain: context.chain, known_outer_middleware: group?.middleware ?? [], module: token.file.includes('plugin') ? 'plugin-or-host-protocol.dynamic' : 'router.dynamic' });
            return;
        }
        const values = handlers.flatMap(arg => expand(evaluate(arg, env, context))), handler = evidence(values.at(-1)), middleware = [...group.middleware, ...values.slice(0, -1).map(evidence)];
        const source = context.tableOrigin ?? pathValue.source ?? location(token), wildcard = path.includes('*'), matching = wildcard ? [] : frontend.filter(route => route.method.toUpperCase() === method && shape(route.path) === shape(path));
        const potential = wildcard || matching.length ? [] : frontend.filter(route => route.method.toUpperCase() === method && possibleTemplate(path, route.path));
        mark(token, 'resolved');
        routes.push({ method, path, path_kind: wildcard ? 'catch-all-template' : path.includes('/:') ? 'parameter-template' : 'literal', module: protocol(path, source.file), source, registration: location(token), registration_api: api, registration_order: routes.length + 1, conditions: context.conditions, call_chain: context.chain, middleware, middleware_resolution: group.unresolvedMiddleware?.length ? 'conditional-state-unresolved' : 'static-router-chain', unresolved_middleware: group.unresolvedMiddleware ?? [], handler, handler_behavior_hint: handler.expression === 'controller.RelayNotImplemented' ? 'explicit-not-implemented-handler' : 'not-inspected', auth_evidence: middleware.filter(item => /(?:Auth(?:ReadOnly)?|RequirePermission|SecureVerificationRequired|SessionCookieOriginGuard)\s*\(/u.test(item.expression)), inline_middleware_review_required: middleware.some(item => item.inline), frontend_match: { kind: wildcard ? 'not-compared-catch-all' : matching.length ? 'exact-template-shape' : potential.length ? 'dynamic-template-candidate' : 'no-direct-frontend-template', templates: matching, potential_templates: potential } });
    }
    /** @param env 父Go作用域。 @returns 分支隔离组快照，同一组的多个别名仍指向同一克隆对象。 */
    function fork(env) { const copies = new Map(); return new Map([...env].map(([name, value]) => { if (value?.kind !== 'group')
        return [name, value]; if (!copies.has(value))
        copies.set(value, { ...value, middleware: [...value.middleware], unresolvedMiddleware: [...(value.unresolvedMiddleware ?? [])] }); return [name, copies.get(value)]; })); }
    /** @param env 分支前作用域。 @param branch 单一分支执行结果。 @param condition 源条件。 @param context 调用链。 @returns 条件改变的Use标为未知，不污染后续无条件权限链。 */
    function mergeConditional(env, branch, condition, context) {
        const seen = new Set();
        for (const [name, value] of env) {
            if (value?.kind !== 'group' || seen.has(value))
                continue;
            seen.add(value);
            const alternative = branch.get(name);
            if (!alternative || JSON.stringify(value.middleware) === JSON.stringify(alternative.middleware) && JSON.stringify(value.unresolvedMiddleware ?? []) === JSON.stringify(alternative.unresolvedMiddleware ?? []))
                continue;
            const pending = { source: { file: condition.file, line: condition.line }, registration_api: 'Use', expression: alternative.middleware.slice(value.middleware.length).map(item => item.expression).join(',') || '<nested conditional middleware>', reason: 'branch/loop mutates middleware; later unconditional handler chain cannot be resolved as one exact chain', reachability: 'conditional-middleware-state', conditions: [...context.conditions, condition], call_chain: context.chain, module: 'router.middleware', group_template: value.path };
            unknown.push(pending);
            value.unresolvedMiddleware ??= [];
            value.unresolvedMiddleware.push(pending);
        }
    }
    /** @param tokens 文件token。 @param start 语句起点。 @param end 当前block结束。 @returns Go自动分号/显式分号前的终点。 */
    function statementEnd(tokens, start, end) { let i = start; for (; i < end; i++) {
        if (tokens[i].text === ';')
            break;
        if (i > start && tokens[i].line > tokens[i - 1].line && /^(?:[A-Za-z_0-9]|[)\]}"`])/u.test(tokens[i - 1].text) && !['.', ',', ':=', '=', '+'].includes(tokens[i - 1].text))
            break;
        if (['(', '[', '{'].includes(tokens[i].text))
            i = tokens[i].peer;
    } return i; }
    /** @param definition 本地函数。 @param values 绑定实参。 @param context 父注册证据。 @param site 调用位置。 @returns 解释副作用，仅限静态组注册。 */
    function invoke(name, values, context, site) {
        const definition = functions.get(name);
        if (!definition || context.chain.length > 32) {
            unknown.push({ source: location(site), registration_api: 'helper', reason: 'recursive/unknown helper', expression: name, reachability: 'unknown', conditions: context.conditions, call_chain: context.chain });
            return;
        }
        const env = new Map(globals);
        let cursor = 0;
        for (const param of definition.params) {
            env.set(param.name, param.variadic ? { kind: 'list', items: values.slice(cursor) } : values[cursor] ?? { kind: 'unknown', expression: param.name });
            cursor++;
        }
        const child = { ...context, chain: [...context.chain, { function: name, definition: definition.source, called_at: location(site) }] };
        walk(definition.tokens, definition.body + 1, definition.end, env, child);
    }
    /** @param tokens 文件token。 @param start block起点。 @param end block终点。 @param env Go词法作用域。 @param context 条件/调用证据。 @returns 按注册时序解释，子块shadow不污染父绑定。 */
    function walk(tokens, start, end, env, context) {
        for (let i = start; i < end; i++) {
            const token = tokens[i];
            if (token.text === 'if' || token.text === 'for') {
                let body = i + 1;
                while (body < end && tokens[body].text !== '{') {
                    if (['(', '['].includes(tokens[body].text))
                        body = tokens[body].peer;
                    body++;
                }
                if (body >= end)
                    continue;
                const header = tokens.slice(i + 1, body), condition = { expression: raw(header), ...location(token) }, finish = tokens[body].peer;
                if (token.text === 'for') {
                    const range = header.findIndex(item => item.text === 'range'), binding = range >= 0 ? header.slice(0, range).filter(item => item.kind === 'identifier' && item.text !== '_').at(-1)?.text : undefined, value = range >= 0 ? evaluate(header.slice(range + 1), env, context) : undefined;
                    if (binding && value?.kind === 'list')
                        for (const item of value.items) {
                            const child = new Map(env);
                            child.set(binding, item);
                            walk(tokens, body + 1, finish, child, { ...context, tableOrigin: item.kind === 'record' ? item.source : context.tableOrigin });
                        }
                    else {
                        const branch = fork(env), rule = { ...condition, kind: 'runtime-loop' };
                        walk(tokens, body + 1, finish, branch, { ...context, conditions: [...context.conditions, rule] });
                        mergeConditional(env, branch, rule, context);
                    }
                }
                else {
                    const branch = fork(env), rule = { ...condition, kind: 'branch' };
                    walk(tokens, body + 1, finish, branch, { ...context, conditions: [...context.conditions, rule] });
                    if (tokens[finish + 1]?.text === 'else' && tokens[finish + 2]?.text === '{') {
                        const alternate = finish + 2, other = fork(env), negative = { ...rule, expression: `!(${condition.expression})` };
                        walk(tokens, alternate + 1, tokens[alternate].peer, other, { ...context, conditions: [...context.conditions, negative] });
                        mergeConditional(env, other, negative, context);
                        mergeConditional(env, branch, rule, context);
                        i = tokens[alternate].peer;
                        continue;
                    }
                    mergeConditional(env, branch, rule, context);
                }
                i = finish;
                continue;
            }
            if (token.text === '{') {
                walk(tokens, i + 1, token.peer, new Map(env), context);
                i = token.peer;
                continue;
            }
            if (token.kind === 'identifier' && [':=', '='].includes(tokens[i + 1]?.text)) {
                const finish = statementEnd(tokens, i + 2, end);
                env.set(token.text, evaluate(tokens.slice(i + 2, finish), env, context));
                i = finish - 1;
                continue;
            }
            if (token.kind === 'identifier' && tokens[i + 1]?.text === '.' && tokens[i + 3]?.text === '(') {
                const api = tokens[i + 2].text, close = tokens[i + 3].peer, args = split(tokens.slice(i + 4, close)), group = env.get(token.text), child = { ...context, expression: render(tokens.slice(i, close + 1), env) };
                if (api === 'Use' && group?.kind === 'group')
                    group.middleware.push(...args.flatMap(arg => expand(evaluate(arg, env, context))).map(evidence));
                else if (registrationAPIs.has(api))
                    register(group, api, args, token, env, child);
                // 任意call的函数literal都是运行期handler，不能静态执行其内部注册语句。
                i = close;
                continue;
            }
            if (token.kind === 'identifier' && tokens[i + 1]?.text === '(' && functions.has(token.text)) {
                const close = tokens[i + 1].peer, values = split(tokens.slice(i + 2, close)).map(part => evaluate(part, env, context));
                if (values.some(value => value.kind === 'group'))
                    invoke(token.text, values, context, token);
                i = close;
            }
        }
    }
    // 静态具名结构体表按字段解析；不能解析的值不转成假路径。
    for (const file of files) {
        const tokens = file.tokens;
        for (let i = 0; i < tokens.length - 5; i++)
            if (tokens[i].text === 'var' && tokens[i + 1]?.kind === 'identifier' && tokens[i + 2]?.text === '=' && tokens[i + 3]?.text === '[' && tokens[i + 4]?.text === ']') {
                const name = tokens[i + 1].text;
                let brace = i + 5;
                while (brace < tokens.length && tokens[brace].text !== '{')
                    brace++;
                if (brace >= tokens.length)
                    continue;
                const rows = split(tokens.slice(brace + 1, tokens[brace].peer)), items = [];
                for (const row of rows) {
                    if (row[0]?.text !== '{' || row.at(-1)?.text !== '}')
                        continue;
                    const fields = {};
                    for (const field of split(row.slice(1, -1))) {
                        const colon = field.findIndex(token => token.text === ':');
                        if (colon === 1)
                            fields[field[0].text] = evaluate(field.slice(2), new Map(), { chain: [], conditions: [] });
                    }
                    items.push({ kind: 'record', fields, source: location(row[0]) });
                }
                globals.set(name, { kind: 'list', items });
            }
    }
    const entry = functions.get('SetRouter');
    if (!entry)
        throw new Error('SetRouter entry point was not found');
    invoke('SetRouter', [{ kind: 'group', path: '', middleware: [] }], { chain: [], conditions: [] }, files.find(file => file.file === entry.source.file).tokens[entry.body]);
    for (const site of sites) {
        const key = `${site.token.file}:${site.token.start}`;
        if (!visited.has(key)) {
            mark(site.token, 'unknown');
            unknown.push({ source: location(site.token), registration_api: site.api, expression: site.expression, reason: 'registration lies in an untraversed callback/helper or unsupported receiver; runtime method/path/handler evaluation required', reachability: 'not-statically-traversed', conditions: [], call_chain: [], module: site.token.file.includes('plugin') ? 'plugin-or-host-protocol.dynamic' : 'router.unresolved' });
        }
    }
    const registration_sites = sites.map(site => { const counts = visited.get(`${site.token.file}:${site.token.start}`); return { ...location(site.token), registration_api: site.api, resolution: counts.resolved ? counts.unknown ? 'resolved-with-unknown-bindings' : 'resolved' : 'unknown', resolved_bindings: counts.resolved, unknown_bindings: counts.unknown }; });
    const shapes = new Map();
    for (const route of routes) {
        const key = `${route.method} ${shape(route.path)}`;
        shapes.set(key, [...(shapes.get(key) ?? []), route]);
    }
    const frontend_shape_collisions = [...shapes].filter(([, items]) => items.length > 1).map(([normalized, items]) => ({ normalized, reason: 'Distinct Go templates collapse under discovery normalization; trailing slash/authorization behavior is not equivalent', registrations: items.map(item => ({ method: item.method, path: item.path, source: item.source, auth_evidence: item.auth_evidence })) }));
    const unresolved = unknown.map(entry => ({ method: null, path: null, ...entry, auth_evidence_status: 'unresolved; known outer middleware is not the complete runtime handler chain', handler_resolver_evidence: entry.source.file.includes('task-plugin-protocol') ? [{ function: 'taskPluginProtocolHandlers', source: functions.get('taskPluginProtocolHandlers')?.source }] : entry.source.file.includes('plugin-router') && entry.registration_api === 'Handle' ? [{ function: 'productionPluginRouteHandlers', source: functions.get('productionPluginRouteHandlers')?.source }] : [] }));
    return { routes, unknown: unresolved, registration_sites, frontend_shape_collisions };
}
/** @param directory Go router目录。 @returns 递归生产.go文件，测试文件仅记录排除，绝不加载执行。 */
async function productionFiles(directory) { const files = []; for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = resolve(directory, entry.name);
    if (entry.isDirectory())
        files.push(...await productionFiles(file));
    else if (entry.name.endsWith('.go') && !entry.name.endsWith('_test.go'))
        files.push(file);
} return files.sort(); }
/** @param source 已规范化的Go目录（CLI传realpath）。 @param out 已规范化输出（CLI解析已有符号链接）。 @returns 输出在Go树之外时完成，否则拒绝写入。 */
export function assertOutputOutsideSource(source, out) { const path = relative(resolve(source), resolve(out)); if (path === '' || !path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path))
    throw new Error('Inventory output must be outside the read-only Go source tree'); }
/** @returns CLI确定性JSON写入或--check比较结果，只读取Go仓库。 */
async function main() {
    const args = process.argv.slice(2), option = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; }, source = option('--go-source'), out = option('--out');
    if (!source || !out)
        throw new Error('Usage: node scripts/audit-go-router.mjs --go-source <Go checkout> --out <json> [--expect-commit <sha>] [--check]');
    const directory = await realpath(resolve(source)), target = await realpath(resolve(out)).catch(async (error) => { if (error.code !== 'ENOENT')
        throw error; return resolve(await realpath(dirname(resolve(out))), basename(out)); });
    assertOutputOutsideSource(directory, target);
    const git = parameters => { const result = spawnSync('git', ['-C', directory, ...parameters], { encoding: 'utf8' }); if (result.status !== 0)
        throw new Error('Go checkout metadata unavailable'); return result.stdout.trim(); }, commit = git(['rev-parse', 'HEAD']), expected = option('--expect-commit');
    if (expected && commit !== expected)
        throw new Error('Go source commit differs from the expected baseline');
    const paths = await productionFiles(resolve(directory, 'router')), sources = {}, hashes = {};
    for (const path of paths) {
        const name = relative(directory, path).split('\\').join('/'), text = await readFile(path, 'utf8');
        sources[name] = text;
        hashes[name] = createHash('sha256').update(text).digest('hex');
    }
    const frontendFile = new URL('../docs/compatibility/frontend-routes.json', import.meta.url), frontendText = await readFile(frontendFile, 'utf8'), frontend = JSON.parse(frontendText), parsed = analyzeGoRouter(sources, frontend);
    const document = { schema_version: 1, source: { commit, router_dirty: git(['status', '--porcelain', '--', 'router']) !== '', files_sha256: hashes }, scope: 'Static Go router registration declarations only; not runtime availability, functional implementation, or parity completion', entrypoint: 'router.SetRouter', limitations: ['No Go code, handlers or plugins are executed.', 'External bootstrap middleware outside router/ is not inferred.', 'Named path parameters and catch-alls remain route templates, never concrete URL enumerations.', 'Runtime registries, Any/Match/Static expansion and NoRoute are unknown, never manufactured operations.', 'Both conditional branches are reported with source condition evidence; this is not control-flow proof.', 'Conditional Use mutation is reported as unresolved middleware state, not unconditional auth.', 'Only literal string paths/method constants, direct Group/Use, group-argument helpers and named static struct tables are interpreted.', 'Untraversed registration call sites remain explicit unknown; absence from routes is not absence from Go.', 'Handler-level permission checks, handler success/error behavior and external credentials require separate review.'], frontend_reference: { file: 'docs/compatibility/frontend-routes.json', sha256: createHash('sha256').update(frontendText).digest('hex'), meaning: 'Method + normalized named-parameter shape only; trailing slash is ignored for discovery, with collisions listed separately; no functional coverage claim' }, ...parsed };
    const json = JSON.stringify(document, null, 2) + '\n';
    if (args.includes('--check')) {
        if (await readFile(target, 'utf8') !== json)
            throw new Error('Router inventory differs; regenerate and review source evidence');
    }
    else
        await writeFile(target, json);
    process.stdout.write(JSON.stringify({ source_commit: commit, production_files: paths.length, route_declarations: parsed.routes.length, unknown_registration_entries: parsed.unknown.length, registration_sites: parsed.registration_sites.length, mode: args.includes('--check') ? 'check' : 'write' }) + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
    await main();
