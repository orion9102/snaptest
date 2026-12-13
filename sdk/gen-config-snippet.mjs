/**
 * gen-config-snippet.mjs — 从 ads.config.json 生成 <script>window.__ADS_CONFIG__=...</script> 注入片段
 *
 * 用法：
 *   node sdk/gen-config-snippet.mjs                  # 打印到 stdout
 *   node sdk/gen-config-snippet.mjs --out snippet.html
 *   ADS_CONFIG_JSON='{"adClient":"ca-pub-..."}' node sdk/gen-config-snippet.mjs
 *
 * 设计目的：ads.config.json 是唯一配置源，HTML 中的 window.__ADS_CONFIG__ 必须与之完全一致。
 * 通过本脚本生成注入片段，避免手抄导致漂移。每次修改 ads.config.json 后重新运行本脚本并替换 HTML 中的注入块。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const siteRoot = __dirname;

// 占位符判定：字符串全部由 x/X 组成，或带常见前缀（G- / ca-pub-）后全为 x/X
// （如 "G-XXXXXXXXXX"），表示“接入方尚未替换真实值”，生成注入片段时不应包含。
function isPlaceholder(v) {
  if (typeof v !== 'string') return false;
  const body = v.replace(/^(G-|ca-pub-)/, '');
  return body.length > 0 && /^[xX]+$/.test(body);
}

function stripPlaceholders(cfg) {
  const out = {};
  for (const k of Object.keys(cfg)) {
    const v = cfg[k];
    if (isPlaceholder(v)) continue;
    out[k] = v;
  }
  return out;
}

function loadCfg() {
  if (process.env.ADS_CONFIG_JSON) {
    return JSON.parse(process.env.ADS_CONFIG_JSON);
  }
  const cfgPath = join(siteRoot, 'ads.config.json');
  if (!existsSync(cfgPath)) {
    console.error('[gen-config-snippet] ads.config.json not found');
    process.exit(1);
  }
  return JSON.parse(readFileSync(cfgPath, 'utf8'));
}

function parseOutArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith('--out=')) return argv[i].slice('--out='.length);
  }
  return process.env.ADS_OUTPUT || undefined;
}

const cfg = stripPlaceholders(loadCfg());
const json = JSON.stringify(cfg, null, 2);
const snippet = `<script>\n  window.__ADS_CONFIG__ = ${json};\n</script>`;

const outPath = parseOutArg(process.argv.slice(2));
if (outPath) {
  const outDir = dirname(outPath);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  writeFileSync(outPath, snippet + '\n');
  console.log('[gen-config-snippet] wrote', outPath);
} else {
  process.stdout.write(snippet + '\n');
}
