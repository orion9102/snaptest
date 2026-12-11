// 检查广告脚本是否加载、广告位是否真的被填充。
// 结果同时写到每个广告位下方的状态标签和页面底部的诊断表。

(function () {
  const rows = [];

  function addRow(label, result, level) {
    rows.push({ label, result, level });
  }

  // 1. 脚本资源是否加载成功
  const scripts = Array.from(document.querySelectorAll('script[src]'));
  const gptScript = scripts.find(s => s.src.includes('securepubads.g.doubleclick.net'));
  const adsenseScript = scripts.find(s => s.src.includes('pagead2.googlesyndication.com'));

  addRow(
    'GPT 脚本 (gpt.js)',
    gptScript ? '已请求' : '页面中找不到该脚本',
    gptScript ? 'pass' : 'fail'
  );
  addRow(
    'AdSense 脚本 (adsbygoogle.js)',
    adsenseScript ? '已请求' : '页面中找不到该脚本',
    adsenseScript ? 'pass' : 'fail'
  );

  // 2. 全局对象是否存在（脚本被拦截时不会出现）
  addRow(
    'window.googletag',
    typeof window.googletag === 'object' ? '存在' : '不存在 — 脚本被拦截或加载失败',
    typeof window.googletag === 'object' ? 'pass' : 'fail'
  );
  addRow(
    'window.adsbygoogle',
    typeof window.adsbygoogle !== 'undefined'
      ? '存在'
      : '不存在 — 脚本被拦截、加载失败，或 pub-id 无效被拒',
    typeof window.adsbygoogle !== 'undefined' ? 'pass' : 'fail'
  );

  // 3. 当前域名
  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  addRow(
    '当前域名',
    location.hostname + (isLocal ? ' — 本地环境，AdSense 不会投放' : ''),
    isLocal ? 'warn' : 'pass'
  );

  function renderTable() {
    const tbody = document.querySelector('#diag-table tbody');
    tbody.innerHTML = rows.map(r =>
      `<tr><td>${r.label}</td><td class="${r.level}">${r.result}</td></tr>`
    ).join('');
  }
  renderTable();

  // 4. 轮询广告位是否被填充
  //    GPT 会往广告位 div 里塞一个 iframe；AdSense 会给 ins 打上 data-ad-status。
  function inspectSlot(el) {
    if (!el) return { state: 'missing' };
    const iframe = el.querySelector('iframe');
    const status = el.getAttribute('data-ad-status'); // AdSense: filled / unfilled
    if (iframe && iframe.clientHeight > 0) {
      // AdSense 在测试模式或无效 pub-id 下会返回一个空白 iframe，
      // 只有 data-ad-status="filled" 才算真正填充了广告。
      if (el.tagName === 'INS' && status !== 'filled') {
        return status === 'unfilled'
          ? { state: 'unfilled', via: 'data-ad-status' }
          : { state: 'blank', via: '空白 iframe ' + iframe.clientWidth + '×' + iframe.clientHeight };
      }
      return { state: 'filled', via: 'iframe' };
    }
    if (status === 'filled') return { state: 'filled', via: 'data-ad-status' };
    if (status === 'unfilled') return { state: 'unfilled', via: 'data-ad-status' };
    return { state: 'pending' };
  }

  function setBadge(slotId, info) {
    const badge = document.querySelector(`[data-status-for="${slotId}"]`);
    if (!badge) return;
    badge.classList.remove('ok', 'bad');
    if (info.state === 'filled') {
      badge.textContent = `已展示广告（${info.via}）`;
      badge.classList.add('ok');
    } else if (info.state === 'unfilled') {
      badge.textContent = '广告未填充（请求已发出但没有返回广告）';
      badge.classList.add('bad');
    } else if (info.state === 'blank') {
      badge.textContent = '返回了空白 iframe（无效 pub-id 或未审核域名，没有广告素材）';
      badge.classList.add('bad');
    } else if (info.state === 'missing') {
      badge.textContent = '找不到广告位元素';
      badge.classList.add('bad');
    } else {
      badge.textContent = '检测中…';
    }
  }

  const targets = [
    { id: 'gpt-slot-1', el: document.getElementById('gpt-slot-1') },
    { id: 'gpt-slot-2', el: document.getElementById('gpt-slot-2') },
    { id: 'adsense',    el: document.querySelector('ins.adsbygoogle') },
  ];

  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    let allSettled = true;
    targets.forEach(t => {
      const info = inspectSlot(t.el);
      setBadge(t.id, info);
      if (info.state === 'pending') allSettled = false;
    });
    if (allSettled || tries >= 20) { // 最多等约 10 秒
      clearInterval(timer);
      summarize();
    }
  }, 500);

  function summarize() {
    const events = window.__gptEvents || [];
    targets.forEach(t => {
      const info = inspectSlot(t.el);
      const label = t.id === 'adsense' ? 'AdSense 广告位' : `GPT 广告位 ${t.id}`;
      const evt = events.find(e => e.slot === t.id);
      if (info.state === 'filled') {
        addRow(label, '已展示广告', 'pass');
      } else if (evt && evt.isEmpty) {
        addRow(label, '请求已返回，但没有匹配的广告（isEmpty）', 'fail');
        setBadge(t.id, { state: 'unfilled' });
      } else if (info.state === 'blank') {
        addRow(label, '返回空白 iframe，没有广告素材（' + info.via + '）', 'fail');
      } else if (info.state === 'unfilled') {
        addRow(label, '请求成功，但没有返回广告', 'fail');
      } else {
        addRow(label, '超时仍未填充 — 脚本可能被广告拦截插件屏蔽', 'fail');
      }
    });
    renderTable();
  }
})();
