/*!
 * Fake Traffic Detector v2.2
 * 假量甄别：Google 官方爬虫白名单 + 同步本地/DOM 蜜罐 + 异步网络探测，多节点聚合评分。
 *
 * 节点：
 *   - crawler-whitelist : Google 官方爬虫 UA 白名单（同步 0ms，第 0 层，直接放行）
 *   - automation        : 自动化浏览器/爬虫识别（同步，排除 Android WebView/App 内置浏览器误判）
 *   - consistency       : UA-CH/WebGL/屏幕几何一致性（同步）
 *   - honeypot          : DOM 蜜罐诱饵（同步）
 *   - webrtc           : WebRTC ICE 候选与 HTTP 出口 IP 比对（异步）
 *   - edge-ip          : 边缘接口机房/ASN/边缘标记检测（异步，替换 datacenter-ip）
 *
 * 配置项：
 *   nodes              - 要执行的节点名数组
 *   stunServers        - 透传给 webrtc 节点
 *   turnServers        - 可选 TURN 服务器
 *   timeoutMs          - ICE 收集超时（毫秒）
 *   clientIpEndpoint   - 透传给 webrtc 节点
 *   fallbackIpApis     - 透传给 webrtc 节点
 *   edgeIpEndpoint     - 边缘 IP 探测地址（/cdn-cgi/trace 或 JSON {ip,isDatacenter,asn}）
 *   datacenterIpEndpoint - 兼容别名，映射到 edgeIpEndpoint
 *   cacheTtlMs         - 会话缓存 TTL（毫秒），0 禁用
 */
