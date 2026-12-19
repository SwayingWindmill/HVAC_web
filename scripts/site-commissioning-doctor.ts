import { pathToFileURL } from 'node:url';
import {
  formatCommissioningChecklist,
  parseCommissioningInspection,
  type CommissioningInspection,
} from '../apps/hvac-web/src/features/diagnostics/commissioning-model.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export interface DoctorArgs {
  readonly siteId: string;
  readonly baseUrl: string;
  readonly inspect: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

export function parseDoctorArgs(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): DoctorArgs {
  let siteId = '';
  let baseUrl = env.HVAC_API_BASE_URL ?? 'http://127.0.0.1:8080';
  let inspect = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    switch (arg) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--inspect':
        inspect = true;
        break;
      case '--json':
        json = true;
        break;
      case '--site': {
        const value = argv[i + 1];
        if (!value || value.startsWith('-')) throw new Error('参数 --site 缺少站点编号。');
        siteId = value.trim();
        i += 1;
        break;
      }
      case '--base-url': {
        const value = argv[i + 1];
        if (!value || value.startsWith('-')) throw new Error('参数 --base-url 缺少服务地址。');
        baseUrl = value.trim();
        i += 1;
        break;
      }
      default:
        throw new Error(`不支持的参数：${arg}`);
    }
  }

  if (help) {
    return { siteId, baseUrl, inspect, json, help };
  }
  if (!siteId || !UUID_PATTERN.test(siteId)) {
    throw new Error('请通过 --site 指定有效的站点编号（UUID）。');
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(baseUrl);
  } catch {
    throw new Error(`无效的服务地址：${baseUrl}`);
  }
  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    throw new Error('服务地址必须以 http:// 或 https:// 开头。');
  }
  return { siteId, baseUrl: parsedOrigin.origin, inspect, json, help };
}

function buildUsage(): string {
  return [
    '用法：npm run site:doctor -- --site <siteId> [--inspect] [--base-url <url>] [--json] [--help]',
    '',
    '选项：',
    '  --site <siteId>     目标站点编号（必填）',
    '  --inspect           立即发起一次近 24 小时调试体检（默认仅读取最近结果）',
    '  --base-url <url>    网关地址，默认读取 HVAC_API_BASE_URL 或 http://127.0.0.1:8080',
    '  --json              以 JSON 格式输出体检结果',
    '  --help              显示帮助说明',
    '',
    '鉴权环境变量（不会打印到日志）：',
    '  HVAC_API_BEARER_TOKEN   Bearer 令牌',
    '  HVAC_API_COOKIE         会话 Cookie',
    '  HVAC_API_CSRF_TOKEN     执行 --inspect 时附带的 X-CSRF-Token',
  ].join('\n');
}

function readJsonRecord(text: string): Record<string, string | number | boolean | null> {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const out: Record<string, string | number | boolean | null> = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export async function runDoctorCli(
  args: DoctorArgs,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
): Promise<CommissioningInspection | null> {
  const path = args.inspect
    ? `/api/v1/sites/${encodeURIComponent(args.siteId)}/commissioning/inspect`
    : `/api/v1/sites/${encodeURIComponent(args.siteId)}/commissioning/latest`;
  const parsedOrigin = new URL(args.baseUrl);
  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    throw new Error('服务地址必须以 http:// 或 https:// 开头。');
  }
  const headers: Record<string, string> = { Accept: 'application/json, application/problem+json' };
  const bearer = env.HVAC_API_BEARER_TOKEN?.trim();
  const cookie = env.HVAC_API_COOKIE?.trim();
  const csrf = env.HVAC_API_CSRF_TOKEN?.trim();
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (cookie) headers.Cookie = cookie;
  if (args.inspect) {
    headers['Content-Type'] = 'application/json';
    if (cookie) headers.Origin = parsedOrigin.origin;
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  const response = await fetchImpl(`${parsedOrigin.origin}${path}`, {
    method: args.inspect ? 'POST' : 'GET',
    headers,
    body: args.inspect ? JSON.stringify({}) : undefined,
  });
  const text = await response.text();
  if (!args.inspect && response.status === 404) {
    return null;
  }
  if (!response.ok) {
    const problem = readJsonRecord(text);
    const detail = typeof problem.detail === 'string'
      ? problem.detail
      : typeof problem.title === 'string'
        ? problem.title
        : `HTTP ${response.status}`;
    throw new Error(`调试体检请求未成功（状态码 ${response.status}）：${detail}`);
  }
  const payload: unknown = JSON.parse(text);
  return parseCommissioningInspection(payload);
}

async function main(): Promise<void> {
  let args: DoctorArgs;
  try {
    args = parseDoctorArgs(process.argv.slice(2), process.env);
  } catch (error) {
    const msg = error instanceof Error ? error.message : '参数解析失败。';
    console.error(`${msg}\n\n${buildUsage()}`);
    process.exit(1);
    return;
  }
  if (args.help) {
    console.log(buildUsage());
    return;
  }
  try {
    const inspection = await runDoctorCli(args, process.env);
    if (!inspection) {
      if (args.json) {
        console.log(JSON.stringify({ status: 'EMPTY', message: '暂无调试体检记录' }));
      } else {
        console.log('暂无调试体检记录，可附加 --inspect 参数立即发起近 24 小时检查。');
      }
      return;
    }
    if (args.json) {
      console.log(JSON.stringify(inspection, null, 2));
      return;
    }
    console.log(formatCommissioningChecklist(inspection));
  } catch (error) {
    const msg = error instanceof Error ? error.message : '执行调试体检失败。';
    console.error(msg);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
