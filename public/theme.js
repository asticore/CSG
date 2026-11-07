(function () {
  'use strict';
  var KEY = 'csg-theme', root = document.documentElement, mq = null;
  try { mq = window.matchMedia('(prefers-color-scheme: dark)'); } catch (e) { /* no matchMedia */ }
  function saved() {
    try { var v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch (e) { return 'auto'; }
  }
  function apply() {
    var m = saved();
    var t = m === 'auto' ? (mq && mq.matches ? 'dark' : 'light') : m;
    root.dataset.theme = t;
    paintButtons();
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#0b1220' : '#0b1f4d');
    try { document.dispatchEvent(new CustomEvent('csg-theme', { detail: { mode: m, theme: t } })); } catch (e) { /* ignore */ }
  }
  function paintButtons() {
    var cur = saved(), bs = document.querySelectorAll('[data-theme-set]');
    for (var i = 0; i < bs.length; i++) bs[i].setAttribute('aria-pressed', bs[i].getAttribute('data-theme-set') === cur ? 'true' : 'false');
  }
  function set(mode) {
    mode = mode === 'light' || mode === 'dark' ? mode : 'auto';
    try { if (mode === 'auto') localStorage.removeItem(KEY); else localStorage.setItem(KEY, mode); } catch (e) { /* storage blocked */ }
    apply();
  }
  if (mq) { var on = function () { if (saved() === 'auto') apply(); }; if (mq.addEventListener) mq.addEventListener('change', on); else if (mq.addListener) mq.addListener(on); }
  window.CSGTheme = { get: saved, set: set };
  apply();
  // Pages with a plain Auto/Light/Dark button group (login, guest form): <button data-theme-set="auto|light|dark">
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-theme-set]') : null;
    if (b) set(b.getAttribute('data-theme-set'));
  });
  document.addEventListener('DOMContentLoaded', paintButtons);
})();
