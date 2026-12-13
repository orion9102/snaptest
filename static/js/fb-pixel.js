/**
 * fb-pixel.js — Meta Pixel 独立封装（备用）
 *
 * ads-sdk.js 的 initMetaPixel() 已内置相同逻辑，此文件保留作为：
 * 1. 不加载完整 ads-sdk.js 时的轻量替代
 * 2. 学习 / 调试参考
 *
 * 用法：
 *   <script>window.__FB_PIXEL_CONFIG__={FB_pixelID:'...',domainVerification:'...'}</script>
 *   <script src="/static/js/fb-pixel.js" defer></script>
 */
(function (global) {
  'use strict';

  var doc = global.document;
  if (!doc) return;

  var cfg = global.__FB_PIXEL_CONFIG__;
  // 占位符（值全部由 x/X 组成，如 "XXXXXXXXXXXXXXXX"）视为未配置
  if (cfg) {
    for (var k in cfg) {
      if (Object.prototype.hasOwnProperty.call(cfg, k) && typeof cfg[k] === 'string' && /^[xX]+$/.test(cfg[k].replace(/^(G-|ca-pub-)/, ''))) {
        delete cfg[k];
      }
    }
  }
  // 未配置 FB_pixelID：完全不注入任何 Facebook 代码，静默退出（不报错）
  if (!cfg || !cfg.FB_pixelID) return;

  // 域名验证 meta
  if (cfg.domainVerification) {
    var meta = doc.createElement('meta');
    meta.setAttribute('name', 'facebook-domain-verification');
    meta.setAttribute('content', cfg.domainVerification);
    doc.head.appendChild(meta);
  }

  // fbevents.js + init + ViewContent
  !function (f, b, e, v, n, t, s) {
    if (f.fbq) return;
    n = f.fbq = function () {
      n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
    };
    if (!f._fbq) f._fbq = n;
    n.push = n;
    n.loaded = !0;
    n.version = '2.0';
    n.queue = [];
    t = b.createElement(e);
    t.async = !0;
    t.src = v;
    s = b.getElementsByTagName(e)[0];
    if (s && s.parentNode) s.parentNode.insertBefore(t, s);
    else (b.head || b.documentElement).appendChild(t);
  }(global, doc, 'script', 'https://connect.facebook.net/en_US/fbevents.js');

  global.fbq('init', cfg.FB_pixelID);
  global.fbq('track', 'ViewContent');

  if (global.console && global.console.log) {
    global.console.log('[fb-pixel] initialized & ViewContent reported, Pixel ID=' + cfg.FB_pixelID);
  }

})(typeof window !== 'undefined' ? window : this);