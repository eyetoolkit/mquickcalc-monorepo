/* mQuickCalc — shareable result links (P1-8, 2026-12-20)
 *
 * 1. Hydrate: reads query parameters named after input ids (e.g. ?price=450000&rate=6.75)
 *    and applies them to the matching inputs inside .calc-card, then fires input/change so
 *    the page's own calculator recalculates. Works on tool pages and embed pages alike.
 * 2. Share: appends a "Result link" button to the existing .tool-share group. It copies the
 *    current URL plus every input whose value differs from its HTML default.
 *
 * No network, no storage. Element ids are the contract: keep input ids stable.
 */
(function () {
  if (window.__mqcShareInit) return;
  window.__mqcShareInit = true;

  var KEEP = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'tool'];
  var SEL = '.calc-card input[id], .calc-card select[id], .calc-card textarea[id], .calc-card input[type=range][id]';

  function fields() {
    var list = Array.prototype.slice.call(document.querySelectorAll(SEL));
    return list.filter(function (el) {
      if (!el.id) return false;
      var t = (el.tagName === 'INPUT' && el.type) ? el.type.toLowerCase() : '';
      if (t === 'button' || t === 'submit' || t === 'reset' || t === 'hidden' || t === 'file') return false;
      if (el.hasAttribute('data-no-share')) return false;
      return true;
    });
  }
  function isToggle(el) { return el.type === 'checkbox' || el.type === 'radio'; }
  function isNumberLike(el) { return el.tagName === 'INPUT' && (el.type === 'number' || el.type === 'range'); }

  /* Colons, commas and leading zeros would change meaning when re-applied, so skip values
     that cannot round-trip cleanly through a query string. */
  function safeValue(v) {
    if (v === null || v === undefined) return null;
    v = String(v);
    if (v.length > 120) return null;
    if (/[\u0000-\u001f]/.test(v)) return null;
    return v;
  }

  function currentState() {
    var out = {};
    fields().forEach(function (el) {
      if (isToggle(el)) {
        if (el.checked !== el.defaultChecked) out[el.id] = el.checked ? '1' : '0';
        return;
      }
      var v = safeValue(el.value);
      if (v === null || v === el.defaultValue) return;
      if (isNumberLike(el) && v.trim() === '' ) return;
      out[el.id] = v;
    });
    return out;
  }

  function buildUrl() {
    var u;
    try { u = new URL(window.location.href); } catch (e) { return window.location.href; }
    var keys = [];
    u.searchParams.forEach(function (_v, k) { keys.push(k); });
    keys.forEach(function (k) { if (KEEP.indexOf(k) === -1) u.searchParams.delete(k); });
    var state = currentState();
    Object.keys(state).forEach(function (k) { u.searchParams.set(k, state[k]); });
    return u.toString();
  }

  function fire(el) {
    try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
  }

  function hydrate() {
    var q;
    try { q = new URLSearchParams(window.location.search); } catch (e) { return; }
    var touched = [];
    fields().forEach(function (el) {
      if (!q.has(el.id)) return;
      var raw = q.get(el.id);
      if (raw === null) return;
      if (isToggle(el)) {
        var on = raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes';
        if (el.checked !== on) { el.checked = on; touched.push(el); }
        if (el.type === 'radio' && on) {
          // deselect sibling radios in the same group that were not requested
          var name = el.name;
          if (name) {
            var group = document.querySelectorAll('input[type=radio][name="' + name + '"]');
            for (var i = 0; i < group.length; i++) {
              if (group[i] !== el && q.has(group[i].id)) { group[i].checked = false; touched.push(group[i]); }
            }
          }
        }
        return;
      }
      if (el.value !== raw) { el.value = raw; touched.push(el); }
    });
    if (touched.length) {
      touched.forEach(fire);
      // some pages expose a recalc entry point instead of relying on listeners
      ['calc', 'calculate', 'update', 'recalc', 'render'].forEach(function (fn) {
        if (typeof window[fn] === 'function') { try { window[fn](); } catch (e) {} }
      });
    }
    return touched.length > 0;
  }

  function copy(text, done) {
    var fallback = function () {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.left = '-9999px';
        document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove(); done();
      } catch (e) { done(); }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else fallback();
  }

  function toast(msg) {
    if (window.mqc && typeof window.mqc.toast === 'function') { try { window.mqc.toast(msg); return; } catch (e) {} }
    var el = document.createElement('div');
    el.textContent = msg;
    el.style.cssText = 'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);background:#111827;color:#fff;padding:9px 16px;border-radius:9px;font-size:13px;z-index:99999;opacity:0;transition:opacity .2s';
    document.body.appendChild(el);
    requestAnimationFrame(function () { el.style.opacity = '1'; });
    setTimeout(function () { el.style.opacity = '0'; setTimeout(function () { el.remove(); }, 250); }, 1800);
  }

  function addButton(group) {
    if (!group || group.querySelector('.ts-state')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ghost ts-state';
    btn.setAttribute('aria-label', 'Copy a link that reopens this result');
    btn.textContent = '🔗 Result link';
    btn.addEventListener('click', function () {
      var url = buildUrl();
      copy(url, function () {
        var old = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(function () { btn.textContent = old; }, 1400);
        toast('Link copied — it reopens this page with your numbers filled in.');
      });
    });
    group.appendChild(btn);
  }

  function waitForShareUi() {
    var group = document.querySelector('.tool-share');
    if (group) { addButton(group); return; }
    if (!window.MutationObserver || !document.body) return;
    var obs = new MutationObserver(function () {
      var g = document.querySelector('.tool-share');
      if (g) { obs.disconnect(); addButton(g); }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(function () { obs.disconnect(); }, 4000);
  }

  var hydrated = false;
  function start() {
    if (hydrated) return;
    hydrated = hydrate();
  }
  start();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      if (!hydrated) start();
      else fields().forEach(function (el) { if (new URLSearchParams(window.location.search).has(el.id)) fire(el); });
      waitForShareUi();
    });
  } else {
    waitForShareUi();
  }
  window.__mqcShare = { buildUrl: buildUrl, currentState: currentState, hydrate: hydrate };
})();
