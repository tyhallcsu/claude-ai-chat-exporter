// Minimal GM_* shim for the e2e page. Values persist in localStorage for
// the browser context; notifications, menu commands and clipboard writes are
// recorded on window for the test to read. No GM_xmlhttpRequest: the tracker
// bridge is off by default and the script checks for it before use.
(() => {
  const KEY = '__e2e_gm__';
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  window.__e2e = { notes: [], menu: {}, clipboard: null };
  window.GM_getValue = (k, d) => { const s = read(); return k in s ? s[k] : d; };
  window.GM_setValue = (k, v) => { const s = read(); s[k] = v; localStorage.setItem(KEY, JSON.stringify(s)); };
  window.GM_notification = (o) => { window.__e2e.notes.push(typeof o === 'string' ? o : o?.text); };
  window.GM_registerMenuCommand = (name, fn) => { window.__e2e.menu[name] = fn; };
  window.GM_setClipboard = (t) => { window.__e2e.clipboard = t; };
})();
