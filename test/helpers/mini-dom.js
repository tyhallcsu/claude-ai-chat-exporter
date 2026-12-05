'use strict';

// Tiny DOM for HTML fixtures: parses well-formed markup and answers the
// compound selectors the userscript uses (tag, [attr="v"], comma lists).
// Anything else (descendant combinators, classes) matches nothing.
// Results come back in document order, like the real querySelectorAll.

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link']);

function makeNode(tag, attrs, parent) {
  const node = {
    tagName: tag.toUpperCase(), attrs, children: [], parent, text: '',
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); },
    querySelector(sel) { return queryAll(this, sel)[0] ?? null; },
    querySelectorAll(sel) { return queryAll(this, sel); },
    scrollIntoView() {},
    click() { node.onclick?.(); },
  };
  return node;
}

function parseHtml(html) {
  const root = makeNode('#root', {}, null);
  let cur = root;
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=>/]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  for (let m; (m = re.exec(html));) {
    if (m[1]) {
      if (cur.tagName !== m[1].toUpperCase()) throw new Error(`mismatched </${m[1]}>`);
      cur = cur.parent;
    } else if (m[2]) {
      const attrs = {};
      for (const a of m[3].matchAll(/([^\s=>/]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
      const node = makeNode(m[2], attrs, cur);
      cur.children.push(node);
      if (!m[4] && !VOID.has(m[2].toLowerCase())) cur = node;
    } else if (m[5] && cur !== root) {
      cur.text += m[5].trim();
    }
  }
  if (cur !== root) throw new Error(`unclosed <${cur.tagName}>`);
  return root;
}

function parseCompound(sel) {
  const m = sel.trim().match(/^([a-zA-Z0-9-]*)((?:\[[^\]]+\])*)$/);
  if (!m) return () => false;
  const attrs = [...m[2].matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)].map((a) => [a[1], a[2]]);
  return (n) => (!m[1] || n.tagName === m[1].toUpperCase())
    && attrs.every(([k, v]) => (v === undefined ? n.getAttribute(k) !== null : n.getAttribute(k) === v));
}

function queryAll(root, selector) {
  const tests = selector.split(',').map(parseCompound);
  const out = [];
  const walk = (n) => n.children.forEach((c) => { if (tests.some((t) => t(c))) out.push(c); walk(c); });
  walk(root);
  return out;
}

module.exports = { parseHtml, queryAll };