(function (global) {
  'use strict';

  var verboseLogs = (function () {
    try {
      var q = (global.location && (global.location.search || '')) +
              (global.location && (global.location.hash || ''));
      if (/[?&]ad_debug=1/.test(q) || /[?&]ft_debug=1/.test(q)) return true;
      if (/[?&]ad_debug=0/.test(q) || /[?&]ft_debug=0/.test(q)) return false;
    } catch (e) {}
    var adsCfg = global.__ADS_CONFIG__;
    if (adsCfg && (adsCfg.adDebug === true || adsCfg.adLogsEnabled === true ||
        adsCfg.fakeTrafficDebug === true || adsCfg.fakeTrafficLogsEnabled === true)) return true;
    return false;
  })();

  function ftLog() {
    if (!verboseLogs || !global.console || !global.console.log) return;
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[TLGDH]');
    global.console.log.apply(global.console, args);
  }
  function ftWarn() {
    if (!verboseLogs || !global.console || !global.console.warn) return;
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[TLGDH]');
    global.console.warn.apply(global.console, args);
  }

  var DEFAULTS = {
    nodes: ['crawler-whitelist', 'automation', 'consistency', 'honeypot', 'webrtc', 'edge-ip'],
    stunServers: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
    turnServers: [],
    timeoutMs: 3000,
    clientIpEndpoint: null,
    fallbackIpApis: ['https://api.ipify.org?format=json', 'https://api64.ipify.org?format=json'],
    edgeIpEndpoint: null,
    datacenterIpEndpoint: '/api/datacenter-ip',
    cacheTtlMs: 600000
  };

  /* ---------- 工具函数 ---------- */
  function normalizeIp(ip) {
    if (!ip) return '';
    ip = String(ip).trim().toLowerCase();
    if (ip.indexOf('::ffff:') === 0) ip = ip.slice(7);
    if (ip.charAt(0) === '[' && ip.charAt(ip.length - 1) === ']') ip = ip.slice(1, -1);
    return ip;
  }
  function ipFamily(ip) {
    if (!ip) return 0;
    return ip.indexOf(':') !== -1 ? 6 : 4;
  }
  function isPrivateIp(ip) {
    if (!ip) return false;
    ip = normalizeIp(ip);
    if (ip.slice(-6) === '.local') return true;
    var v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
      var a = +v4[1], b = +v4[2];
      if (a === 10) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      return false;
    }
    if (ip === '::1') return true;
    if (ip.indexOf('fe80:') === 0) return true;
    if (ip.indexOf('fc') === 0 || ip.indexOf('fd') === 0) return true;
    return false;
  }
  function parseCandidateString(s) {
    var out = { address: null, port: null, type: 'unknown', protocol: 'unknown' };
    if (!s || typeof s !== 'string') return out;
    var parts = s.split(' ');
    if (parts.length < 8) return out;
    out.protocol = (parts[2] || '').toLowerCase();
    out.address = parts[4] || null;
    out.port = parts[5] ? parseInt(parts[5], 10) : null;
    var typIdx = parts.indexOf('typ');
    if (typIdx !== -1 && parts[typIdx + 1]) out.type = parts[typIdx + 1].toLowerCase();
    var raddrIdx = parts.indexOf('raddr');
    if (raddrIdx !== -1 && parts[raddrIdx + 1]) out.relatedAddress = parts[raddrIdx + 1];
    var rportIdx = parts.indexOf('rport');
    if (rportIdx !== -1 && parts[rportIdx + 1]) out.relatedPort = parseInt(parts[rportIdx + 1], 10);
    return out;
  }
  function parseCandidate(cand) {
    var info = {
      foundation: cand.foundation || null,
      component: cand.component || null,
      protocol: (cand.protocol || '').toLowerCase() || null,
      priority: cand.priority || null,
      address: cand.address || null,
      port: cand.port || null,
      type: (cand.type || '').toLowerCase() || 'unknown',
      relatedAddress: cand.relatedAddress || null,
      relatedPort: cand.relatedPort || null,
      usernameFragment: cand.usernameFragment || null
    };
    if (!info.address || info.type === 'unknown') {
      var parsed = parseCandidateString(cand.candidate);
      if (!info.address) info.address = parsed.address;
      if (info.type === 'unknown') info.type = parsed.type;
      if (!info.protocol) info.protocol = parsed.protocol;
      if (!info.relatedAddress) info.relatedAddress = parsed.relatedAddress;
      if (!info.relatedPort) info.relatedPort = parsed.relatedPort;
    }
    return info;
  }
  function unique(arr) {
    var seen = {}, out = [];
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i];
      if (!v) continue;
      if (seen[v]) continue;
      seen[v] = true;
      out.push(v);
    }
    return out;
  }

  /* ---------- honeypot 状态 ---------- */
  var _honeypotTriggered = false;
  var _honeypotInjected = false;
  function triggerHoneypot() {
    _honeypotTriggered = true;
    try { if (global.__ADS_SDK__) global.__ADS_SDK__.applyFakeTrafficLevel && global.__ADS_SDK__.applyFakeTrafficLevel('high'); } catch (e) {}
  }

  /* ---------- honeypot 自动诱饵注入 ---------- */
  function bindHoneypot(el, onTrigger) {
    if (!el || typeof el.addEventListener !== 'function') return;
    el.addEventListener('click', function (e) {
      try { e.preventDefault(); } catch (_) {}
      try { e.stopPropagation(); } catch (_) {}
      if (typeof onTrigger === 'function') onTrigger();
    }, { passive: false });
  }
  function initHoneypot(options) {
    if (_honeypotInjected) return;
    try {
      var doc = global.document;
      if (!doc || !doc.body) return;
      _honeypotInjected = true;
      var cfg = options || {};
      if (cfg.autoInject === false) return;
      var onTrigger = cfg.onTrigger || triggerHoneypot;
      // 若页面指定了自定义诱饵选择器，仅绑定现有元素
      if (cfg.selector) {
        var els = doc.querySelectorAll(cfg.selector);
        for (var i = 0; i < els.length; i++) bindHoneypot(els[i], onTrigger);
        ftLog('honeypot 已绑定自定义诱饵选择器：' + cfg.selector);
        return;
      }
      // 否则在页面中自动注入一个对正常用户不可见的隐藏诱饵链接
      var a = doc.createElement('a');
      a.href = cfg.href || '#';
      a.textContent = cfg.text || '特价优惠';
      a.style.cssText = 'position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;opacity:0;';
      a.setAttribute('aria-hidden', 'true');
      a.setAttribute('tabindex', '-1');
      a.setAttribute('rel', 'nofollow noopener');
      bindHoneypot(a, onTrigger);
      doc.body.appendChild(a);
      ftLog('honeypot 诱饵已自动注入');
    } catch (e) {
      ftWarn('honeypot 自动注入失败：' + (e && e.message ? e.message : e));
    }
  }

  /* ---------- WebRTC 节点 (沿用) ---------- */
  function gatherIceCandidates(options) {
    return new Promise(function (resolve) {
      var startTime = Date.now();
      var candidates = [];
      var firstSrflxAt = null;
      var firstHostAt = null;
      var closed = false;
      var finishedByTimeout = false;
      var timeoutHandle = null;
      var pc = null;
      if (typeof global.RTCPeerConnection === 'undefined') {
        ftWarn('[webrtc] WebRTC 被拦截/不可用：RTCPeerConnection 不存在');
        resolve({ error: 'RTCPeerConnection 不可用', candidates: [], firstSrflxAt: null, firstHostAt: null, durationMs: 0, timedOut: false });
        return;
      }
      function finish(byTimeout) {
        if (closed) return;
        closed = true;
        finishedByTimeout = !!byTimeout;
        if (timeoutHandle) clearTimeout(timeoutHandle);
        // 延迟关闭连接：gathering 完成的瞬间关闭会让部分浏览器报
        // "The RTCPeerConnection's signalingState is 'closed'"，推迟到当前回调栈结束后再关
        var toClose = pc;
        setTimeout(function () { try { toClose.close(); } catch (_) {} }, 0);
        resolve({ candidates: candidates, firstSrflxAt: firstSrflxAt, firstHostAt: firstHostAt, durationMs: Date.now() - startTime, timedOut: finishedByTimeout });
      }
      var iceServers = (options.stunServers || []).map(function (u) { return { urls: u }; });
      (options.turnServers || []).forEach(function (t) { iceServers.push(typeof t === 'string' ? { urls: t } : t); });
      try { pc = new global.RTCPeerConnection({ iceServers: iceServers, iceTransportPolicy: 'all' }); }
      catch (e) {
        ftWarn('[webrtc] RTCPeerConnection 创建失败：' + e.message);
        resolve({ error: 'RTCPeerConnection 创建失败: ' + e.message, candidates: [], firstSrflxAt: null, firstHostAt: null, durationMs: 0, timedOut: false });
        return;
      }
      pc.onicecandidate = function (event) {
        if (event.candidate) {
          var info = parseCandidate(event.candidate);
          info.arrivedAtMs = Date.now() - startTime;
          if (info.type === 'srflx' && firstSrflxAt === null) firstSrflxAt = info.arrivedAtMs;
          if (info.type === 'host' && firstHostAt === null) firstHostAt = info.arrivedAtMs;
          candidates.push(info);
        } else { finish(false); }
      };
      pc.onicegatheringstatechange = function () {
        if (pc.iceGatheringState === 'complete') finish(false);
      };
      try { pc.createDataChannel('probe'); } catch (e) {}
      pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer); })
        .catch(function () { finish(false); });
      timeoutHandle = setTimeout(function () { finish(true); }, options.timeoutMs);
    });
  }
  function getHttpExitIp(options) {
    var endpoint = options.clientIpEndpoint || options.edgeIpEndpoint;
    // edgeIpEndpoint 仅用于机房检测，HTTP 出口 IP 仍走 clientIpEndpoint / 公共 API
    var clientEndpoint = options.clientIpEndpoint;
    if (!clientEndpoint) {
      var apis = options.fallbackIpApis || [];
      var chain = Promise.reject();
      apis.forEach(function (url) {
        chain = chain.catch(function () {
          return fetch(url, { cache: 'no-store', credentials: 'omit' })
            .then(function (resp) { if (!resp.ok) throw new Error('status ' + resp.status); return resp.text(); })
            .then(function (text) {
              var ip; try { var j = JSON.parse(text); ip = j.ip || j.query || j.origin; } catch (_) { ip = text.trim(); }
              if (!ip) throw new Error('empty');
              return { ip: ip, source: 'public-api', api: url };
            });
        });
      });
      return chain.catch(function () { return { ip: null, source: null, error: '无法获取 HTTP 出口 IP' }; });
    }
    return fetch(clientEndpoint, { cache: 'no-store', credentials: 'omit', mode: 'cors' })
      .then(function (resp) { if (!resp.ok) throw new Error('status ' + resp.status); return resp.json(); })
      .then(function (data) {
        if (data && data.ip) return { ip: data.ip, source: 'server-endpoint', raw: data };
        throw new Error('empty response');
      })
      .catch(function () {
        var apis = options.fallbackIpApis || [];
        var chain = Promise.reject();
        apis.forEach(function (url) {
          chain = chain.catch(function () {
            return fetch(url, { cache: 'no-store', credentials: 'omit' })
              .then(function (resp) { if (!resp.ok) throw new Error('status ' + resp.status); return resp.text(); })
              .then(function (text) {
                var ip; try { var j = JSON.parse(text); ip = j.ip || j.query || j.origin; } catch (_) { ip = text.trim(); }
                if (!ip) throw new Error('empty');
                return { ip: ip, source: 'public-api', api: url };
              });
          });
        });
        return chain.catch(function () { return { ip: null, source: null, error: '无法获取 HTTP 出口 IP' }; });
      });
  }
  function analyze(iceResult, httpIp, httpSource) {
    var findings = [];
    var score = 0;
    var candidates = iceResult.candidates || [];
    var srflx = candidates.filter(function (c) { return c.type === 'srflx'; });
    var host = candidates.filter(function (c) { return c.type === 'host'; });
    var relay = candidates.filter(function (c) { return c.type === 'relay'; });
    var srflxIps = unique(srflx.map(function (c) { return normalizeIp(c.address); }));
    var hostIps = unique(host.map(function (c) { return normalizeIp(c.address); }));
    var relayIps = unique(relay.map(function (c) { return normalizeIp(c.address); }));
    var httpIpNorm = normalizeIp(httpIp);
    if (httpIpNorm && srflxIps.length > 0) {
      var httpFam = ipFamily(httpIpNorm);
      var sameFam = srflxIps.filter(function (ip) { return ipFamily(ip) === httpFam; });
      if (sameFam.length === 0) {
        findings.push({ code: 'IP_FAMILY_MISMATCH', level: 'info', message: '协议族不同，无法直接比对', data: { srflxIps: srflxIps, httpIp: httpIpNorm } });
      } else if (sameFam.indexOf(httpIpNorm) !== -1) {
        findings.push({ code: 'IP_CONSISTENT', level: 'info', message: '出口一致（' + httpIpNorm + '）', data: { httpIp: httpIpNorm, srflxIps: srflxIps } });
      } else {
        findings.push({ code: 'IP_MISMATCH', level: 'high', message: 'WebRTC 公网出口与 HTTP 出口不一致', data: { srflxIps: sameFam, httpIp: httpIpNorm } });
        score += 60;
      }
    }
    if (candidates.length > 0 && srflxIps.length === 0) {
      findings.push({ code: 'NO_SRFLX', level: 'medium', message: '有 host 候选但无 srflx，UDP 可能被阻断', data: { timedOut: iceResult.timedOut, hostIps: hostIps } });
      score += 25;
    }
    var srflxPrivate = srflxIps.filter(function (ip) { return isPrivateIp(ip) && ip.slice(-6) !== '.local'; });
    if (srflxPrivate.length > 0) {
      findings.push({ code: 'SRFLX_PRIVATE_IP', level: 'high', message: 'srflx 候选出现私有 IP：' + srflxPrivate.join(', '), data: { srflxPrivate: srflxPrivate } });
      score += 40;
    }
    var rawPrivateHost = hostIps.filter(function (ip) { return /^\d+\.\d+\.\d+\.\d+$/.test(ip) && isPrivateIp(ip); });
    if (rawPrivateHost.length > 0) {
      findings.push({ code: 'RAW_PRIVATE_HOST', level: 'low', message: 'host 候选暴露内网 IP：' + rawPrivateHost.join(', '), data: { rawPrivateHost: rawPrivateHost } });
      score += 10;
    }
    if (iceResult.firstSrflxAt !== null && iceResult.firstHostAt !== null) {
      var gap = iceResult.firstSrflxAt - iceResult.firstHostAt;
      if (gap >= 0 && gap < 5) {
        findings.push({ code: 'SRFLX_TOO_FAST', level: 'low', message: 'srflx 出现过快，gap=' + gap + 'ms', data: { gapMs: gap } });
        score += 8;
      }
    }
    if (relayIps.length > 0) {
      findings.push({ code: 'TURN_RELAY', level: 'info', message: '检测到 ' + relay.length + ' 个 relay 候选', data: { relayIps: relayIps } });
    }
    var level;
    if (candidates.length === 0) {
      level = 'inconclusive';
      findings.push({ code: 'NO_CANDIDATES', level: 'medium', message: '未收集到 ICE 候选' + (iceResult.error ? '（' + iceResult.error + '）' : '') });
    } else {
      if (score >= 50) level = 'high';
      else if (score >= 20) level = 'medium';
      else if (score > 0) level = 'low';
      else level = 'clean';
    }
    return {
      level: level,
      score: score,
      findings: findings,
      summary: { httpIp: httpIpNorm || null, httpIpSource: httpSource || null, srflxIps: srflxIps, hostIps: hostIps, relayIps: relayIps, candidateCount: candidates.length, firstSrflxAtMs: iceResult.firstSrflxAt, firstHostAtMs: iceResult.firstHostAt, durationMs: iceResult.durationMs, timedOut: iceResult.timedOut },
      candidates: candidates
    };
  }
  function detectWebRTC(options) {
    var startedAt = Date.now();
    return Promise.all([getHttpExitIp(options), gatherIceCandidates(options)])
      .then(function (results) {
        var httpRes = results[0];
        var iceRes = results[1];
        if (iceRes.error) ftWarn('[webrtc] ICE 收集异常：' + iceRes.error);
        var analysis = analyze(iceRes, httpRes.ip, httpRes.source);
        analysis.http = httpRes;
        var node = { name: 'webrtc', level: analysis.level, score: analysis.score, findings: analysis.findings, summary: analysis.summary, http: analysis.http, candidates: analysis.candidates };
        return node;
      });
  }

  /* ---------- automation 节点 (含 WebView 豁免) ---------- */
  function detectAutomation(options) {
    return new Promise(function (resolve) {
      var findings = [];
      var score = 0;
      var signals = [];
      try {
        if (!global.navigator) {
          resolve({ name: 'automation', level: 'inconclusive', score: 0, findings: [{ code: 'NO_NAVIGATOR', level: 'medium', message: 'navigator 不可用', data: {} }], summary: { implemented: true, error: 'no-navigator' } });
          return;
        }
        var nav = global.navigator;
        var win = global;
        var doc = global.document || {};
        try {
          if (nav.webdriver === true) {
            findings.push({ code: 'WEBDRIVER', level: 'high', message: 'navigator.webdriver === true', data: {} });
            score += 50; signals.push('webdriver');
          }
        } catch (e) {}
        try {
          var ua = String(nav.userAgent || '');
          var matched = []; var strongUa = false;
          var uaPatterns = [
            { re: /HeadlessChrome/i, strong: true }, { re: /PhantomJS/i, strong: true },
            { re: /Selenium/i, strong: true }, { re: /Puppeteer/i, strong: true },
            { re: /Playwright/i, strong: true }, { re: /webdriver/i, strong: true },
            { re: /SlimerJS/i, strong: true }, { re: /Nightmare/i, strong: true },
            { re: /\bbot\b/i, strong: false }, { re: /crawler/i, strong: false },
            { re: /spider/i, strong: false }
          ];
          uaPatterns.forEach(function (p) { if (p.re.test(ua)) { matched.push(p.re.source); if (p.strong) strongUa = true; } });
          if (matched.length) {
            findings.push({ code: 'AUTOMATION_UA', level: strongUa ? 'high' : 'medium', message: 'UA 命中自动化/爬虫特征', data: { ua: ua, matched: matched } });
            score += strongUa ? 40 : 20; signals.push('ua');
          }
        } catch (e) {}
        try {
          var strongGlobals = ['_phantom', '__nightmare', 'callPhantom', '_selenium', '__webdriver_evaluate', '__selenium_evaluate', '__fxdriver_evaluate', '__driver_evaluate', '_WEBDRIVER_ELEM_CACHE', 'domAutomation', 'domAutomationController'];
          var foundGlobals = strongGlobals.filter(function (g) { try { return win[g] !== undefined; } catch (e2) { return false; } });
          if (foundGlobals.length) {
            findings.push({ code: 'AUTOMATION_GLOBALS', level: 'high', message: '检测到自动化框架全局变量：' + foundGlobals.join(', '), data: { globals: foundGlobals } });
            score += 45; signals.push('globals');
          }
        } catch (e) {}
        try {
          var uaStr = String(nav.userAgent || '');
          var isChrome = /Chrome/.test(uaStr) && !/Edge|Edg|OPR/.test(uaStr);
          var isWebView = /;\s*wv\b/i.test(uaStr) || /FBAN\//i.test(uaStr) || /FBAV\//i.test(uaStr) || /BytedanceWebview/i.test(uaStr) || /MicroMessenger/i.test(uaStr);
          if (isChrome && !win.chrome && !isWebView) {
            findings.push({ code: 'MISSING_CHROME', level: 'medium', message: 'Chrome UA 但 window.chrome 缺失', data: {} });
            score += 20; signals.push('missing-chrome');
          }
        } catch (e) {}
        try {
          var pluginCount = (nav.plugins && typeof nav.plugins.length === 'number') ? nav.plugins.length : 0;
          if (pluginCount === 0) {
            findings.push({ code: 'NO_PLUGINS', level: 'low', message: 'navigator.plugins 为空', data: { pluginCount: pluginCount } });
            score += 10; signals.push('no-plugins');
          }
        } catch (e) {}
        try {
          var langs = nav.languages;
          if (!langs || !langs.length) {
            findings.push({ code: 'NO_LANGUAGES', level: 'low', message: 'navigator.languages 为空', data: {} });
            score += 10; signals.push('no-languages');
          }
        } catch (e) {}
        try {
          if (win.outerWidth === 0 || win.outerHeight === 0) {
            findings.push({ code: 'ZERO_OUTER_DIM', level: 'medium', message: 'window.outerWidth/Height 为 0', data: { outerWidth: win.outerWidth, outerHeight: win.outerHeight } });
            score += 25; signals.push('zero-outer');
          }
        } catch (e) {}
        try {
          if (typeof doc.hasFocus === 'function' && !doc.hasFocus()) {
            findings.push({ code: 'NO_FOCUS', level: 'low', message: 'document.hasFocus() 为 false', data: {} });
            score += 5; signals.push('no-focus');
          }
        } catch (e) {}
        try {
          if (typeof nav.deviceMemory !== 'undefined' && (nav.deviceMemory === 0)) {
            findings.push({ code: 'ZERO_DEVICE_MEMORY', level: 'low', message: 'navigator.deviceMemory 为 0', data: { deviceMemory: nav.deviceMemory } });
            score += 8; signals.push('zero-device-memory');
          }
        } catch (e) {}
        var level;
        if (findings.length === 0) level = 'clean';
        else if (score >= 50) level = 'high';
        else if (score >= 20) level = 'medium';
        else if (score > 0) level = 'low';
        else level = 'clean';
        resolve({ name: 'automation', level: level, score: score, findings: findings, summary: { implemented: true, signalCount: findings.length, signals: signals, score: score } });
      } catch (e) {
        ftWarn('[automation] 节点异常：' + (e && e.message ? e.message : e));
        resolve({ name: 'automation', level: 'inconclusive', score: 0, findings: [{ code: 'NODE_ERROR', level: 'medium', message: (e && e.message) ? e.message : String(e), data: {} }], summary: { error: true } });
      }
    });
  }

  /* ---------- consistency 节点 ---------- */
  function getWebGLRenderer() {
    try {
      var canvas = (typeof document !== 'undefined') ? document.createElement('canvas') : null;
      if (!canvas) return null;
      var gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl) return null;
      var debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) return gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      return gl.getParameter(gl.RENDERER);
    } catch (e) { return null; }
  }
  function detectConsistency(options) {
    return new Promise(function (resolve) {
      var findings = [];
      var score = 0;
      var signals = [];
      try {
        var nav = global.navigator || {};
        var win = global;
        // UA vs userAgentData
        try {
          if (nav.userAgentData && typeof nav.userAgentData.getHighEntropyValues === 'function') {
            // 同步无法 await；仅做平台字符串对比（弱信号）
          }
        } catch (e) {}
        try {
          var ua = String(nav.userAgent || '');
          var platform = String(nav.platform || '');
          var uaClaimsWindows = /Windows/i.test(ua);
          var platformClaimsWin = /Win/i.test(platform);
          if (uaClaimsWindows !== platformClaimsWin && platform) {
            findings.push({ code: 'UA_CH_MISMATCH', level: 'high', message: 'UA 声明的 OS 与 navigator.platform 不一致', data: { ua: ua, platform: platform } });
            score += 30; signals.push('ua-ch-mismatch');
          }
        } catch (e) {}
        // WebGL renderer
        try {
          var renderer = getWebGLRenderer();
          if (renderer) {
            if (/SwiftShader|llvmpipe|Software Rasterizer|Mesa OffScreen/i.test(String(renderer))) {
              findings.push({ code: 'VIRTUAL_WEBGL', level: 'high', message: 'WebGL 渲染器为虚拟/软件渲染：' + renderer, data: { renderer: renderer } });
              score += 30; signals.push('virtual-webgl');
            }
          } else {
            findings.push({ code: 'NO_WEBGL_CONTEXT', level: 'low', message: 'WebGL 上下文不可用', data: {} });
            score += 5; signals.push('no-webgl');
          }
        } catch (e) {}
        // 屏幕几何
        try {
          var screen = global.screen || {};
          if (screen.availWidth && screen.width && screen.availWidth > screen.width) {
            findings.push({ code: 'SCREEN_GEOMETRY_INVALID', level: 'low', message: '可用屏幕宽大于物理屏幕宽', data: { availWidth: screen.availWidth, width: screen.width } });
            score += 5; signals.push('screen-geometry');
          }
          if (typeof screen.colorDepth !== 'undefined' && screen.colorDepth !== 0 && screen.colorDepth < 8) {
            findings.push({ code: 'SCREEN_GEOMETRY_INVALID', level: 'low', message: '色深异常：' + screen.colorDepth, data: { colorDepth: screen.colorDepth } });
            score += 5; signals.push('screen-colordepth');
          }
        } catch (e) {}
        var level;
        if (findings.length === 0) level = 'clean';
        else if (score >= 50) level = 'high';
        else if (score >= 20) level = 'medium';
        else if (score > 0) level = 'low';
        else level = 'clean';
        resolve({ name: 'consistency', level: level, score: score, findings: findings, summary: { implemented: true, signalCount: findings.length, signals: signals, score: score } });
      } catch (e) {
        resolve({ name: 'consistency', level: 'inconclusive', score: 0, findings: [{ code: 'NODE_ERROR', level: 'medium', message: (e && e.message) ? e.message : String(e), data: {} }], summary: { error: true } });
      }
    });
  }

  /* ---------- crawler-whitelist 节点 ---------- */
  function detectCrawlerWhitelist(options) {
    return new Promise(function (resolve) {
      try {
        var ua = String((global.navigator && global.navigator.userAgent) || '');
        var isWhitelist = /Mediapartners-Google|AdsBot-Google|Googlebot|Google-Display-Ads-Bot/i.test(ua);
        if (isWhitelist) {
          resolve({ name: 'crawler-whitelist', level: 'whitelist', score: 0, isCrawlerWhitelist: true, findings: [{ code: 'CRAWLER_WHITELIST', level: 'info', message: 'Google 官方爬虫 UA 命中，直接放行', data: { ua: ua } }], summary: { implemented: true, whitelist: true } });
        } else {
          resolve({ name: 'crawler-whitelist', level: 'clean', score: 0, isCrawlerWhitelist: false, findings: [], summary: { implemented: true, whitelist: false } });
        }
      } catch (e) {
        resolve({ name: 'crawler-whitelist', level: 'inconclusive', score: 0, isCrawlerWhitelist: false, findings: [{ code: 'NODE_ERROR', level: 'medium', message: (e && e.message) ? e.message : String(e), data: {} }], summary: { error: true } });
      }
    });
  }

  /* ---------- honeypot 节点 ---------- */
  function detectHoneypot(options) {
    return new Promise(function (resolve) {
      if (_honeypotTriggered) {
        resolve({ name: 'honeypot', level: 'high', score: 60, findings: [{ code: 'HONEYPOT_CLICKED', level: 'critical', message: '蜜罐诱饵被触发', data: {} }], summary: { triggered: true } });
      } else {
        resolve({ name: 'honeypot', level: 'clean', score: 0, findings: [], summary: { triggered: false } });
      }
    });
  }

  /* ---------- edge-ip 节点 (替换 datacenter-ip) ---------- */
  function parseCdnCgiTrace(text) {
    var out = { ip: null, isDatacenter: false, asn: null };
    if (!text || typeof text !== 'string') return out;
    var lines = text.split(/\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      var m = line.match(/^ip=(.+)$/);
      if (m) out.ip = m[1].trim();
      var m2 = line.match(/^is_dc_ip=(.+)$/i) || line.match(/^__EDGE_BOT_FLAG__=(.+)$/i);
      if (m2) {
        var v = m2[1].trim().toLowerCase();
        out.isDatacenter = (v === '1' || v === 'true' || v === 'yes');
      }
    }
    // Cookie 标记
    try {
      if (global.document && global.document.cookie) {
        if (/is_dc_ip=1/.test(global.document.cookie) || /__EDGE_BOT_FLAG__=true/.test(global.document.cookie)) out.isDatacenter = true;
      }
    } catch (e) {}
    try {
      if (global.window && global.window.__EDGE_BOT_FLAG__ === true) out.isDatacenter = true;
    } catch (e) {}
    return out;
  }
  function detectEdgeIp(options) {
    var endpoint = options.edgeIpEndpoint || options.datacenterIpEndpoint;
    // 兼容：若 endpoint 为 /api/datacenter-ip（旧占位），直接 inconclusive
    return new Promise(function (resolve) {
      if (!endpoint) {
        // 无 endpoint：尝试 window.__EDGE_BOT_FLAG__ / cookie
        var isDc = false;
        try { if (global.window && global.window.__EDGE_BOT_FLAG__ === true) isDc = true; } catch (e) {}
        try { if (global.document && global.document.cookie && (/is_dc_ip=1/.test(global.document.cookie))) isDc = true; } catch (e) {}
        if (isDc) {
          resolve({ name: 'edge-ip', level: 'high', score: 40, findings: [{ code: 'EDGE_DC_IP', level: 'high', message: '边缘标记指示机房 IP', data: {} }], summary: { implemented: true, edge: true } });
        } else {
          resolve({ name: 'edge-ip', level: 'inconclusive', score: 0, findings: [{ code: 'EDGE_IP_UNAVAILABLE', level: 'info', message: '未配置边缘接口', data: {} }], summary: { implemented: true, unavailable: true } });
        }
        return;
      }
      // /cdn-cgi/trace 或自定义
      var fetchPromise;
      if (endpoint.indexOf('cdn-cgi/trace') !== -1) {
        fetchPromise = fetch(endpoint, { cache: 'no-store', credentials: 'omit' }).then(function (r) { return r.text(); }).then(function (t) { return parseCdnCgiTrace(t); });
      } else {
        fetchPromise = fetch(endpoint, { cache: 'no-store', credentials: 'omit' }).then(function (r) { return r.json(); }).then(function (d) {
          return { ip: d && d.ip, isDatacenter: !!(d && (d.isDatacenter || d.is_dc_ip)), asn: d && d.asn };
        });
      }
      fetchPromise.then(function (info) {
        if (info.isDatacenter) {
          resolve({ name: 'edge-ip', level: 'high', score: 40, findings: [{ code: 'DATACENTER_ASN', level: 'high', message: '边缘接口识别为机房/数据中心 IP', data: info }], summary: { implemented: true, datacenter: true, ip: info.ip, asn: info.asn } });
        } else {
          resolve({ name: 'edge-ip', level: 'clean', score: 0, findings: [], summary: { implemented: true, datacenter: false, ip: info.ip, asn: info.asn } });
        }
      }).catch(function () {
        resolve({ name: 'edge-ip', level: 'inconclusive', score: 0, findings: [{ code: 'EDGE_IP_UNAVAILABLE', level: 'info', message: '边缘接口不可达', data: {} }], summary: { implemented: true, unavailable: true } });
      });
    });
  }

  /* ---------- 节点注册表 ---------- */
  var NODES = {
    'crawler-whitelist': { name: 'crawler-whitelist', detect: detectCrawlerWhitelist, sync: true },
    'automation': { name: 'automation', detect: detectAutomation, sync: true },
    'consistency': { name: 'consistency', detect: detectConsistency, sync: true },
    'honeypot': { name: 'honeypot', detect: detectHoneypot, sync: true },
    'webrtc': { name: 'webrtc', detect: detectWebRTC, sync: false },
    'edge-ip': { name: 'edge-ip', detect: detectEdgeIp, sync: false },
    // 兼容别名
    'datacenter-ip': { name: 'edge-ip', detect: detectEdgeIp, sync: false }
  };
  // 兼容旧名 detectDatacenterIp
  var detectDatacenterIp = detectEdgeIp;

  function registerNode(name, detectFn, options) {
    if (!name || typeof detectFn !== 'function') {
      ftWarn('registerNode 失败：name=' + name);
      return false;
    }
    NODES[name] = { name: name, detect: detectFn, sync: !!(options && options.sync) };
    ftLog('注册自定义节点：' + name);
    return true;
  }

  /* ---------- 会话缓存 ---------- */
  function cacheKey() { return 'ft_result'; }
  function readCache(ttl) {
    if (!ttl) return null;
    try {
      var raw = global.sessionStorage && global.sessionStorage.getItem(cacheKey());
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (!obj || !obj.ts) return null;
      if (Date.now() - obj.ts > ttl) return null;
      return obj.result;
    } catch (e) { return null; }
  }
  function writeCache(result, ttl) {
    if (!ttl) return;
    try {
      if (global.sessionStorage) global.sessionStorage.setItem(cacheKey(), JSON.stringify({ ts: Date.now(), result: result }));
    } catch (e) {}
  }

  /* ---------- 主入口 ---------- */
  function mergeOptions(userOptions) {
    var options = {};
    for (var k in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) options[k] = DEFAULTS[k];
    }
    if (userOptions) {
      for (var k2 in userOptions) {
        if (Object.prototype.hasOwnProperty.call(userOptions, k2)) options[k2] = userOptions[k2];
      }
    }
    // 兼容 datacenterIpEndpoint -> edgeIpEndpoint
    if (options.datacenterIpEndpoint && !options.edgeIpEndpoint) options.edgeIpEndpoint = options.datacenterIpEndpoint;
    if (options.cacheTtlMs === undefined) options.cacheTtlMs = options.fakeTrafficCacheTtlMs || DEFAULTS.cacheTtlMs;
    return options;
  }
  function isSkipRequested(userOptions) {
    var opts = userOptions || {};
    if (opts.skip === true) return true;
    try {
      var q = (global.location && (global.location.search || '')) + (global.location && (global.location.hash || ''));
      if (/[?&#]ft_skip(?:=([^&#]*))?/.test(q)) {
        var m = q.match(/[?&#]ft_skip(?:=([^&#]*))?/);
        var v = m && m[1] !== undefined ? decodeURIComponent(m[1]) : '';
        if (v === '' || v === '1' || v.toLowerCase() === 'true') return true;
        if (v === '0' || v.toLowerCase() === 'false') return false;
        return true;
      }
    } catch (e) {}
    return false;
  }
  function runNode(name, options) {
    var node = NODES[name];
    if (!node) {
      ftWarn('未知节点：' + name + '，跳过');
      return Promise.resolve({ name: name, level: 'inconclusive', score: 0, findings: [{ code: 'UNKNOWN_NODE', level: 'medium', message: '未知节点：' + name, data: {} }], summary: { unknown: true } });
    }
    var startedAt = Date.now();
    return Promise.resolve().then(function () { return node.detect(options); })
      .then(function (res) {
        if (!res || typeof res !== 'object') res = { level: 'inconclusive', score: 0, findings: [], summary: {} };
        res.name = res.name || name;
        // crawler-whitelist 命中时短路：标记 isCrawlerWhitelist
        if (name === 'crawler-whitelist' && res.isCrawlerWhitelist) {
          ftLog('crawler-whitelist 命中，短路后续节点');
        }
        ftLog('节点 ' + res.name + ' 返回：level=' + res.level + '，score=' + res.score);
        return res;
      })
      .catch(function (e) {
        ftWarn('节点 ' + name + ' 抛出异常：' + ((e && e.message) ? e.message : String(e)));
        return { name: name, level: 'inconclusive', score: 0, findings: [{ code: 'NODE_ERROR', level: 'medium', message: (e && e.message) ? e.message : String(e), data: {} }], summary: { error: true } };
      });
  }
  function aggregate(nodes, nodeNames, startedAt) {
    // crawler-whitelist 命中时短路：仅保留 whitelist 结果
    var wl = nodes.filter(function (n) { return n && n.isCrawlerWhitelist; });
    if (wl.length) {
      nodes = [wl[0]];
      nodeNames = ['crawler-whitelist'];
    }
    var totalScore = 0;
    var allFindings = [];
    nodes.forEach(function (n) {
      totalScore += (typeof n.score === 'number') ? n.score : 0;
      (n.findings || []).forEach(function (f) {
        var c = {};
        for (var k in f) if (Object.prototype.hasOwnProperty.call(f, k)) c[k] = f[k];
        c.node = n.name;
        allFindings.push(c);
      });
    });
    var allInconclusive = nodes.length > 0 && nodes.every(function (n) { return n.level === 'inconclusive'; });
    var isWhitelist = nodes.length === 1 && nodes[0].level === 'whitelist';
    var level;
    if (isWhitelist) level = 'whitelist';
    else if (allInconclusive && totalScore === 0) level = 'inconclusive';
    else if (totalScore >= 50) level = 'high';
    else if (totalScore >= 20) level = 'medium';
    else if (totalScore > 0) level = 'low';
    else level = 'clean';

    var hitRules = [];
    allFindings.forEach(function (f) { if (f.code && hitRules.indexOf(f.code) === -1) hitRules.push(f.code); });

    var result = {
      version: '2.2.0',
      level: level,
      score: totalScore,
      isCrawlerWhitelist: isWhitelist,
      hitRules: hitRules,
      timedOut: false,
      cached: false,
      findings: allFindings,
      nodes: nodes,
      summary: { nodeCount: nodes.length, nodeNames: nodeNames, totalScore: totalScore }
    };
    ftLog('detect 完成：level=' + level + '，totalScore=' + totalScore);
    return result;
  }

  function detect(userOptions) {
    var options = mergeOptions(userOptions);
    if (isSkipRequested(userOptions)) {
      return Promise.resolve({ version: '2.2.0', level: 'skipped', score: 0, isCrawlerWhitelist: false, hitRules: [], timedOut: false, cached: false, findings: [], nodes: [], summary: { skipped: true, reason: 'skip-param-or-config' } });
    }
    // 会话缓存
    var ttl = (options.cacheTtlMs === 0) ? 0 : (options.cacheTtlMs || DEFAULTS.cacheTtlMs);
    var forceRefresh = false;
    try { forceRefresh = /[?&]ft_refresh=1/.test((global.location && global.location.search) || ''); } catch (e) {}
    if (!forceRefresh) {
      var cached = readCache(ttl);
      if (cached) {
        var c = {};
        for (var k in cached) c[k] = cached[k];
        c.cached = true;
        ftLog('detect 命中会话缓存');
        return Promise.resolve(c);
      }
    }
    var nodeNames = (options.nodes && options.nodes.length) ? options.nodes.slice() : DEFAULTS.nodes.slice();
    var startedAt = Date.now();
    // 短路：crawler-whitelist 命中则跳过后续
    return Promise.all(nodeNames.map(function (name) { return runNode(name, options); }))
      .then(function (nodes) {
        var result = aggregate(nodes, nodeNames, startedAt);
        writeCache(result, ttl);
        return result;
      });
  }

  function detectStaged(userOptions) {
    var options = mergeOptions(userOptions);
    if (isSkipRequested(userOptions)) {
      var skipped = { version: '2.2.0', level: 'skipped', score: 0, isCrawlerWhitelist: false, hitRules: [], timedOut: false, cached: false, findings: [], nodes: [], summary: { skipped: true, reason: 'skip-param-or-config' } };
      var skippedPromise = Promise.resolve(skipped);
      return { syncResult: skippedPromise, asyncPromise: skippedPromise };
    }
    var ttl = (options.cacheTtlMs === 0) ? 0 : (options.cacheTtlMs || DEFAULTS.cacheTtlMs);
    var forceRefresh = false;
    try { forceRefresh = /[?&]ft_refresh=1/.test((global.location && global.location.search) || ''); } catch (e) {}
    if (!forceRefresh) {
      var cached = readCache(ttl);
      if (cached) {
        var c = {};
        for (var k in cached) c[k] = cached[k];
        c.cached = true;
        ftLog('detectStaged 命中会话缓存');
        var cachedPromise = Promise.resolve(c);
        return { syncResult: cachedPromise, asyncPromise: cachedPromise };
      }
    }
    var nodeNames = (options.nodes && options.nodes.length) ? options.nodes.slice() : DEFAULTS.nodes.slice();
    var syncNames = nodeNames.filter(function (n) { var nd = NODES[n]; return nd && nd.sync; });
    // 每个节点只跑一次：同步节点的结果同时进入 syncResult 与最终聚合，避免 WebRTC 连接和网络请求翻倍
    var promises = {};
    nodeNames.forEach(function (n) { promises[n] = runNode(n, options); });
    var asyncPromise = Promise.all(nodeNames.map(function (n) { return promises[n]; }))
      .then(function (nodes) {
        var result = aggregate(nodes, nodeNames, Date.now());
        writeCache(result, ttl);
        return result;
      });
    var syncPromise = Promise.all(syncNames.map(function (n) { return promises[n]; }))
      .then(function (nodes) { return aggregate(nodes, syncNames, Date.now()); });
    return { syncResult: syncPromise, asyncPromise: asyncPromise };
  }

  global.FakeTrafficDetect = {
    version: '2.2.0',
    detect: detect,
    detectStaged: detectStaged,
    registerNode: registerNode,
    NODES: NODES,
    triggerHoneypot: triggerHoneypot,
    initHoneypot: initHoneypot,
    detectWebRTC: detectWebRTC,
    detectDatacenterIp: detectDatacenterIp,
    detectAutomation: detectAutomation,
    detectConsistency: detectConsistency,
    detectCrawlerWhitelist: detectCrawlerWhitelist,
    detectHoneypot: detectHoneypot,
    detectEdgeIp: detectEdgeIp,
    _internal: {
      normalizeIp: normalizeIp,
      ipFamily: ipFamily,
      isPrivateIp: isPrivateIp,
      parseCandidateString: parseCandidateString,
      analyze: analyze,
      mergeOptions: mergeOptions,
      parseCdnCgiTrace: parseCdnCgiTrace,
      getWebGLRenderer: getWebGLRenderer,
      triggerHoneypot: triggerHoneypot,
      initHoneypot: initHoneypot
    }
  };
  // 兼容旧的 detectDatacenterIp 导出
  global.FakeTrafficDetect.detectDatacenterIp = detectDatacenterIp;

})(typeof window !== 'undefined' ? window : this);