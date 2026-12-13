/**
 * check-config-drift.mjs — 检测 ads.config.json 与派生产物的漂移
 *
 * 检查项：
 *   1. sdk/public/ads.txt（若存在）内容必须与 ads.config.json 的 adClient 一致。
 *   2. website/ads.txt（若存在）内容必须与 ads.config.json 一致。
 *   3. 任意 HTML 文件中内联的 window.__ADS_CONFIG__ 必须与 ads.config.json 一致（JSON 深比较；
 *      占位符字段视为未配置，不参与比较，与 gen-config-snippet.mjs 剔除占位符的行为一致）。
 *
 * 用法：
 *   node sdk/check-config-drift.mjs            # 扫描仓库根
 *   node sdk/check-config-drift.mjs /path/to/project
 *
 * 退出码：0 = 无漂移；1 = 发现漂移或错误。
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'fs';
import { join, dirname, relative } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = process.argv[2] || join(__dirname, '..');
const sdkRoot = join(projectRoot, 'sdk');

let cfg;
const cfgPath = join(sdkRoot, 'ads.config.json');
if (!existsSync(cfgPath)) {
  console.error('[drift] ads.config.json not found at', cfgPath);
  process.exit(1);
}
const rawCfg = JSON.parse(readFileSync(cfgPath, 'utf8'));

// 占位符判定：字符串全部由 x/X 组成，或带常见前缀（G- / ca-pub-）后全为 x/X，
// 表示「接入方尚未替换真实值」。gen-config-snippet.mjs 生成注入片段时会剔除这些字段，
// 所以比较内联配置前做同样的剔除，否则文件里留占位符就会被误判为漂移。
function isPlaceholder(v) {
  if (typeof v !== 'string') return false;
  const body = v.replace(/^(G-|ca-pub-)/, '');
  return body.length > 0 && /^[xX]+$/.test(body);
}
function stripPlaceholders(c) {
  const out = {};
  for (const k of Object.keys(c)) {
    if (isPlaceholder(c[k])) continue;
    out[k] = c[k];
  }
  return out;
}

cfg = stripPlaceholders(rawCfg);

const expectedPub = rawCfg.adClient.replace(/^ca-/, '');
const expectedAdsTxt = `google.com, ${expectedPub}, DIRECT, f08c47fec0942fa0\n`;

let errors = 0;
function fail(msg) { console.error('[drift] FAIL:', msg); errors++; }
function ok(msg) { console.log('[drift] ok:', msg); }

// 1. ads.txt files
for (const p of [join(sdkRoot, 'public', 'ads.txt'), join(projectRoot, 'website', 'ads.txt')]) {
  if (!existsSync(p)) continue;
  const actual = readFileSync(p, 'utf8');
  if (actual !== expectedAdsTxt) {
    fail(`${relative(projectRoot, p)} drift: expected ${expectedAdsTxt.trim()}, got ${actual.trim()}`);
  } else {
    ok(`${relative(projectRoot, p)} matches ads.config.json`);
  }
}

// 2. HTML files containing window.__ADS_CONFIG__
function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (name.endsWith('.html')) out.push(full);
  }
}
const htmlFiles = [];
walk(projectRoot, htmlFiles);

const re = /window\.__ADS_CONFIG__\s*=\s*(\{[\s\S]*?\});/;
for (const f of htmlFiles) {
  const text = readFileSync(f, 'utf8');
  const m = text.match(re);
  if (!m) continue;
  // Skip documentation/example blocks: placeholders or non-JSON comments.
  const raw = m[1];
  if (/X{3,}/.test(raw) || /example\.com/.test(raw) || /同\s*ads\.config/.test(raw) || /同方式/.test(raw)) {
    // documentation example, not a real config — skip
    continue;
  }
  let parsed;
  try {
    parsed = new Function('return ' + raw)();
  } catch (e2) {
    // not a real config object (e.g. comment placeholder) — skip
    continue;
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.adClient) {
    // no real adClient → example/placeholder, skip
    continue;
  }
  // deep compare
  if (JSON.stringify(parsed) !== JSON.stringify(cfg)) {
    fail(`${relative(projectRoot, f)}: window.__ADS_CONFIG__ differs from ads.config.json`);
    // show diff keys
    for (const k of Object.keys(cfg)) {
      if (JSON.stringify(parsed && parsed[k]) !== JSON.stringify(cfg[k])) {
        console.error(`       field "${k}": html=${JSON.stringify(parsed && parsed[k])} config=${JSON.stringify(cfg[k])}`);
      }
    }
  } else {
    ok(`${relative(projectRoot, f)}: window.__ADS_CONFIG__ matches ads.config.json`);
  }
}

if (errors > 0) {
  console.error(`\n[drift] ${errors} drift issue(s) found.`);
  process.exit(1);
}
console.log('\n[drift] no drift detected.');
