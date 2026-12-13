/**
 * ad-tracker.js
 * Frontend-only multi-platform ad click capture, dispatch and Pixel Purchase reporting system
 * Architecture: AdTrackerSDK (physical sensing engine) + AdTrackerHandle (routing & Observer scheduling) + business mount rules
 */
(function (global) {
  'use strict';

  var doc = global.document || (typeof document !== 'undefined' ? document : null);
  if (!doc) return;

  // 默认不打印任何日志；adDebug / adLogsEnabled 为 true 时强制开启；
  // URL 参数优先级最高：?ad_debug=1 临时开启，?ad_debug=0 临时关闭。
  // Prefix [TLGDH].
  var verboseLogs = (function () {
    try {
      var q = (global.location && (global.location.search || '')) +
              (global.location && (global.location.hash || ''));
      if (/[?&]ad_debug=1/.test(q)) return true;
      if (/[?&]ad_debug=0/.test(q)) return false;
    } catch (e) {}
    var adsCfg = global.__ADS_CONFIG__;
    return !!(adsCfg && (adsCfg.adDebug === true || adsCfg.adLogsEnabled === true));
  })();

  function sdkLog() {
    if (!verboseLogs || !global.console || !global.console.log) return;
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[TLGDH]');
    global.console.log.apply(global.console, args);
  }

  function safeQuery(root, selector) {
    if (!root || !selector) return null;
    try { return root.querySelector(selector); } catch (e) {
      try { return root.querySelector(selector.replace(/\.([0-9][\w-]*)/g, '[class~="$1"]')); } catch (e2) { return null; }
    }
  }

  function safeQueryAll(root, selector) {
    if (!root || !selector) return [];
    try { return root.querySelectorAll(selector); } catch (e) {
      try { return root.querySelectorAll(selector.replace(/\.([0-9][\w-]*)/g, '[class~="$1"]')); } catch (e2) { return []; }
    }
  }

  var _pageLoadTime = Date.now();
  var _hasPointerMove = false;
  try {
    doc.addEventListener('pointermove', function () { _hasPointerMove = true; }, { passive: true });
    doc.addEventListener('mousemove', function () { _hasPointerMove = true; }, { passive: true });
    doc.addEventListener('keydown', function () { _hasPointerMove = true; }, { passive: true });
    doc.addEventListener('touchstart', function () { _hasPointerMove = true; }, { passive: true });
  } catch (e) {}
  var isDebugEnv = (function () {
    try {
      if (global.location) {
        var search = global.location.search || '';
        var host = global.location.hostname || '';
        if (search.indexOf('ad_debug=1') > -1 || search.indexOf('debug=1') > -1) return true;
        if (host === 'localhost' || host === '127.0.0.1' || host.indexOf('.test') > -1) return true;
      }
      if (global.localStorage && global.localStorage.getItem('ad_debug') === '1') return true;
    } catch (e) {}
    return false;
  })();

  // adTracker: false 时整体不激活：不挂监听、不回传 Purchase
  try {
    if (global.__ADS_CONFIG__ && global.__ADS_CONFIG__.adTracker === false) {
      sdkLog('ad-tracker disabled by config (adTracker: false)');
      return;
    }
  } catch (e) {}

  // =========================================================================
  // Part 1: AdTrackerSDK (native low-level physical interaction sensing engine)
  // =========================================================================
  if (!global.AdTrackerSDK) {
    var DEFAULT_CONFIG = {
      debug: isDebugEnv,
      adCooldownMs: 1500,        // Per-ad-slot cooldown (ms)
      globalCooldownMs: 800,     // Global click cooldown (ms)
      maxTapMovementPx: 15,      // Max touch movement allowed (beyond = scroll)
      maxTapDurationMs: 450,     // Max touch press duration (beyond = long press)
      interactionWindowMs: 450   // Touch release <-> blur correlation window
    };

    var AD_DOMAIN_REGEX = /(googleads|doubleclick|googlesyndication|taboola|outbrain|adnxs|pubmatic|rubiconproject|smartadserver|criteo|openx)/i;
    var NON_AD_ID_REGEX = /^(googlefcPresent|fb-root|fb_iframe_widget)/i;
    var NON_AD_SRC_REGEX = /(youtube\.com|youtube-nocookie\.com|vimeo\.com|facebook\.com\/plugins|recaptcha|accounts\.google\.com)/i;

    var state = {
      config: Object.assign({}, DEFAULT_CONFIG),
      callbacks: {},
      registeredElements: new Map(),
      adCooldownMap: new Map(),
      globalLastReportTime: 0,
      touch: { active: false, startX: 0, startY: 0, startTime: 0, lastX: 0, lastY: 0, isScroll: false, lastTapCandidate: null },
      mouse: { x: -1, y: -1, isOverAd: false, currentAdElement: null, lastMoveTime: 0 },
      visibility: { isVisible: true, lastHiddenTime: 0 },
      focus: { lastFocusedElement: null, lastFocusedTime: 0 },
      focusRetriever: null
    };


    function isTouchOrTabletDevice() {
      var nav = global.navigator || {};
      return ('ontouchstart' in global) || (nav.maxTouchPoints > 0) || (nav.msMaxTouchPoints > 0);
    }

    function isPointInsideElement(x, y, element) {
      if (!element || typeof element.getBoundingClientRect !== 'function') return false;
      try {
        var rect = element.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      } catch (e) {
        return false;
      }
    }

    function isAdIframe(iframe) {
      if (!iframe || iframe.tagName !== 'IFRAME') return false;
      if (iframe.id && NON_AD_ID_REGEX.test(iframe.id)) return false;
      if (iframe.name && NON_AD_ID_REGEX.test(iframe.name)) return false;
      var src = iframe.getAttribute('src') || '';
      if (src && NON_AD_SRC_REGEX.test(src)) return false;

      if (state.registeredElements.has(iframe)) return true;
      if (iframe.closest && iframe.closest('[data-ad-id], [data-ad-slot], ins.adsbygoogle, #afscontainer1, [id^="afscontainer"], [id^="taboola-"], .tbl-feed-container, [data-ad-format="interstitial"], [data-vignette-loaded], [data-anchor-status]')) {
        return true;
      }

      var parent = iframe.parentElement;
      while (parent && parent !== doc.body && parent !== doc.documentElement) {
        if (state.registeredElements.has(parent)) return true;
        parent = parent.parentElement;
      }

      var idOrName = (iframe.id || '') + ' ' + (iframe.name || '');
      if (/aswift|google_ads_iframe|google_ads_frame/i.test(idOrName)) return true;
      if (src && AD_DOMAIN_REGEX.test(src)) return true;
      return false;
    }

    function isAdElement(element) {
      if (!element || element.nodeType !== 1) return false;
      if (element.id && NON_AD_ID_REGEX.test(element.id)) return false;

      if (state.registeredElements.has(element)) return true;
      if (element.hasAttribute && element.hasAttribute('data-ad-id')) return true;

      var cur = element.parentElement;
      while (cur && cur !== doc.body && cur !== doc.documentElement) {
        if (state.registeredElements.has(cur)) return true;
        if (cur.hasAttribute && cur.hasAttribute('data-ad-id')) return true;
        cur = cur.parentElement;
      }

      if (element.tagName === 'INS' && element.classList && element.classList.contains('adsbygoogle')) return true;
      if (/vignette|interstitial|anchor/i.test((element.id || '') + ' ' + (element.className || '')) ||
          (element.getAttribute && (element.getAttribute('data-ad-format') === 'interstitial' || element.hasAttribute('data-vignette-loaded') || element.hasAttribute('data-anchor-status')))) {
        return true;
      }

      if (element.closest && element.closest('ins.adsbygoogle, #afscontainer1, [id^="afscontainer"], [id^="taboola-"], .tbl-feed-container, [data-ad-format="interstitial"], [data-vignette-loaded], [data-anchor-status]')) {
        return true;
      }

      if (element.tagName === 'IFRAME') return isAdIframe(element);
      return false;
    }

    function resolveAdInfo(targetElement) {
      var result = { adId: 'unknown_ad', adType: 'general_ad', position: '', target: targetElement };
      if (!targetElement) return result;

      // 1. Explicit registration or data-ad-id takes priority
      var curr = targetElement;
      while (curr && curr !== doc.body && curr !== doc.documentElement) {
        var registeredInfo = state.registeredElements.get(curr);
        if (registeredInfo) {
          result.adId = registeredInfo.adId || String(registeredInfo);
          result.adType = registeredInfo.adType || (curr.getAttribute && curr.getAttribute('data-ad-type')) || 'custom_registered';
          result.position = (curr.getAttribute && curr.getAttribute('data-position')) || registeredInfo.position || '';
          return result;
        }
        if (curr.getAttribute && curr.getAttribute('data-ad-id')) {
          result.adId = curr.getAttribute('data-ad-id');
          result.adType = curr.getAttribute('data-ad-type') || 'custom_banner';
          result.position = curr.getAttribute('data-position') || '';
          return result;
        }
        curr = curr.parentElement;
      }

      // 2. Google interstitial ad (Vignette / Interstitial)
      var idOrName = (targetElement.id || '') + ' ' + (targetElement.name || '') + ' ' + (targetElement.className || '');
      var isVignette = /vignette|interstitial/i.test(idOrName) ||
        (targetElement.hasAttribute && (targetElement.hasAttribute('data-vignette-loaded') || targetElement.getAttribute('data-ad-format') === 'interstitial'));
      if (!isVignette && targetElement.parentElement) {
        var pV = targetElement.parentElement;
        while (pV && pV !== doc.body && pV !== doc.documentElement) {
          if (/vignette|interstitial/i.test((pV.id || '') + ' ' + (pV.className || '')) ||
              (pV.hasAttribute && (pV.hasAttribute('data-vignette-loaded') || pV.getAttribute('data-ad-format') === 'interstitial'))) {
            isVignette = true;
            break;
          }
          pV = pV.parentElement;
        }
      }
      if (isVignette) {
        return { adId: 'google_vignette', adType: 'google_adsense', position: 'interstitial', target: targetElement };
      }

      // 3. Google anchor ad (Anchor Ads)
      var isAnchor = /anchor/i.test(idOrName);
      if (!isAnchor && targetElement.parentElement) {
        var pA = targetElement.parentElement;
        while (pA && pA !== doc.body && pA !== doc.documentElement) {
          if (/anchor/i.test((pA.id || '') + ' ' + (pA.className || '')) ||
              (pA.hasAttribute && pA.hasAttribute('data-anchor-status'))) {
            isAnchor = true;
            break;
          }
          pA = pA.parentElement;
        }
      }
      if (isAnchor) {
        return { adId: 'google_anchor_ad', adType: 'google_adsense', position: 'anchor_bar', target: targetElement };
      }

      // 4. Google AFS search ads
      var afsContainer = targetElement.closest && targetElement.closest('#afscontainer1, [id^="afscontainer"]');
      if (afsContainer) {
        return { adId: afsContainer.id || 'afscontainer1', adType: 'google_search_ads', position: 'search_results', target: targetElement };
      }

      // 5. Taboola native feed
      var taboolaContainer = targetElement.closest && targetElement.closest('[id^="taboola-"], .tbl-feed-container');
      if (taboolaContainer) {
        return { adId: taboolaContainer.id || 'taboola_stream', adType: 'taboola', position: 'recommendation_feed', target: targetElement };
      }

      // 6. AdSense standard slots and auto ads
      var ins = (targetElement.closest && targetElement.closest('ins.adsbygoogle')) || (targetElement.querySelector && targetElement.querySelector('ins.adsbygoogle'));
      if (ins && ins.getAttribute) {
        var slot = ins.getAttribute('data-ad-slot');
        if (slot) return { adId: slot, adType: 'google_adsense', position: 'slot_placement', target: targetElement };
        if (ins.getAttribute('data-ad-format') === 'auto' || ins.getAttribute('data-auto-ad-client')) {
          return { adId: 'google_auto_ad', adType: 'google_adsense', position: 'auto_placement', target: targetElement };
        }
        return { adId: 'google_adsense_slot', adType: 'google_adsense', position: 'adsense_placement', target: targetElement };
      }

      // 7. Third-party iframe fallback
      if (targetElement.tagName === 'IFRAME') {
        return { adId: targetElement.id || targetElement.name || 'ad_iframe', adType: 'iframe_ad', position: 'embedded_iframe', target: targetElement };
      }

      return result;
    }

    function findHitAdElements(x, y) {
      var hitList = [];
      if (typeof doc.elementsFromPoint === 'function') {
        var elements = doc.elementsFromPoint(x, y);
        for (var i = 0; i < elements.length; i++) {
          if (isAdElement(elements[i])) hitList.push(elements[i]);
        }
      }
      if (hitList.length === 0) {
        var candidates = doc.querySelectorAll('ins.adsbygoogle, iframe, [data-ad-id], #afscontainer1, [id^="taboola-"]');
        for (var j = 0; j < candidates.length; j++) {
          if (isAdElement(candidates[j]) && isPointInsideElement(x, y, candidates[j])) {
            hitList.push(candidates[j]);
          }
        }
      }
      return hitList;
    }

    function resetFocus() {
      try {
        if (!state.focusRetriever && doc.body) {
          var div = doc.createElement('div');
          div.style.cssText = 'position:fixed;top:-1000px;left:-1000px;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;';
          var input = doc.createElement('input');
          input.type = 'text';
          input.tabIndex = -1;
          input.setAttribute('aria-hidden', 'true');
          div.appendChild(input);
          doc.body.appendChild(div);
          state.focusRetriever = input;
        }
        if (state.focusRetriever) {
          state.focusRetriever.focus({ preventScroll: true });
          state.focusRetriever.blur();
        }
      } catch (err) {}
    }

    function executeAdClick(adInfo) {
      var now = Date.now();
      var adId = adInfo.adId || 'unknown_ad';
      var adType = adInfo.adType || 'general_ad';
      var position = adInfo.position || '';

      if (now - state.globalLastReportTime < state.config.globalCooldownMs) {
        sdkLog('Global click throttled, blocked duplicate:', adId);
        return;
      }
      var lastAdTime = state.adCooldownMap.get(adId) || 0;
      if (now - lastAdTime < state.config.adCooldownMs) {
        sdkLog('Per-ad-slot cooldown throttled, blocked duplicate:', adId);
        return;
      }

      state.globalLastReportTime = now;
      state.adCooldownMap.set(adId, now);

      var eventDetail = { adId: adId, adType: adType, position: position, timestamp: now, target: adInfo.target || null };
      sdkLog('🔥 Valid ad click captured:', eventDetail);
      sdkLog('Valid ad click captured:', adId, '| type:', adType, '| position:', position, '| fbq:', typeof global.fbq);
      sdkLog('[report] Ad click dispatch:', adId, '| type:', adType, '| position:', position);

      try {
        global.dispatchEvent(new CustomEvent('ad_click', { bubbles: true, cancelable: false, detail: eventDetail }));
      } catch (e) {}

      var listeners = state.callbacks.ad_click || [];
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](eventDetail); } catch (cbErr) {}
      }

      resetFocus();
    }

    function checkTouchTapCandidateAsync(candidate) {
      if (!candidate) return;
      setTimeout(function () {
        var activeEl = doc.activeElement;
        if (activeEl && isAdIframe(activeEl)) {
          executeAdClick(resolveAdInfo(activeEl));
          state.touch.lastTapCandidate = null;
          return;
        }
        if (candidate.target && isAdElement(candidate.target) && candidate.target.tagName !== 'IFRAME') {
          executeAdClick(resolveAdInfo(candidate.target));
          state.touch.lastTapCandidate = null;
          return;
        }
        if (candidate.x >= 0 && candidate.y >= 0) {
          var hitAds = findHitAdElements(candidate.x, candidate.y);
          if (hitAds.length > 0) {
            executeAdClick(resolveAdInfo(hitAds[0]));
            state.touch.lastTapCandidate = null;
          }
        }
      }, 50);
    }

    global.addEventListener('touchstart', function (e) {
      if (!e.touches || !e.touches.length) return;
      var t = e.touches[0];
      state.touch = { active: true, startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY, startTime: Date.now(), isScroll: false, lastTapCandidate: null };
    }, { capture: true, passive: true });

    global.addEventListener('touchmove', function (e) {
      if (!state.touch.active || !e.touches || !e.touches.length) return;
      var t = e.touches[0];
      state.touch.lastX = t.clientX;
      state.touch.lastY = t.clientY;
      var dx = t.clientX - state.touch.startX;
      var dy = t.clientY - state.touch.startY;
      if (Math.sqrt(dx * dx + dy * dy) > state.config.maxTapMovementPx) {
        state.touch.isScroll = true;
      }
    }, { capture: true, passive: true });

    function handleTouchFinish(e) {
      if (!state.touch.active) return;
      state.touch.active = false;
      var duration = Date.now() - state.touch.startTime;
      if (state.touch.isScroll || duration > state.config.maxTapDurationMs) {
        state.touch.lastTapCandidate = null;
        return;
      }
      state.touch.lastTapCandidate = { x: state.touch.lastX, y: state.touch.lastY, time: Date.now(), target: e.target };
      checkTouchTapCandidateAsync(state.touch.lastTapCandidate);
    }

    global.addEventListener('touchend', handleTouchFinish, { capture: true, passive: true });
    global.addEventListener('touchcancel', handleTouchFinish, { capture: true, passive: true });

    global.addEventListener('mousemove', function (e) {
      state.mouse.x = e.clientX;
      state.mouse.y = e.clientY;
      state.mouse.lastMoveTime = Date.now();
    }, { passive: true });

    doc.addEventListener('focusin', function (e) {
      var target = (e && e.target) || doc.activeElement;
      if (target && target !== doc.body && target !== doc.documentElement) {
        state.focus.lastFocusedElement = target;
        state.focus.lastFocusedTime = Date.now();
      }
    }, true);

    doc.addEventListener('visibilitychange', function () {
      if (doc.hidden || doc.visibilityState === 'hidden') {
        state.visibility.isVisible = false;
        state.visibility.lastHiddenTime = Date.now();
      } else {
        state.visibility.isVisible = true;
      }
    });

    global.addEventListener('blur', function () {
      var now = Date.now();
      var activeElement = doc.activeElement;

      if (activeElement && isAdIframe(activeElement)) {
        executeAdClick(resolveAdInfo(activeElement));
        state.touch.lastTapCandidate = null;
        return;
      }
      if (activeElement && isAdElement(activeElement) && activeElement !== doc.body && activeElement !== doc.documentElement) {
        executeAdClick(resolveAdInfo(activeElement));
        state.touch.lastTapCandidate = null;
        return;
      }

      // Fallback for activeElement reset when Android opens a new tab
      var candidateFocused = state.focus.lastFocusedElement;
      if (candidateFocused && (now - state.focus.lastFocusedTime < 600) && isAdIframe(candidateFocused)) {
        executeAdClick(resolveAdInfo(candidateFocused));
        state.touch.lastTapCandidate = null;
        return;
      }

      if (state.touch.lastTapCandidate) {
        var cand = state.touch.lastTapCandidate;
        if (now - cand.time <= state.config.interactionWindowMs) {
          if (cand.target && isAdElement(cand.target)) {
            executeAdClick(resolveAdInfo(cand.target));
            state.touch.lastTapCandidate = null;
            return;
          }
          var hitTouchAds = findHitAdElements(cand.x, cand.y);
          if (hitTouchAds.length > 0) {
            executeAdClick(resolveAdInfo(hitTouchAds[0]));
            state.touch.lastTapCandidate = null;
            return;
          }
        }
        state.touch.lastTapCandidate = null;
      }

      if (!state.visibility.isVisible || (now - state.visibility.lastHiddenTime < 250)) {
        sdkLog('Blur caused by page hiding, false report blocked');
        return;
      }

      if (!isTouchOrTabletDevice() || state.mouse.x > 0) {
        if (state.mouse.x < 0 || state.mouse.y < 0 || state.mouse.x > global.innerWidth || state.mouse.y > global.innerHeight) return;
        var hitPcAds = findHitAdElements(state.mouse.x, state.mouse.y);
        if (hitPcAds.length > 0) executeAdClick(resolveAdInfo(hitPcAds[0]));
      }
    });

    doc.addEventListener('click', function (e) {
      var target = e.target;
      if (!target) return;
      var adAnchor = target.closest && target.closest('a[data-ad-id], a.tbl-feed-card, [id^="taboola-"] a');
      if (adAnchor) { executeAdClick(resolveAdInfo(adAnchor)); return; }
      var customAdNode = target.closest && target.closest('[data-ad-id]');
      if (customAdNode && customAdNode.tagName !== 'IFRAME') { executeAdClick(resolveAdInfo(customAdNode)); return; }
      var standardContainer = target.closest && target.closest('ins.adsbygoogle, #afscontainer1, [id^="taboola-"]');
      if (standardContainer && standardContainer.tagName !== 'IFRAME') { executeAdClick(resolveAdInfo(standardContainer)); return; }
      if (isAdElement(target) && target.tagName !== 'IFRAME') executeAdClick(resolveAdInfo(target));
    }, true);

    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', resetFocus);
    } else {
      resetFocus();
    }

    global.AdTrackerSDK = {
      version: '1.1.0',
      trackAdClick: function (adIdOrElement, extra) {
        extra = extra || {};
        if (typeof adIdOrElement === 'object' && adIdOrElement !== null && adIdOrElement.nodeType === 1) {
          var resolved = resolveAdInfo(adIdOrElement);
          executeAdClick({ adId: extra.adId || resolved.adId, adType: extra.adType || resolved.adType, position: extra.position || resolved.position, target: adIdOrElement });
        } else {
          executeAdClick({ adId: String(adIdOrElement), adType: extra.adType || 'custom_manual', position: extra.position || '', target: extra.target || null });
        }
      },
      register: function (element, adId, options) {
        if (!element || !adId) return;
        state.registeredElements.set(element, {
          adId: String(adId),
          adType: (options && options.adType) || null,
          position: (options && options.position) || ''
        });
      },
      resetCooldown: function () {
        state.globalLastReportTime = 0;
        state.adCooldownMap.clear();
      },
      on: function (eventName, cb) {
        if (typeof cb !== 'function') return;
        if (!state.callbacks[eventName]) state.callbacks[eventName] = [];
        state.callbacks[eventName].push(cb);
      },
      resolveAdInfo: resolveAdInfo
    };
  }

  // =========================================================================
  // Part 2: AdTrackerHandle (business routing, MutationObserver & subdomain utilities)
  // =========================================================================
  if (!global.AdTrackerHandle) {
    var typeListeners = {};
    var idListeners = [];
    var clickHistory = [];

    function getSubdomain() {
      try {
        var search = (global.location && global.location.search) || '';
        var match = search.match(/[?&]domain=([^&]+)/i);
        if (match) return match[1].toLowerCase();
        var host = (global.location && global.location.hostname) || '';
        var parts = host.split('.');
        return parts.length > 2 ? parts[0].toLowerCase() : 'www';
      } catch (e) {
        return 'www';
      }
    }

    function isSubdomain(name) {
      var sub = getSubdomain();
      if (!name) return !sub || sub === 'www';
      return sub.indexOf(String(name).toLowerCase()) > -1;
    }

    global.addEventListener('ad_click', function (event) {
      var detail = (event && event.detail) || {};
      var adType = detail.adType || 'other';
      var adId = detail.adId || 'unknown_ad';

      clickHistory.push(detail);
      if (clickHistory.length > 50) clickHistory.shift();

      sdkLog('[route] ad_click:', adId, '| type:', adType, '| position:', detail.position || '');

      var typeCbList = typeListeners[adType] || [];
      for (var i = 0; i < typeCbList.length; i++) {
        try { typeCbList[i](detail); } catch (e1) {
          sdkLog('[route] type listener failed:', adType, e1);
        }
      }
      var allCbList = typeListeners.all || [];
      for (var j = 0; j < allCbList.length; j++) {
        try { allCbList[j](detail); } catch (e2) {
          sdkLog('[route] all listener failed:', e2);
        }
      }
      var idMatched = 0;
      for (var k = 0; k < idListeners.length; k++) {
        var item = idListeners[k];
        var isMatch = (item.pattern instanceof RegExp) ? item.pattern.test(adId) : (item.pattern === adId);
        if (isMatch) {
          idMatched++;
          try { item.callback(detail); } catch (e3) {
            sdkLog('[route] adId listener failed:', adId, e3);
          }
        }
      }
      sdkLog('[route] dispatched:', adId, '| type listeners:', typeCbList.length, '| all:', allCbList.length, '| adId matched:', idMatched);
    });

    var AdTrackerHandle = {
      onType: function (type, callbackOrOptions) {
        var cb = typeof callbackOrOptions === 'function' ? callbackOrOptions : (callbackOrOptions && callbackOrOptions.onClick);
        if (typeof cb !== 'function') return this;
        var types = Array.isArray(type) ? type : [type];
        for (var i = 0; i < types.length; i++) {
          if (!typeListeners[types[i]]) typeListeners[types[i]] = [];
          if (typeListeners[types[i]].indexOf(cb) === -1) typeListeners[types[i]].push(cb);
        }
        sdkLog('[route] onType registered:', types.join(','));
        return this;
      },
      onAdId: function (adIdPattern, callbackOrOptions) {
        var cb = typeof callbackOrOptions === 'function' ? callbackOrOptions : (callbackOrOptions && callbackOrOptions.onClick);
        if (!adIdPattern || typeof cb !== 'function') return this;
        idListeners.push({ pattern: adIdPattern, callback: cb });
        sdkLog('[route] onAdId registered:', adIdPattern instanceof RegExp ? adIdPattern.toString() : adIdPattern);
        return this;
      },
      onAll: function (cb) {
        return this.onType('all', cb);
      },
      report: function (adId, options) {
        options = options || {};
        sdkLog('[route] manual report:', adId, '| type:', options.adType || '', '| position:', options.position || '');
        global.AdTrackerSDK.trackAdClick(adId, options);
      },
      getHistory: function () { return clickHistory.slice(); },
      getSubdomain: getSubdomain,
      isSubdomain: isSubdomain,
      domain: { get: getSubdomain, is: isSubdomain, getSubdomain: getSubdomain, isSubdomain: isSubdomain },
      trackIfAdPresent: function (target, options) {
        options = options || {};
        if (options.adId && typeof options.onClick === 'function' && !options.__onClick_registered__) {
          options.__onClick_registered__ = true;
          this.onAdId(options.adId, options.onClick);
        }

        var targetSelector = typeof target === 'string' ? target : null;
        var el = targetSelector ? safeQuery(doc, targetSelector) : target;

        function attach(adElement, hostEl) {
          var resolved = global.AdTrackerSDK.resolveAdInfo(adElement || hostEl);
          var finalAdId = options.adId || resolved.adId || 'custom_ad';
          var finalAdType = options.adType || resolved.adType || 'google_adsense';
          var finalPos = options.position || resolved.position || '';

          if (adElement && adElement.setAttribute) {
            adElement.__ad_tracked__ = true;
            adElement.setAttribute('data-ad-id', finalAdId);
            adElement.setAttribute('data-ad-type', finalAdType);
            if (finalPos) adElement.setAttribute('data-position', finalPos);
            global.AdTrackerSDK.register(adElement, finalAdId, { adType: finalAdType, position: finalPos });
          }
          if (hostEl && hostEl !== adElement && hostEl.setAttribute) {
            hostEl.__ad_tracked__ = true;
            hostEl.setAttribute('data-ad-id', finalAdId);
            hostEl.setAttribute('data-ad-type', finalAdType);
            if (finalPos) hostEl.setAttribute('data-position', finalPos);
            global.AdTrackerSDK.register(hostEl, finalAdId, { adType: finalAdType, position: finalPos });
          }
          if (typeof options.onAttached === 'function' && hostEl && !hostEl.__ad_onattached_done__) {
            hostEl.__ad_onattached_done__ = true;
            try { options.onAttached(adElement || hostEl, { adId: finalAdId, adType: finalAdType, position: finalPos }); } catch (e) {
              sdkLog('[mount] onAttached failed:', finalAdId, e);
            }
          }
          sdkLog('[mount] attached:', finalAdId, '| type:', finalAdType, '| position:', finalPos);
          return true;
        }

        if (!el) {
          if (options.observe !== false && targetSelector && typeof MutationObserver !== 'undefined') {
            var docObserver = new MutationObserver(function () {
              var foundList = safeQueryAll(doc, targetSelector);
              for (var f = 0; f < foundList.length; f++) {
                if (!foundList[f].__ad_tracked__ && !foundList[f].__ad_attached_handled__) {
                  foundList[f].__ad_attached_handled__ = true;
                  sdkLog('[mount] late element appeared:', targetSelector);
                  AdTrackerHandle.trackIfAdPresent(foundList[f], options);
                }
              }
              if (foundList.length > 0 && !options.multi) {
                try { docObserver.disconnect(); } catch (e) {}
              }
            });
            docObserver.observe(doc.body || doc.documentElement || doc, { childList: true, subtree: true });
            sdkLog('[mount] waiting for element:', targetSelector);
          }
          return false;
        }

        var adNode = el.querySelector ? el.querySelector('iframe, ins.adsbygoogle, a, img, [data-ad-id]') : null;
        var isContainerAnAd = el.tagName === 'IFRAME' || el.tagName === 'INS' || (el.hasAttribute && el.hasAttribute('data-ad-id'));

        if (adNode || isContainerAnAd) {
          var initialNodes = el.querySelectorAll ? el.querySelectorAll('iframe, ins.adsbygoogle, a, img, [data-ad-id]') : [];
          for (var j = 0; j < initialNodes.length; j++) {
            if (!initialNodes[j].__ad_tracked__) attach(initialNodes[j], el);
          }
          var attachResult = attach(adNode || el, el);
          if (options.observe !== false && typeof MutationObserver !== 'undefined' && !el.__ad_child_observer__) {
            el.__ad_child_observer__ = new MutationObserver(function () {
              var dynamicNodes = el.querySelectorAll('iframe, ins.adsbygoogle, a, img, div[id*="aswift"], div[id*="google_ads"]');
              for (var k = 0; k < dynamicNodes.length; k++) {
                if (dynamicNodes[k] !== el && !dynamicNodes[k].__ad_tracked__) attach(dynamicNodes[k], el);
              }
            });
            el.__ad_child_observer__.observe(el, { childList: true, subtree: true });
          }
          return attachResult;
        }

        if (options.observe !== false && typeof MutationObserver !== 'undefined' && !el.__ad_child_observer__) {
          el.__ad_child_observer_target__ = true;
          el.__ad_child_observer__ = new MutationObserver(function () {
            var newNodes = el.querySelectorAll('iframe, ins.adsbygoogle, a, img, [data-ad-id], div[id*="aswift"], div[id*="google_ads"]');
            for (var k = 0; k < newNodes.length; k++) {
              if (newNodes[k] !== el && !newNodes[k].__ad_tracked__) attach(newNodes[k], el);
            }
          });
          el.__ad_child_observer__.observe(el, { childList: true, subtree: true });
        }
        return false;
      },
      autoTrackAll: function (options) {
        options = options || {};
        var selector = 'ins.adsbygoogle, [id^="afscontainer"], [id^="taboola-"], [data-ad-id]';
        function scanAndAttach(root) {
          if (!root || !root.querySelectorAll) return;
          var list = root.querySelectorAll(selector);
          for (var i = 0; i < list.length; i++) {
            var node = list[i];
            if (node.__ad_tracked__ || node.__ad_auto_tracked__) continue;
            var p = node.parentElement;
            var hasDesignatedParent = false;
            while (p && p !== doc.body && p !== doc.documentElement) {
              if (p.__ad_child_observer_target__ || p.hasAttribute('data-ad-id')) { hasDesignatedParent = true; break; }
              p = p.parentElement;
            }
            if (hasDesignatedParent) continue;
            node.__ad_auto_tracked__ = true;
            sdkLog('[mount] auto discovered:', node.id || node.tagName);
            AdTrackerHandle.trackIfAdPresent(node, { observe: true, onClick: options.onClick });
          }
        }
        if (doc.body) scanAndAttach(doc.body);
        doc.addEventListener('DOMContentLoaded', function () { scanAndAttach(doc.body || doc.documentElement); });
        if (typeof MutationObserver !== 'undefined') {
          var autoObserver = new MutationObserver(function () { scanAndAttach(doc.body || doc.documentElement); });
          autoObserver.observe(doc.body || doc.documentElement || doc, { childList: true, subtree: true });
        }
      }
    };

    global.AdTrackerHandle = AdTrackerHandle;
    global.testAdClick = function (adId, adType, position) {
      AdTrackerHandle.report(adId || 'test_slot', { adType: adType || 'custom_manual', position: position || 'demo' });
    };
  }

  // =========================================================================
  // Part 3: Business mount rules (replace with your own ad slot selectors, subdomains and estimated USD unit prices)
  // =========================================================================
  var handle = global.AdTrackerHandle;

  // 1. Business-designated high-value ad slots: report a fixed-amount Meta Purchase by "ad slot × subdomain"
  var CUSTOM_SLOT_RULES = [
    {
      selector: '.ad-home-top-wrap',
      adId: 'Home-Top',
      position: 'home_top',
      valuesBySubdomain: {
        www: 0.16,
        test: 0.16,
        app: 0.16,
        s1: 0.13,
        default: 0.15
      }
    },
    {
      selector: '.ad-list-top-wrap',
      adId: 'List-Top',
      position: 'list_top',
      valuesBySubdomain: {
        www: 0.16,
        test: 0.16,
        app: 0.16,
        s1: 0.13,
        default: 0.15
      }
    },
    {
      selector: '.ad-detail-top-wrap',
      adId: 'Detail-Top',
      position: 'details_top',
      valuesBySubdomain: {
        www: 0.18,
        test: 0.18,
        app: 0.18,
        s1: 0.27,
        default: 0.18
      }
    }
  ];

  // Allow overriding the default rules above via global window.__CUSTOM_AD_RULES__
  var activeRules = Array.isArray(global.__CUSTOM_AD_RULES__) ? global.__CUSTOM_AD_RULES__ : CUSTOM_SLOT_RULES;

  function isClickTrusted() {
    if (Date.now() - _pageLoadTime < 300) return false;
    var nav = global.navigator || {};
    var isTouchDevice = (typeof nav.maxTouchPoints === 'number' && nav.maxTouchPoints > 0);
    if (!isTouchDevice && !_hasPointerMove) return false;
    return true;
  }
  function reportMetaPurchase(adId, val) {
    var sub = handle.domain.getSubdomain();
    try {
      if (global.__ADS_SDK__ && global.__ADS_SDK__.fakeTraffic && global.__ADS_SDK__.fakeTraffic.blocked) {
        sdkLog('[report] skipped: fakeTraffic blocked');
        return;
      }
      if (global.__ADS_SDK__ && global.__ADS_SDK__.fakeTraffic && global.__ADS_SDK__.fakeTraffic.isCrawlerWhitelist) {
        sdkLog('[report] skipped: crawler whitelist');
        return;
      }
    } catch (e) {}
    if (!isClickTrusted()) {
      sdkLog('[report] skipped: click not trusted');
      return;
    }
    if (typeof val === 'number' && !isNaN(val) && val > 0 && typeof global.fbq === 'function') {
      sdkLog('[report] Meta Purchase start:', adId, '| subdomain:', sub, '| value:', val, 'USD');
      global.fbq('track', 'Purchase', { value: val, currency: 'USD' });
      sdkLog('[report] Meta Purchase reported:', adId, '| subdomain:', sub, '| value:', val, 'USD');
    } else {
      sdkLog('[report] Meta Purchase not reported:', adId, '| reason:', typeof global.fbq === 'function' ? 'missing value' : 'fbq unavailable');
    }
  }

  sdkLog('ad-tracker.js loaded v' + (global.AdTrackerSDK && global.AdTrackerSDK.version) +
    '| mount rules:', activeRules.length, '| subdomain:', handle.domain.getSubdomain() +
    '| fbq:', typeof global.fbq);

  for (var r = 0; r < activeRules.length; r++) {
    (function (rule) {
      var matched = safeQueryAll(doc, rule.selector).length;
      sdkLog('Rule mount:', rule.adId, '| selector:', rule.selector, '| matched elements:', matched);
      handle.trackIfAdPresent(rule.selector, {
        adId: rule.adId,
        adType: 'google_adsense',
        position: rule.position,
        observe: true,
        multi: true,
        onClick: function () {
          var sub = handle.domain.getSubdomain();
          var map = rule.valuesBySubdomain || {};
          var val = (typeof map[sub] === 'number') ? map[sub] : map.default;
          reportMetaPurchase(rule.adId, val);
        }
      });
    })(activeRules[r]);
  }

  // 2. Auto Ads predefined listeners (report Meta Purchase by default; values overridable via window.__ADS_CONFIG__.autoAdValues)
  var autoAdValues = (global.__ADS_CONFIG__ && global.__ADS_CONFIG__.autoAdValues) || {};
  function resolveAutoAdValue(adId, fallbackVal) {
    return typeof autoAdValues[adId] === 'number' ? autoAdValues[adId] : fallbackVal;
  }

  handle.trackIfAdPresent('[id*="vignette"], [class*="vignette"], ins[data-ad-format="interstitial"], ins[data-vignette-loaded], [data-vignette-loaded]', {
    adId: 'google_vignette',
    adType: 'google_adsense',
    position: 'interstitial',
    observe: true,
    multi: true,
    onClick: function (detail) {
      sdkLog('Interstitial ad click:', JSON.stringify({ adId: detail.adId, position: detail.position }));
      reportMetaPurchase(detail.adId || 'google_vignette', resolveAutoAdValue('google_vignette', 0.20));
    }
  });

  handle.trackIfAdPresent('ins.adsbygoogle[data-ad-format="auto"]', {
    adId: 'google_auto_ad',
    adType: 'google_adsense',
    position: 'auto_placement',
    observe: true,
    multi: true,
    onClick: function (detail) {
      sdkLog('Auto ad click:', JSON.stringify({ adId: detail.adId, position: detail.position }));
      reportMetaPurchase(detail.adId || 'google_auto_ad', resolveAutoAdValue('google_auto_ad', 0.15));
    }
  });

  handle.trackIfAdPresent('[id*="anchor"], ins[data-anchor-status]', {
    adId: 'google_anchor_ad',
    adType: 'google_adsense',
    position: 'anchor_bar',
    observe: true,
    multi: true,
    onClick: function (detail) {
      sdkLog('Anchor ad click:', JSON.stringify({ adId: detail.adId, position: detail.position }));
      reportMetaPurchase(detail.adId || 'google_anchor_ad', resolveAutoAdValue('google_anchor_ad', 0.15));
    }
  });

  // 3. Site-wide ad click unified fallback recording (no Purchase report)
  handle.onAll(function (detail) {
    try {
      if (global.sessionStorage) {
        global.sessionStorage.setItem('__last_ad_click__', JSON.stringify({
          adId: detail.adId,
          adType: detail.adType,
          position: detail.position,
          time: detail.timestamp
        }));
      }
    } catch (e) {}
  });

  // 4. Start site-wide existing and lazy-loaded ad auto-discovery
  handle.autoTrackAll({ verbose: isDebugEnv });

})(typeof window !== 'undefined' ? window : this);
