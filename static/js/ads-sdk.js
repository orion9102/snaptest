/**
 * ads-sdk.js v2.2 — Google 基础(GA4) + AdSense Auto Ads + Meta Pixel 接入 SDK
 */
(function (global) {
  'use strict';

  var doc = global.document;
  if (!doc) return;

  // 版本号不写死在源码里：发布时由 upload-oss 从远程 KV 取得版本号，自动替换下面这行的占位符。
  var VERSION = '0.0.26';

  var CHANNEL_ALIASES = ['channel', 'channelID', 'channelid', 'channelId', 'ch'];
  var PIXEL_GATE_ALIASES = ['yl_src', 'FID', 'fb_src'];

  var raw = global.__ADS_CONFIG__;
  // 占位符：值全部由 x/X 组成（如 "XXXXXXXXXXXXXXXX"），或带常见前缀的占位
  // （如 "G-XXXXXXXXXX"、"ca-pub-XXXXXXXXXXXXXXXX"）表示接入方尚未替换真实值，
  // 视为未配置，不注入对应产物（如 facebook-domain-verification meta、gtag.js）。
  function isPlaceholder(v) {
    if (typeof v !== 'string') return false;
    var body = v.replace(/^(G-|ca-pub-)/, '');
    return body.length > 0 && /^[xX]+$/.test(body);
  }
  var required = ['adClient', 'defaultChannel'];
  var missing = [];
  for (var i = 0; i < required.length; i++) {
    if (!raw || !raw[required[i]] || isPlaceholder(raw[required[i]])) missing.push(required[i]);
  }
  if (missing.length) {
    try {
      if (global.console && global.console.error) global.console.error('[TLGDH] ERR_MISSING_CONFIG');
    } catch (e) {}
    doc.documentElement.setAttribute('data-ads-status', 'error');
    doc.documentElement.setAttribute('data-ads-sdk', VERSION);
    return;
  }

  var cfg = normalize(raw);

  function normalize(r) {
    var c = {};
    for (var k in r) {
      if (!Object.prototype.hasOwnProperty.call(r, k)) continue;
      if (isPlaceholder(r[k])) continue;
      c[k] = r[k];
    }
    if (c.adDebug === undefined) c.adDebug = false;
    if (c.autoAds === undefined) c.autoAds = true;
    if (c.pixelParamGate === undefined) c.pixelParamGate = true;
    if (c.pixelParam === undefined) c.pixelParam = 'yl_src';
    if (c.pixelEvent === undefined) c.pixelEvent = 'ViewContent';
    if (c.adsTxtCheck === undefined) c.adsTxtCheck = true;
    if (c.seo === undefined) c.seo = true;
    if (c.version === undefined) c.version = VERSION;
    if (c.adLogsEnabled === undefined) c.adLogsEnabled = false;
    if (c.fakeTrafficAdBlockThreshold === undefined) c.fakeTrafficAdBlockThreshold = 'medium';
    if (c.fakeTrafficBudgetMs === undefined) c.fakeTrafficBudgetMs = 1000;
    if (c.fakeTrafficCacheTtlMs === undefined) c.fakeTrafficCacheTtlMs = 600000;
    if (c.blockGa4OnFakeTraffic === undefined) c.blockGa4OnFakeTraffic = true;
    if (c.adShadowMode === undefined) c.adShadowMode = false;
    if (c.telemetryEndpoint === undefined) c.telemetryEndpoint = '';
    if (c.adInteractionGate === undefined) c.adInteractionGate = true;
    if (c.adVisibleFallbackMs === undefined) c.adVisibleFallbackMs = 3500;
    if (c.fakeTrafficBlockScore === undefined) c.fakeTrafficBlockScore = 60;
    if (c.fakeTrafficSuspiciousScore === undefined) c.fakeTrafficSuspiciousScore = 20;
    if (c.cookieDomain === undefined) c.cookieDomain = '';
    if (c.waitForConsent === undefined) c.waitForConsent = false;
    if (c.adTracker === undefined) c.adTracker = true;
    if (c.honeypotAutoInject === undefined) c.honeypotAutoInject = true;
    if (c.adDebug === true) c.adLogsEnabled = true;
    return c;
  }

  var state = { modules: {} };

  var THRESHOLD_ORDER = { clean: 0, low: 1, medium: 2, high: 3, whitelist: -1 };
  var fakeTrafficState = {
    threshold: cfg.fakeTrafficAdBlockThreshold || 'medium',
    level: null,
    score: 0,
    blocked: false,
    adsEl: null,
    timedOut: false,
    cached: false,
    shadowMode: !!cfg.adShadowMode,
    simulatedBlocked: false,
    loadReason: null,
    interacted: false,
    interactType: null,
    visibleMs: 0,
    scrollPct: 0,
    adRequested: false,
    hitRules: [],
    nodes: [],
    whenReadyResolver: null,
    whenReadyPromise: null,
    consentGranted: false,
    pendingModules: [],
    _visStart: 0,
  };
  fakeTrafficState.whenReadyPromise = new Promise(function (res) { fakeTrafficState.whenReadyResolver = res; });

  function meetsThreshold(level) {
    if (!level || level === 'whitelist') return false;
    var order = THRESHOLD_ORDER[level];
    var threshOrder = THRESHOLD_ORDER[fakeTrafficState.threshold];
    if (order === undefined || threshOrder === undefined) return false;
    return order >= threshOrder;
  }

  var Logger = (function () {
    function decide() {
      try {
        var q = (global.location.search || '') + (global.location.hash || '');
        if (/[?&]ad_debug=1/.test(q)) return true;
        if (/[?&]ad_debug=0/.test(q)) return false;
      } catch (e) {}
      return cfg.adDebug === true || cfg.adLogsEnabled === true;
    }
    function log() { if (!decide() || !global.console || !global.console.log) return; var a = Array.prototype.slice.call(arguments); a.unshift('[TLGDH]'); global.console.log.apply(global.console, a); }
    function warn() { if (!decide() || !global.console || !global.console.warn) return; var a = Array.prototype.slice.call(arguments); a.unshift('[TLGDH]'); global.console.warn.apply(global.console, a); }
    function error() { if (!decide() || !global.console || !global.console.error) return; var a = Array.prototype.slice.call(arguments); a.unshift('[TLGDH]'); global.console.error.apply(global.console, a); }
    return { log: log, warn: warn, error: error, enabled: decide };
  })();

  Logger.log('ads-sdk config loaded', JSON.stringify({ adClient: cfg.adClient, defaultChannel: cfg.defaultChannel, FB_pixelID: cfg.FB_pixelID, ga4Id: cfg.ga4Id || null, autoAds: cfg.autoAds, pixelParamGate: cfg.pixelParamGate }));

  if (!/^ca-pub-\d+$/.test(cfg.adClient)) Logger.warn('adClient format looks wrong:', cfg.adClient);
  if (cfg.ga4Id && !/^G-[A-Z0-9]+$/.test(cfg.ga4Id)) Logger.warn('ga4Id format looks wrong:', cfg.ga4Id);

  var CHANNEL_STORAGE_KEY = '__orca_ad_channel__';
  var PIXEL_GATE_STORAGE_KEY = '__orca_pixel_gate__';

  function readSession(key) { try { return (global.sessionStorage && global.sessionStorage.getItem(key)) || ''; } catch (e) { return ''; } }
  function writeSession(key, val) { try { if (global.sessionStorage) global.sessionStorage.setItem(key, String(val)); } catch (e) {} }
  function readCookie(name) {
    try {
      var m = doc.cookie.match(new RegExp('(?:^|; )' + name.replace(/([.*+?^${}()|[\]\\])/g, '\\$1') + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) { return ''; }
  }
  function writeCookie(name, val) {
    if (!cfg.cookieDomain) return;
    try { doc.cookie = name + '=' + encodeURIComponent(val) + '; domain=' + cfg.cookieDomain + '; path=/; SameSite=Lax'; } catch (e) {}
  }
  function getParam(name) {
    try { var v = new URLSearchParams(global.location.search).get(name); return v ? v.replace(/^\s+|\s+$/g, '') : ''; } catch (e) { return ''; }
  }
  function pickChannel() {
    var names = [];
    if (cfg.channelParam) names.push(cfg.channelParam);
    for (var a = 0; a < CHANNEL_ALIASES.length; a++) if (names.indexOf(CHANNEL_ALIASES[a]) === -1) names.push(CHANNEL_ALIASES[a]);
    if (!cfg.channelParam && names.length === 0) names = CHANNEL_ALIASES.slice();
    for (var i = 0; i < names.length; i++) {
      var v = getParam(names[i]);
      if (v) { writeSession(CHANNEL_STORAGE_KEY, v); writeCookie(CHANNEL_STORAGE_KEY, v); return v; }
    }
    var ck = readCookie(CHANNEL_STORAGE_KEY);
    if (ck) return ck;
    var ss = readSession(CHANNEL_STORAGE_KEY);
    if (ss) return ss;
    writeSession(CHANNEL_STORAGE_KEY, cfg.defaultChannel);
    writeCookie(CHANNEL_STORAGE_KEY, cfg.defaultChannel);
    return cfg.defaultChannel;
  }
  function passPixelGate() {
    if (cfg.pixelParamGate === false) return true;
    var names = cfg.pixelParam ? [cfg.pixelParam] : PIXEL_GATE_ALIASES;
    var sawExplicitParam = false;
    for (var i = 0; i < names.length; i++) {
      var v = getParam(names[i]);
      if (v) {
        sawExplicitParam = true;
        if (v.toLowerCase() === 'fb') {
          writeSession(PIXEL_GATE_STORAGE_KEY, 'fb');
          writeCookie(PIXEL_GATE_STORAGE_KEY, 'fb');
          return true;
        }
      }
    }
    if (sawExplicitParam) return false;
    if (readCookie(PIXEL_GATE_STORAGE_KEY).toLowerCase() === 'fb') return true;
    return readSession(PIXEL_GATE_STORAGE_KEY).toLowerCase() === 'fb';
  }

  function run(name, fn) {
    try { fn(); if (!state.modules[name]) state.modules[name] = 'ok'; }
    catch (e) { state.modules[name] = 'error'; Logger.error('module ' + name + ' failed:', String(e)); }
  }

  // === GoogleBase ===
  function initGoogleBase() {
    if (!cfg.ga4Id) { Logger.log('GoogleBase skipped, no ga4Id'); state.modules.googleBase = 'skipped'; return; }
    if (!/^G-[A-Z0-9]+$/.test(cfg.ga4Id)) { Logger.warn('GoogleBase invalid ga4Id:', cfg.ga4Id); return; }
    global.dataLayer = global.dataLayer || [];
    global.gtag = function () { global.dataLayer.push(arguments); };
    global.gtag('js', new Date());
    global.gtag('config', cfg.ga4Id);
    var s = doc.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + cfg.ga4Id;
    doc.head.appendChild(s);
    state.modules.googleBase = 'ok';
    Logger.log('GoogleBase initialized, GA4=' + cfg.ga4Id);
  }

  // === AdSense ===
  function initAdSense(loadReason) {
    if (!cfg.autoAds) { Logger.log('AdSense skipped, autoAds=false'); state.modules.adSense = 'skipped'; return; }
    if (meetsThreshold(fakeTrafficState.level) && !cfg.adShadowMode) {
      fakeTrafficState.blocked = true;
      fakeTrafficState.loadReason = 'blocked_high_risk';
      state.modules.adSense = 'blocked';
      doc.documentElement.setAttribute('data-ads-status', 'blocked-fake-traffic');
      if (fakeTrafficState.level) doc.documentElement.setAttribute('data-fake-traffic', fakeTrafficState.level);
      return;
    }
    if (cfg.adShadowMode && meetsThreshold(fakeTrafficState.level)) {
      fakeTrafficState.simulatedBlocked = true;
    }
    var channel = pickChannel();
    var s = doc.createElement('script');
    s.async = true;
    s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + cfg.adClient;
    s.crossOrigin = 'anonymous';
    s.setAttribute('data-ad-channel', channel);
    doc.head.appendChild(s);
    fakeTrafficState.adsEl = s;
    fakeTrafficState.adRequested = true;
    fakeTrafficState.loadReason = loadReason || fakeTrafficState.loadReason || 'human_interaction';
    state.modules.adSense = 'ok';
    Logger.log('AdSense initialized', JSON.stringify({ client: cfg.adClient, channel: channel, loadReason: fakeTrafficState.loadReason }));
  }

  // === MetaPixel ===
  function initMetaPixel(domainVerification) {
    if (domainVerification && !doc.querySelector('meta[name="facebook-domain-verification"]')) {
      var meta = doc.createElement('meta');
      meta.setAttribute('name', 'facebook-domain-verification');
      meta.setAttribute('content', domainVerification);
      doc.head.appendChild(meta);
      Logger.log('MetaPixel domain verification meta injected');
    }

    if (!cfg.FB_pixelID) {
      Logger.log('MetaPixel skipped, no FB_pixelID');
      state.modules.metaPixel = cfg.domainVerification ? 'ok' : 'skipped';
      return;
    }

    if (!passPixelGate()) {
      Logger.log('MetaPixel skipped, missing pixel gate');
      state.modules.metaPixel = 'skipped';
      return;
    }
    if (cfg.waitForConsent && !fakeTrafficState.consentGranted) {
      state.modules.metaPixel = 'awaiting-consent';
      fakeTrafficState.pendingModules.push('metaPixel');
      return;
    }
    loadMetaPixelScript();
  }
  function loadMetaPixelScript() {
    !function (f, b, e, v, n, t, s) {
      if (f.fbq) return;
      n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
      if (!f._fbq) f._fbq = n;
      n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; if (s && s.parentNode) s.parentNode.insertBefore(t, s); else (b.head || b.documentElement).appendChild(t);
    }(global, doc, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
    global.fbq('init', cfg.FB_pixelID);
    global.fbq('track', cfg.pixelEvent);
    state.modules.metaPixel = 'ok';
    Logger.log('MetaPixel initialized & ' + cfg.pixelEvent + ' reported, Pixel ID=' + cfg.FB_pixelID);
  }

  // === SEO ===
  var SEO_META = [
    { key: 'canonical', kind: 'link', rel: 'canonical', attr: 'href' },
    { key: 'robots', kind: 'meta', name: 'robots' },
    { key: 'description', kind: 'meta', name: 'description' },
    { key: 'themeColor', kind: 'meta', name: 'theme-color' },
    { key: 'ogTitle', kind: 'meta', property: 'og:title' },
    { key: 'ogDescription', kind: 'meta', property: 'og:description' },
    { key: 'ogImage', kind: 'meta', property: 'og:image' },
    { key: 'ogUrl', kind: 'meta', property: 'og:url' },
    { key: 'ogType', kind: 'meta', property: 'og:type' },
    { key: 'ogSiteName', kind: 'meta', property: 'og:site_name' },
    { key: 'ogLocale', kind: 'meta', property: 'og:locale' },
    { key: 'twitterCard', kind: 'meta', name: 'twitter:card' },
    { key: 'twitterTitle', kind: 'meta', name: 'twitter:title' },
    { key: 'twitterDescription', kind: 'meta', name: 'twitter:description' },
    { key: 'twitterImage', kind: 'meta', name: 'twitter:image' },
  ];
  function seoPresent(spec) {
    if (spec.kind === 'link') return !!doc.querySelector('link[rel="' + spec.rel + '"]');
    if (spec.property) return !!doc.querySelector('meta[property="' + spec.property + '"]');
    return !!doc.querySelector('meta[name="' + spec.name + '"]');
  }
  function seoInject(spec, value) {
    var el;
    if (spec.kind === 'link') { el = doc.createElement('link'); el.setAttribute('rel', spec.rel); el.setAttribute(spec.attr, value); }
    else {
      el = doc.createElement('meta');
      if (spec.property) el.setAttribute('property', spec.property); else el.setAttribute('name', spec.name);
      el.setAttribute('content', value);
    }
    el.setAttribute('data-ads-seo', '1');
    doc.head.appendChild(el);
  }
  function seoHreflang(list) {
    if (!list || !list.length) return 0;
    var added = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item || !item.lang || !item.href) { Logger.warn('SEO hreflang item missing lang/href, skipped'); continue; }
      if (doc.querySelector('link[rel="alternate"][hreflang="' + item.lang + '"]')) continue;
      seoInject({ kind: 'link', rel: 'alternate', attr: 'href' }, item.href);
      doc.head.lastChild.setAttribute('hreflang', item.lang);
      added++;
    }
    return added;
  }
  function seoMeta() {
    var seo = cfg.seoMeta || {};
    var added = seoHreflang(seo.hreflang);
    for (var i = 0; i < SEO_META.length; i++) {
      var spec = SEO_META[i];
      var value = seo[spec.key];
      if (value === undefined || value === null || value === '') continue;
      if (seoPresent(spec)) { Logger.log('SEO meta kept existing', spec.property || spec.name || spec.rel); continue; }
      seoInject(spec, String(value));
      added++;
    }
    return added;
  }
  var SEO_SCHEMA_TYPES = { Article:1, NewsArticle:1, BlogPosting:1, WebSite:1, WebPage:1, BreadcrumbList:1, FAQPage:1, Organization:1, Product:1, SoftwareApplication:1 };
  function seoJsonLd() {
    var list = cfg.seoJsonLd;
    if (!list) return 0;
    if (Object.prototype.toString.call(list) !== '[object Array]') { Logger.warn('SEO seoJsonLd must be an array, skipped'); return 0; }
    var added = 0;
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item || typeof item !== 'object') { Logger.warn('SEO jsonLd item #' + i + ' is not an object, skipped'); continue; }
      var type = item['@type'];
      if (!type || !SEO_SCHEMA_TYPES[type]) { Logger.warn('SEO jsonLd item #' + i + ' has unsupported @type:', type || '(missing)'); continue; }
      if (!item['@context']) item['@context'] = 'https://schema.org';
      var s = doc.createElement('script');
      s.type = 'application/ld+json';
      s.setAttribute('data-ads-seo', '1');
      try { s.textContent = JSON.stringify(item); }
      catch (e) { Logger.warn('SEO jsonLd item #' + i + ' not serializable, skipped'); continue; }
      doc.head.appendChild(s);
      added++;
    }
    return added;
  }
  function initSEO() {
    if (cfg.seo === false) { Logger.log('SEO skipped, seo=false'); state.modules.seo = 'skipped'; return; }
    var metaCount = seoMeta();
    var ldCount = seoJsonLd();
    if (!metaCount && !ldCount) { Logger.log('SEO skipped, no seoMeta/seoJsonLd config'); state.modules.seo = 'skipped'; return; }
    state.modules.seo = 'ok';
    Logger.log('SEO applied', JSON.stringify({ meta: metaCount, jsonLd: ldCount }));
  }

  // === AdsTxtGuard ===
  function checkAdsTxt() {
    if (cfg.adsTxtCheck === false) { Logger.log('AdsTxtGuard skipped, adsTxtCheck=false'); state.modules.adsTxt = 'skipped'; return; }
    if (!global.location || !global.fetch) { state.modules.adsTxt = 'skipped'; return; }
    var expected = cfg.adClient.replace(/^ca-/, '');
    global.fetch('/ads.txt', { cache: 'no-cache' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (text) {
        if (!text) { Logger.warn('/ads.txt not found'); state.modules.adsTxt = 'error'; return; }
        if (text.indexOf(expected) === -1) { Logger.warn('/ads.txt missing pub-id:', expected); state.modules.adsTxt = 'error'; }
        else { Logger.log('/ads.txt ok, pub-id:', expected); state.modules.adsTxt = 'ok'; }
      })
      .catch(function (e) { Logger.warn('/ads.txt check failed:', String(e)); state.modules.adsTxt = 'error'; });
  }

  // === Consent ===
  function grantConsent() {
    fakeTrafficState.consentGranted = true;
    if (fakeTrafficState.pendingModules.indexOf('googleBase') !== -1) run('googleBase', initGoogleBase);
    if (fakeTrafficState.pendingModules.indexOf('metaPixel') !== -1) { initMetaPixel(); }
    fakeTrafficState.pendingModules = [];
    doc.documentElement.setAttribute('data-ads-status', fakeTrafficState.blocked ? 'blocked-fake-traffic' : 'ok');
    Logger.log('consent granted');
  }

  // === trackPageView (SPA) ===
  function trackPageView(options) {
    options = options || {};
    if (options.seoMeta) {
      var o = {};
      var base = cfg.seoMeta || {};
      for (var k in base) o[k] = base[k];
      for (var k2 in options.seoMeta) o[k2] = options.seoMeta[k2];
      cfg.seoMeta = o;
    }
    if (options.seoJsonLd) { cfg.seoJsonLd = (cfg.seoJsonLd || []).concat(options.seoJsonLd); }
    try { seoMeta(); seoJsonLd(); } catch (e) {}
    if (global.fbq) { try { global.fbq('track', cfg.pixelEvent); } catch (e) {} }
    Logger.log('trackPageView', JSON.stringify({ url: global.location && global.location.pathname }));
  }

  function getOrCreateSid() {
    var key = '__orca_sid__';
    var v = readSession(key);
    if (!v) {
      v = Math.random().toString(36).slice(2) + Date.now().toString(36);
      writeSession(key, v);
    }
    return v;
  }

  // === telemetry ===
  function sendTelemetry() {
    if (!cfg.telemetryEndpoint) return;
    var payload = {
      sid: (function(){try{return getOrCreateSid();}catch(e){return Math.random().toString(36).slice(2) + Date.now().toString(36);}})(),
      url: (global.location && global.location.pathname) || '',
      href: (global.location && global.location.href) || '',
      title: (global.document && global.document.title) || '',
      ref: (global.document && global.document.referrer) || '',
      shadow_mode: !!cfg.adShadowMode,
      score: fakeTrafficState.score || 0,
      rules: fakeTrafficState.hitRules || [],
      sim_blocked: !!fakeTrafficState.simulatedBlocked,
      ad_requested: !!fakeTrafficState.adRequested,
      load_reason: fakeTrafficState.loadReason,
      interacted: !!fakeTrafficState.interacted,
      interact_type: fakeTrafficState.interactType,
      visible_ms: fakeTrafficState.visibleMs,
      scroll_pct: fakeTrafficState.scrollPct,
      // 全量配置：把 __ADS_SDK__.config 的全部字段嵌套 + 平铺，便于直接过滤/聚合
      config: cfg,
    };
    // 平铺 config 的所有字段到顶层（不覆盖已有的遥测字段）
    try {
      for (var _ck in cfg) {
        if (Object.prototype.hasOwnProperty.call(cfg, _ck) && !Object.prototype.hasOwnProperty.call(payload, _ck)) {
          payload[_ck] = cfg[_ck];
        }
      }
    } catch (e) {}
    // 假量甄别节点明细与环境信息，尽量多上报
    try {
      var _nodeScores = {};
      var _nodes = fakeTrafficState.nodes || [];
      for (var _ni = 0; _ni < _nodes.length; _ni++) {
        var _n = _nodes[_ni];
        if (_n && _n.name) _nodeScores[_n.name] = typeof _n.score === 'number' ? _n.score : 0;
      }
      payload.node_scores = _nodeScores;
      payload.fake_traffic = {
        level: fakeTrafficState.level,
        threshold: fakeTrafficState.threshold,
        blocked: !!fakeTrafficState.blocked,
        simulated_blocked: !!fakeTrafficState.simulatedBlocked,
        timed_out: !!fakeTrafficState.timedOut,
        cached: !!fakeTrafficState.cached,
        ad_requested: !!fakeTrafficState.adRequested,
        shadow_mode: !!fakeTrafficState.shadowMode,
        nodes: _nodes.map(function (n) { return { name: n && n.name, level: n && n.level, score: n && n.score }; }),
      };
    } catch (e) {}
    try {
      payload.env = {
        ua: (global.navigator && global.navigator.userAgent) || '',
        language: (global.navigator && global.navigator.language) || '',
        platform: (global.navigator && global.navigator.platform) || '',
        screen_w: (global.screen && global.screen.width) || 0,
        screen_h: (global.screen && global.screen.height) || 0,
        avail_w: (global.screen && global.screen.availWidth) || 0,
        avail_h: (global.screen && global.screen.availHeight) || 0,
        color_depth: (global.screen && global.screen.colorDepth) || 0,
        viewport_w: (global.innerWidth != null ? global.innerWidth : 0),
        viewport_h: (global.innerHeight != null ? global.innerHeight : 0),
        tz: (global.Intl && global.Intl.DateTimeFormat && global.Intl.DateTimeFormat().resolvedOptions().timeZone) || '',
        connection: (global.navigator && global.navigator.connection && global.navigator.connection.effectiveType) || '',
        device_memory: (global.navigator && global.navigator.deviceMemory) || 0,
        hardware_concurrency: (global.navigator && global.navigator.hardwareConcurrency) || 0,
      };
    } catch (e) {}
    var body = JSON.stringify(payload);
    try {
      if (global.navigator && typeof global.navigator.sendBeacon === 'function') {
        global.navigator.sendBeacon(cfg.telemetryEndpoint, body);
        return;
      }
    } catch (e) {}
    try { global.fetch(cfg.telemetryEndpoint, { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'application/json' } }); } catch (e) {}
  }

  // === 交互追踪 ===
  var interactionTrackingInstalled = false;
  function setupInteractionTracking() {
    if (!cfg.adInteractionGate) return;
    if (interactionTrackingInstalled) return;
    interactionTrackingInstalled = true;
    var firstInteraction = false;
    function mark(type) {
      if (firstInteraction) return;
      firstInteraction = true;
      fakeTrafficState.interacted = true;
      fakeTrafficState.interactType = type;
      var score = fakeTrafficState.score || 0;
      var isHigh = score >= cfg.fakeTrafficBlockScore;
      var isSuspicious = score >= cfg.fakeTrafficSuspiciousScore && score < cfg.fakeTrafficBlockScore;
      if (isHigh) return;
      if (!fakeTrafficState.adRequested && cfg.autoAds) {
        fakeTrafficState.loadReason = 'human_interaction_' + type;
        initAdSense(fakeTrafficState.loadReason);
      }
    }
    try {
      doc.addEventListener('scroll', function () { mark('scroll'); updateScroll(); }, { passive: true });
      doc.addEventListener('mousemove', function () { mark('mousemove'); }, { passive: true });
      doc.addEventListener('touchstart', function () { mark('touchstart'); }, { passive: true });
      doc.addEventListener('keydown', function () { mark('keydown'); }, { passive: true });
    } catch (e) {}
  }
  function updateScroll() {
    try {
      var sh = doc.documentElement.scrollHeight || 1;
      var st = doc.documentElement.scrollTop || (doc.body && doc.body.scrollTop) || 0;
      var vh = global.innerHeight || doc.documentElement.clientHeight || 1;
      var pct = Math.round(((st + vh) / sh) * 100);
      if (pct > fakeTrafficState.scrollPct) fakeTrafficState.scrollPct = Math.min(100, pct);
    } catch (e) {}
  }
  var visibilityTrackingInstalled = false;
  function setupVisibilityTracking() {
    if (visibilityTrackingInstalled) return;
    visibilityTrackingInstalled = true;
    var lastVisibleStart = Date.now();
    function onVis() {
      if (doc.visibilityState === 'visible') lastVisibleStart = Date.now();
      else { if (lastVisibleStart) fakeTrafficState.visibleMs += (Date.now() - lastVisibleStart); lastVisibleStart = 0; }
    }
    try {
      doc.addEventListener('visibilitychange', onVis);
      var fallbackTimer = setInterval(function () {
        if (fakeTrafficState.adRequested) { clearInterval(fallbackTimer); return; }
        if (doc.visibilityState !== 'visible') return;
        var score = fakeTrafficState.score || 0;
        var isHigh = score >= cfg.fakeTrafficBlockScore;
        var isSuspicious = score >= cfg.fakeTrafficSuspiciousScore && score < cfg.fakeTrafficBlockScore;
        if (isHigh) { clearInterval(fallbackTimer); return; }
        if (isSuspicious) return;
        if (!fakeTrafficState._visStart) fakeTrafficState._visStart = Date.now();
        var visibleNow = fakeTrafficState.visibleMs + (Date.now() - fakeTrafficState._visStart);
        if (visibleNow >= cfg.adVisibleFallbackMs) {
          fakeTrafficState.loadReason = 'clean_visible_fallback';
          initAdSense(fakeTrafficState.loadReason);
          clearInterval(fallbackTimer);
        }
      }, 250);
    } catch (e) {}
  }

  // === 控制台诊断：广告是否已加载 + 检测等级 vs 拦截阈值 → 放行/拦截 ===
  var LEVEL_LABEL = { clean: 'clean（干净）', low: 'low（低风险）', medium: 'medium（中风险）', high: 'high（高风险）', inconclusive: 'inconclusive（无法判断）', whitelist: 'whitelist（官方爬虫）' };
  function levelLabel(level) { return level ? (LEVEL_LABEL[level] || level) : '尚未检测'; }
  // 各检测节点的分数，如 { webrtc: 25, automation: 0, consistency: 5 }
  function nodeScores() {
    var out = {};
    var nodes = fakeTrafficState.nodes || [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n && n.name) out[n.name] = typeof n.score === 'number' ? n.score : 0;
    }
    return out;
  }
  function adStatus() {
    var level = fakeTrafficState.level;
    var threshold = fakeTrafficState.threshold;
    var detected = level !== null && level !== undefined;
    var overThreshold = meetsThreshold(level);
    var shadow = !!cfg.adShadowMode;
    var hasAd = !!fakeTrafficState.adRequested;
    var verdict, detail;
    if (!cfg.autoAds) {
      verdict = '未启用';
      detail = 'autoAds=false，SDK 不注入广告';
    } else if (!detected) {
      verdict = '检测中';
      detail = '假量甄别尚未出结果';
    } else if (level === 'whitelist') {
      verdict = '放行';
      detail = '识别为官方爬虫，直接放行';
    } else if (overThreshold && shadow) {
      verdict = hasAd ? '影子放行' : '影子放行（等待交互）';
      detail = '检测等级达到拦截阈值，本应拦截；影子模式开启，广告仍' + (hasAd ? '已加载' : '会在交互后加载');
    } else if (overThreshold) {
      verdict = '拦截';
      detail = '检测等级达到站点设定的拦截阈值';
    } else if (hasAd) {
      verdict = '放行';
      detail = '检测等级低于拦截阈值，广告已加载';
    } else if (cfg.adInteractionGate) {
      verdict = '放行（等待交互）';
      detail = '判定放行，但广告延迟到用户首次交互或页面持续可见后才加载';
    } else {
      verdict = '放行';
      detail = '检测等级低于拦截阈值';
    }
    var scores = nodeScores();
    var report = {
      广告已加载: hasAd,
      加载原因: fakeTrafficState.loadReason || (hasAd ? '' : '尚未加载'),
      当前检测等级: levelLabel(level),
      检测分数: fakeTrafficState.score || 0,
      节点分数: Object.keys(scores).length ? scores : '无',
      命中规则: (fakeTrafficState.hitRules || []).join(', ') || '无',
      站点拦截阈值: levelLabel(threshold),
      达到阈值: detected ? overThreshold : '检测中',
      影子模式: shadow,
      判定: verdict,
      说明: detail,
    };
    if (global.console) {
      if (global.console.group) global.console.group('[TLGDH] 广告状态');
      if (global.console.table) global.console.table(report);
      else if (global.console.log) global.console.log('[TLGDH] 广告状态', report);
      // 节点分数单独一张表，控制台里展开看每项贡献
      if (Object.keys(scores).length && global.console.table) global.console.table(scores);
      if (global.console.groupEnd) global.console.groupEnd();
    }
    return report;
  }

  // === HealthCheck API ===
  global.__ADS_SDK__ = {
    version: VERSION,
    config: cfg,
    state: state,
    fakeTraffic: fakeTrafficState,
    // 站点设定的风险控制等级（fakeTrafficAdBlockThreshold），可直接读取
    get riskLevel() { return fakeTrafficState.threshold; },
    whenReady: function () { return fakeTrafficState.whenReadyPromise; },
    // 控制台执行 __ADS_SDK__.adStatus()：广告是否已加载、检测等级与拦截阈值的对比、放行/拦截判定
    adStatus: adStatus,
    health: function () {
      return {
        version: VERSION,
        status: doc.documentElement.getAttribute('data-ads-status'),
        modules: state.modules,
        riskLevel: fakeTrafficState.threshold,
        fakeTraffic: {
          level: fakeTrafficState.level,
          score: fakeTrafficState.score || 0,
          threshold: fakeTrafficState.threshold,
          blocked: fakeTrafficState.blocked,
          timedOut: fakeTrafficState.timedOut,
          cached: fakeTrafficState.cached,
          shadowMode: !!cfg.adShadowMode,
          loadReason: fakeTrafficState.loadReason,
          interacted: !!fakeTrafficState.interacted,
        },
      };
    },
    reload: function () { global.location.reload(); },
    setFakeTrafficThreshold: function (level) {
      if (THRESHOLD_ORDER[level] !== undefined && level !== 'whitelist') {
        fakeTrafficState.threshold = level;
        Logger.log('fake-traffic threshold set to', level);
      } else {
        Logger.warn('invalid fake-traffic threshold:', level);
      }
      return fakeTrafficState.threshold;
    },
    applyFakeTrafficLevel: function (level, score, hitRules, nodes) {
      fakeTrafficState.level = level || null;
      if (typeof score === 'number') fakeTrafficState.score = score;
      fakeTrafficState.hitRules = hitRules || fakeTrafficState.hitRules || [];
      if (nodes) fakeTrafficState.nodes = nodes;
      var isWhitelist = level === 'whitelist';
      if (isWhitelist) {
        fakeTrafficState.blocked = false;
        fakeTrafficState.isCrawlerWhitelist = true;
        fakeTrafficState.loadReason = 'crawler_whitelist';
        if (cfg.autoAds) initAdSense('crawler_whitelist');
        return { blocked: false, level: level };
      }
      if (meetsThreshold(level) && !cfg.adShadowMode) {
        fakeTrafficState.blocked = true;
        fakeTrafficState.simulatedBlocked = false;
        fakeTrafficState.loadReason = 'blocked_high_risk';
        state.modules.adSense = 'blocked';
        doc.documentElement.setAttribute('data-ads-status', 'blocked-fake-traffic');
        if (level) doc.documentElement.setAttribute('data-fake-traffic', level);
        if (cfg.blockGa4OnFakeTraffic) state.modules.googleBase = 'blocked';
        Logger.log('ads blocked by fake-traffic level:', level);
        return { blocked: true, level: level };
      }
      if (meetsThreshold(level) && cfg.adShadowMode) {
        fakeTrafficState.simulatedBlocked = true;
        fakeTrafficState.loadReason = 'shadow_mode_passthrough';
        doc.documentElement.setAttribute('data-ads-shadow', '1');
      }
      fakeTrafficState.blocked = false;
      return { blocked: false, level: level };
    },
    triggerHoneypot: function () {
      var detector = global.FakeTrafficDetect;
      if (detector && typeof detector.triggerHoneypot === 'function') detector.triggerHoneypot();
      fakeTrafficState.score = cfg.fakeTrafficBlockScore;
      fakeTrafficState.level = 'high';
      global.__ADS_SDK__.applyFakeTrafficLevel('high', cfg.fakeTrafficBlockScore, ['HONEYPOT_CLICKED']);
    },
    initHoneypot: function (options) {
      var detector = global.FakeTrafficDetect;
      if (detector && typeof detector.initHoneypot === 'function') detector.initHoneypot(options || { autoInject: true });
    },
    trackPageView: trackPageView,
    grantConsent: grantConsent,
  };

  // === 兼容全局便捷句柄 window.AdGuard ===
  global.AdGuard = global.AdGuard || {};
  global.AdGuard.triggerHoneypot = function () {
    if (global.__ADS_SDK__ && typeof global.__ADS_SDK__.triggerHoneypot === 'function') {
      return global.__ADS_SDK__.triggerHoneypot();
    }
  };

  // === bootstrap ===
  function ready(fn) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    try {
      pickChannel();

      // 域名验证 meta（仅在配置了 domainVerification 且页面上还没有时注入）
      if (cfg.domainVerification && !doc.querySelector('meta[name="facebook-domain-verification"]')) {
        var meta = doc.createElement('meta');
        meta.setAttribute('name', 'facebook-domain-verification');
        meta.setAttribute('content', cfg.domainVerification);
        doc.head.appendChild(meta);
        Logger.log('MetaPixel domain verification meta injected');
      } else {
        Logger.log('MetaPixel domain verification skipped, no domainVerification');
      }

      run('seo', initSEO);
      run('adsTxt', checkAdsTxt);

      // 蜜罐诱饵自动注入（对调用方透明，可配置 honeypotAutoInject=false 关闭）
      try {
        var hpDetector = global.FakeTrafficDetect;
        if (hpDetector && typeof hpDetector.initHoneypot === 'function') {
          hpDetector.initHoneypot({ autoInject: cfg.honeypotAutoInject !== false, selector: cfg.honeypotSelector || null });
        }
      } catch (e) { Logger.warn('honeypot init failed:', String(e)); }

      var detector = global.FakeTrafficDetect;
      var whenReadyResolve = fakeTrafficState.whenReadyResolver;
      var budgetMs = cfg.fakeTrafficBudgetMs || 1000;

      function finalize(level, score, hitRules, timedOut, nodes) {
        fakeTrafficState.timedOut = !!timedOut;
        global.__ADS_SDK__.applyFakeTrafficLevel(level, score, hitRules, nodes);
        if (fakeTrafficState.blocked && cfg.blockGa4OnFakeTraffic) {
          state.modules.googleBase = 'blocked';
        } else if (!fakeTrafficState.blocked) {
          if (cfg.waitForConsent) {
            state.modules.googleBase = 'awaiting-consent';
            fakeTrafficState.pendingModules.push('googleBase');
          } else {
            run('googleBase', initGoogleBase);
          }
        }
        if (fakeTrafficState.blocked) {
          state.modules.metaPixel = 'blocked';
        } else {
          if (cfg.waitForConsent) {
            state.modules.metaPixel = 'awaiting-consent';
            fakeTrafficState.pendingModules.push('metaPixel');
          } else {
            initMetaPixel(cfg.domainVerification);
          }
        }
        if (level === 'whitelist') {
          state.modules.googleBase = 'skipped';
          state.modules.metaPixel = 'skipped';
          if (cfg.autoAds) initAdSense('crawler_whitelist');
        }
        if (!fakeTrafficState.blocked && level !== 'whitelist' && cfg.adInteractionGate) {
          setupInteractionTracking();
          setupVisibilityTracking();
        } else if (!fakeTrafficState.blocked && level !== 'whitelist' && !cfg.adInteractionGate) {
          if (cfg.autoAds && !fakeTrafficState.adRequested) initAdSense('no_interaction_gate');
        }

        doc.documentElement.setAttribute('data-ads-status', fakeTrafficState.blocked ? 'blocked-fake-traffic' : (cfg.waitForConsent && !fakeTrafficState.consentGranted ? 'awaiting-consent' : 'ok'));
        if (fakeTrafficState.blocked && level) doc.documentElement.setAttribute('data-fake-traffic', level);
        if (cfg.adShadowMode) doc.documentElement.setAttribute('data-ads-shadow', '1');
        doc.documentElement.setAttribute('data-ads-sdk', VERSION);

        Logger.log('ads-sdk ready', JSON.stringify({
          version: VERSION, adClient: cfg.adClient, channel: cfg.defaultChannel,
          FB_pixelID: cfg.FB_pixelID, ga4Id: cfg.ga4Id || null, autoAds: cfg.autoAds,
          fakeTraffic: level, blocked: fakeTrafficState.blocked, shadowMode: !!cfg.adShadowMode,
          loadReason: fakeTrafficState.loadReason,
        }));

        try {
          if (!fakeTrafficState.telemetryInstalled) {
            fakeTrafficState.telemetryInstalled = true;
            global.addEventListener('pagehide', sendTelemetry);
          }
        } catch (e) {}

        if (whenReadyResolve) whenReadyResolve();
      }

      if (detector && typeof detector.detectStaged === 'function') {
        try {
          var staged = detector.detectStaged({ cacheTtlMs: cfg.fakeTrafficCacheTtlMs, timeoutMs: cfg.fakeTrafficBudgetMs, nodes: (detector && detector.NODES) ? undefined : undefined });
          var budgetTimer = setTimeout(function () {
            fakeTrafficState.timedOut = true;
            finalize('inconclusive', 0, [], true);
          }, budgetMs);
          if (staged && staged.asyncPromise && typeof staged.asyncPromise.then === 'function') {
            staged.asyncPromise.then(function (result) {
              clearTimeout(budgetTimer);
              if (fakeTrafficState.timedOut) {
                fakeTrafficState.level = result && result.level ? result.level : 'inconclusive';
                fakeTrafficState.score = result && typeof result.score === 'number' ? result.score : 0;
                fakeTrafficState.hitRules = result && result.hitRules ? result.hitRules : [];
                fakeTrafficState.nodes = (result && result.nodes) || [];
                fakeTrafficState.cached = !!result.cached;
                return;
              }
              var level = result && result.level ? result.level : 'inconclusive';
              var score = result && typeof result.score === 'number' ? result.score : 0;
              var hitRules = result && result.hitRules ? result.hitRules : [];
              fakeTrafficState.cached = !!result.cached;
              finalize(level, score, hitRules, !!result.timedOut, result && result.nodes);
            }).catch(function (e) {
              clearTimeout(budgetTimer);
              if (!fakeTrafficState.timedOut) finalize('inconclusive', 0, [], false);
            });
          } else {
            clearTimeout(budgetTimer);
            finalize('inconclusive', 0, [], false);
          }
        } catch (e) {
          Logger.warn('fake-traffic detectStaged threw:', String(e));
          finalize('inconclusive', 0, [], false);
        }
      } else if (detector && typeof detector.detect === 'function') {
        detector.detect({ cacheTtlMs: cfg.fakeTrafficCacheTtlMs, timeoutMs: cfg.fakeTrafficBudgetMs }).then(function (result) {
          var level = result && result.level ? result.level : 'inconclusive';
          var score = result && typeof result.score === 'number' ? result.score : 0;
          var hitRules = result && result.hitRules ? result.hitRules : [];
          fakeTrafficState.cached = !!result.cached;
          finalize(level, score, hitRules, !!result.timedOut, result && result.nodes);
        }).catch(function (e) {
          Logger.warn('fake-traffic detect failed:', String(e));
          finalize('inconclusive', 0, [], false);
        });
      } else {
        finalize('clean', 0, [], false);
        if (cfg.autoAds && !fakeTrafficState.adRequested) initAdSense('no_detector');
      }

      try {
        var nav = global.navigator || {};
        Logger.log('client', JSON.stringify({ ua: nav.userAgent || '', platform: nav.platform || '', language: nav.language || '' }));
      } catch (e2) {}
    } catch (e) {
      Logger.error('bootstrap failed:', String(e));
      doc.documentElement.setAttribute('data-ads-status', 'error');
      doc.documentElement.setAttribute('data-ads-sdk', VERSION);
      if (fakeTrafficState.whenReadyResolver) fakeTrafficState.whenReadyResolver();
    }
  });

})(typeof window !== 'undefined' ? window : this);
