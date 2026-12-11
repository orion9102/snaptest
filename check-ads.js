// 自动广告模式：页面没有手动广告位，只检查脚本是否加载成功。

(function () {
  const rows = [];

  function addRow(label, result, level) {
    rows.push({ label, result, level });
  }

  const scripts = Array.from(document.querySelectorAll('script[src]'));
  const adsenseScript = scripts.find(s => s.src.includes('pagead2.googlesyndication.com'));
  const client = adsenseScript
    ? new URL(adsenseScript.src).searchParams.get('client')
    : null;

  addRow(
    'AdSense 脚本 (adsbygoogle.js)',
    adsenseScript ? '已请求' : '页面中找不到该脚本',
    adsenseScript ? 'pass' : 'fail'
  );
  addRow(
    '发布商 ID',
    client || '脚本地址里没有 client 参数',
    client && client.startsWith('ca-pub-') ? 'pass' : 'fail'
  );
  addRow(
    '手动广告位 (ins.adsbygoogle)',
    document.querySelector('ins.adsbygoogle')
      ? '页面里还有手动广告位，自动广告模式下不需要'
      : '没有 — 符合自动广告模式',
    document.querySelector('ins.adsbygoogle') ? 'warn' : 'pass'
  );

  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  addRow(
    '当前域名',
    location.hostname + (isLocal ? ' — 本地环境，AdSense 不会投放' : ''),
    isLocal ? 'warn' : 'pass'
  );

  const tbody = document.querySelector('#diag-table tbody');
  tbody.innerHTML = rows.map(r =>
    `<tr><td>${r.label}</td><td class="${r.level}">${r.result}</td></tr>`
  ).join('');

  // 脚本是异步的，等一会儿再看全局对象有没有出现。
  setTimeout(() => {
    addRow(
      'window.adsbygoogle',
      typeof window.adsbygoogle !== 'undefined'
        ? '存在，脚本已执行'
        : '不存在 — 脚本被拦截、加载失败，或 pub-id 无效被拒',
      typeof window.adsbygoogle !== 'undefined' ? 'pass' : 'fail'
    );
    tbody.innerHTML = rows.map(r =>
      `<tr><td>${r.label}</td><td class="${r.level}">${r.result}</td></tr>`
    ).join('');
  }, 3000);
})();
