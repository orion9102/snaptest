/**
 * gen-ads-txt.mjs — 从 ads.config.json 生成 ads.txt
 *
 * 用法：
 *   node sdk/gen-ads-txt.mjs                       # 默认读 sdk/ads.config.json，写 sdk/public/ads.txt
 *   ADS_CONFIG_JSON='{"adClient":"ca-pub-..."}' node sdk/gen-ads-txt.mjs
 *   ADS_OUTPUT=/path/to/ads.txt node sdk/gen-ads-txt.mjs   # 覆写输出路径
 *   node sdk/gen-ads-txt.mjs --out /path/to/ads.txt
 *
 * 也可作为模块导入：
 *   import { generateAdsTxt } from './gen-ads-txt.mjs';
 *   generateAdsTxt(cfg, '/path/to/ads.txt');
 *
 * 默认从脚本同目录的 ads.config.json 读取（如果存在）。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const siteRoot = __dirname;

// 占位符判定：字符串全部由 x/X 组成，或带常见前缀（G- / ca-pub-）后全为 x/X
// （如 "G-XXXXXXXXXX"），表示“接入方尚未替换真实值”，打包时不应使用。
function isPlaceholder(v) {
  if (typeof v !== 'string') return false;
  const body = v.replace(/^(G-|ca-pub-)/, '');
  return body.length > 0 && /^[xX]+$/.test(body);
}

export function generateAdsTxt(cfg, outPath) {
  if (!cfg || !cfg.adClient || isPlaceholder(cfg.adClient)) {
    throw new Error('[gen-ads-txt] adClient is missing or a placeholder (all-x). Please replace it in ads.config.json before generating ads.txt.');
  }
  const pub = cfg.adClient.replace(/^ca-/, '');
  const line = `google.com, ${pub}, DIRECT, f08c47fec0942fa0\n`;
  const target = outPath || join(siteRoot, 'public', 'ads.txt');
  const outDir = dirname(target);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  writeFileSync(target, line);
  console.log('[gen-ads-txt] wrote', target, ':', line.trim());
  return target;
}

function parseOutArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith('--out=')) return argv[i].slice('--out='.length);
  }
  return process.env.ADS_OUTPUT || undefined;
}

// CLI entrypoint
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  let cfg;
  if (process.env.ADS_CONFIG_JSON) {
    cfg = JSON.parse(process.env.ADS_CONFIG_JSON);
  } else {
    const cfgPath = join(siteRoot, 'ads.config.json');
    if (!existsSync(cfgPath)) {
      console.error('[gen-ads-txt] neither ADS_CONFIG_JSON nor ads.config.json found');
      process.exit(1);
    }
    cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  }

  const outPath = parseOutArg(process.argv.slice(2));
  try {
    generateAdsTxt(cfg, outPath);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
