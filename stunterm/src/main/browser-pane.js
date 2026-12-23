'use strict';

const { EventEmitter } = require('node:events');

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'file:']);
const VALID_OPS = new Set(['click', 'fill', 'press']);

function makeError(code, message, status = 400) {
  const err = new Error(message || code);
  err.code = code;
  err.status = status;
  return err;
}

function validateBrowserUrl(url) {
  if (typeof url !== 'string' || !url.trim()) throw makeError('bad_url', 'invalid browser url', 400);
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw makeError('bad_url', 'malformed browser url', 400);
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw makeError('bad_url', `unsupported protocol: ${parsed.protocol}`, 400);
  }
  return parsed.href;
}

function defaultCreateView() {
  const { WebContentsView } = require('electron');
  return new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
}

const SEL_FN = `(el)=>el.id?'#'+CSS.escape(el.id):el.tagName.toLowerCase()+(typeof el.className==='string'?el.className.trim().split(/\\s+/).filter(Boolean).slice(0,2).map((c)=>'.'+CSS.escape(c)).join(''):'')`;

function buildSnapshotScript(selector, maxNodes) {
  const opts = JSON.stringify({ selector: selector || '', maxNodes: Math.max(1, Number(maxNodes) || 150) });
  return `(()=>{const o=${opts},root=o.selector?document.querySelector(o.selector):document;` +
    `if(!root)return{url:location.href,title:document.title,elements:[]};` +
    `const sel=${SEL_FN},q='a[href],button,input,select,textarea,[role],[tabindex],h1,h2,h3,nav,main,form,header,footer';` +
    `const elements=Array.from(root.querySelectorAll(q)).slice(0,o.maxNodes).map((el,i)=>{const r=el.getBoundingClientRect();` +
    `return{ref:'e'+i,tag:el.tagName.toLowerCase(),role:el.getAttribute('role')||'',text:(el.innerText||el.value||el.getAttribute('aria-label')||'').trim().slice(0,120),` +
    `selector:sel(el),rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}};});` +
    `return{url:location.href,title:document.title,elements};})()`;
}

function buildActScript(payload) {
  return `(()=>{const p=${JSON.stringify(payload)},el=p.selector?document.querySelector(p.selector):document.activeElement;` +
    `if(!el)return{ok:false,code:'not_found',status:404,error:'element not found'};` +
    `if(p.op==='click'){el.click();return{ok:true};}` +
    `if(p.op==='fill'){el.focus();el.value=p.value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));return{ok:true};}` +
    `if(p.op==='press'){el.focus();el.dispatchEvent(new KeyboardEvent('keydown',{key:p.key,bubbles:true}));el.dispatchEvent(new KeyboardEvent('keyup',{key:p.key,bubbles:true}));return{ok:true};}` +
    `return{ok:false,code:'bad_op',status:400,error:'unsupported op'};})()`;
}

const PICKER_SCRIPT = `(()=>new Promise((resolve)=>{const box=document.createElement('div'),sel=${SEL_FN};` +
  `Object.assign(box.style,{position:'fixed',pointerEvents:'none',zIndex:'2147483647',border:'2px solid #2563eb',background:'rgba(37,99,235,0.12)',boxSizing:'border-box'});` +
  `document.documentElement.appendChild(box);` +
  `const cleanup=()=>{window.removeEventListener('mousemove',onMove,true);window.removeEventListener('click',onClick,true);window.removeEventListener('keydown',onKey,true);box.remove();};` +
  `const onMove=(e)=>{const el=document.elementFromPoint(e.clientX,e.clientY);if(!el||el===box)return;const r=el.getBoundingClientRect();Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});};` +
  `const onKey=(e)=>{if(e.key==='Escape'){e.preventDefault();cleanup();resolve(null);}};` +
  `const onClick=(e)=>{e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();const el=document.elementFromPoint(e.clientX,e.clientY)||e.target;cleanup();` +
  `const r=el.getBoundingClientRect(),cs=getComputedStyle(el);` +
  `resolve({selector:sel(el),tag:el.tagName.toLowerCase(),text:(el.innerText||el.value||'').trim().slice(0,120),` +
  `rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)},` +
  `styles:{color:cs.color,backgroundColor:cs.backgroundColor,fontSize:cs.fontSize}});};` +
  `window.addEventListener('mousemove',onMove,true);window.addEventListener('click',onClick,true);window.addEventListener('keydown',onKey,true);}))()`;

function formatPickedSummary(info) {
  const tag = info.tag || 'element';
  const sel = info.selector || tag;
  const text = info.text ? ` "${String(info.text).slice(0, 50)}"` : '';
  const r = info.rect || {};
  const size = Number.isFinite(r.width) ? ` (${Math.round(r.width)}x${Math.round(r.height)})` : '';
  return `<${tag}> ${sel}${text}${size}`;
}

class BrowserPane extends EventEmitter {
  constructor({ win = null, createViewFn = null, maxLogs = 100, now = Date.now } = {}) {
    super();
    this.win = win;
    this.createViewFn = createViewFn || defaultCreateView;
    this.maxLogs = Number.isFinite(maxLogs) && maxLogs > 0 ? Math.floor(maxLogs) : 100;
    this.now = now;
    this.view = null;
    this.url = '';
    this.title = '';
    this.lastLoadError = null;
    this._failedThisLoad = false;
    this._logs = [];
    this._handlers = null;
  }

  _requireWc() {
    if (!this.view || !this.view.webContents) throw makeError('browser_not_open', 'browser pane is not open', 503);
    return this.view.webContents;
  }

  _pushLog(entry) {
    this._logs.push(entry);
    if (this._logs.length > this.maxLogs) this._logs.splice(0, this._logs.length - this.maxLogs);
  }

  _attachEvents(wc) {
    const onConsole = (_ev, level, message, line, sourceId) => {
      this._pushLog({ level, message, line, sourceId, ts: this.now() });
    };
    const onStartLoading = () => {
      this._failedThisLoad = false;
      this.lastLoadError = null;
    };
    const onFailLoad = (_ev, code, desc, validatedURL, isMainFrame) => {
      this._pushLog({ level: 3, message: `load failed (${code}): ${desc}`, sourceId: validatedURL || this.url, ts: this.now() });
      if (isMainFrame !== false && code !== -3) {
        this._failedThisLoad = true;
        this.lastLoadError = { code, description: desc || '', url: validatedURL || this.url };
        this.emit('state', this.status());
      }
    };
    const onNavigate = (_ev, navUrl) => {
      if (navUrl && !String(navUrl).startsWith('chrome-error://')) this.url = navUrl;
      if (!this._failedThisLoad) this.lastLoadError = null;
      this.emit('state', this.status());
    };
    const onFinishLoad = () => {
      if (!this._failedThisLoad) {
        this.lastLoadError = null;
        this.emit('state', this.status());
      }
    };
    const onTitle = (_ev, title) => { this.title = title || ''; this.emit('state', this.status()); };
    this._handlers = [
      ['console-message', onConsole], ['did-start-loading', onStartLoading], ['did-fail-load', onFailLoad],
      ['did-navigate', onNavigate], ['did-finish-load', onFinishLoad], ['page-title-updated', onTitle],
    ];
    for (const [ev, fn] of this._handlers) wc.on(ev, fn);
  }

  open(url, bounds) {
    const cleanUrl = validateBrowserUrl(url);
    if (!this.view) {
      const view = this.createViewFn();
      this.view = view;
      if (this.win && this.win.contentView && typeof this.win.contentView.addChildView === 'function') {
        this.win.contentView.addChildView(view);
      }
      this._attachEvents(view.webContents);
    }
    this._failedThisLoad = false;
    this.lastLoadError = null;
    if (bounds) this.setBounds(bounds);
    this.url = cleanUrl;
    return this.view.webContents.loadURL(cleanUrl);
  }

  setBounds(bounds) {
    if (this.view && typeof this.view.setBounds === 'function') this.view.setBounds(bounds);
  }

  navigate(url) {
    const wc = this._requireWc();
    const cleanUrl = validateBrowserUrl(url);
    this._failedThisLoad = false;
    this.lastLoadError = null;
    this.url = cleanUrl;
    return wc.loadURL(cleanUrl);
  }

  back() {
    const wc = this._requireWc();
    if (typeof wc.canGoBack !== 'function' || wc.canGoBack()) wc.goBack();
  }

  forward() {
    const wc = this._requireWc();
    if (typeof wc.canGoForward !== 'function' || wc.canGoForward()) wc.goForward();
  }

  reload() {
    const wc = this._requireWc();
    this._failedThisLoad = false;
    this.lastLoadError = null;
    wc.reload();
  }

  toggleDevTools() {
    const wc = this._requireWc();
    if (typeof wc.toggleDevTools === 'function') return wc.toggleDevTools();
    if (typeof wc.isDevToolsOpened === 'function' && wc.isDevToolsOpened()) return wc.closeDevTools();
    return wc.openDevTools({ mode: 'detach' });
  }

  close() {
    if (!this.view) return;
    const view = this.view;
    const wc = view.webContents;
    if (wc && this._handlers && typeof wc.off === 'function') {
      for (const [ev, fn] of this._handlers) wc.off(ev, fn);
    }
    this._handlers = null;
    if (this.win && this.win.contentView && typeof this.win.contentView.removeChildView === 'function') {
      this.win.contentView.removeChildView(view);
    }
    if (wc && typeof wc.close === 'function') wc.close();
    this.view = null;
    this.url = '';
    this.title = '';
    this.lastLoadError = null;
    this._failedThisLoad = false;
    this.emit('state', this.status());
  }

  status() {
    const errors = this._logs.filter((entry) => entry.level >= 2);
    return { open: Boolean(this.view), url: this.url, title: this.title, errorCount: errors.length, errors, loadError: this.lastLoadError };
  }

  logs({ errorsOnly = false } = {}) {
    return errorsOnly ? this._logs.filter((entry) => entry.level >= 2) : this._logs.slice();
  }

  clearLogs() { this._logs = []; }

  async snapshot({ selector = '', maxNodes = 150 } = {}) {
    const wc = this._requireWc();
    const res = await wc.executeJavaScript(buildSnapshotScript(selector, maxNodes));
    if (Array.isArray(res)) return { url: this.url, title: this.title, elements: res };
    return {
      url: (res && res.url) || this.url,
      title: (res && res.title) || this.title,
      elements: res && Array.isArray(res.elements) ? res.elements : [],
    };
  }

  async act({ op, selector, value, key } = {}) {
    const wc = this._requireWc();
    if (!VALID_OPS.has(op)) throw makeError('bad_op', `unsupported action op: ${op}`, 400);
    if ((op === 'click' || op === 'fill') && (typeof selector !== 'string' || !selector.trim())) {
      throw makeError('bad_selector', 'selector is required', 400);
    }
    if (op === 'press' && (typeof key !== 'string' || !key)) {
      throw makeError('bad_key', 'key is required', 400);
    }
    const res = await wc.executeJavaScript(buildActScript({
      op, selector: selector || '', value: value == null ? '' : String(value), key: key || '',
    }));
    if (res && res.ok === false) throw makeError(res.code || 'act_failed', res.error || 'action failed', res.status || 404);
    return { ok: true };
  }

  async pickElement() {
    const wc = this._requireWc();
    const info = await wc.executeJavaScript(PICKER_SCRIPT);
    if (!info) throw makeError('pick_cancelled', 'element pick cancelled', 499);
    const summary = formatPickedSummary(info);
    this.emit('picked', { info, summary });
    return info;
  }

  async screenshot() {
    const wc = this._requireWc();
    const img = await wc.capturePage();
    return img.toPNG();
  }
}

module.exports = { BrowserPane, validateBrowserUrl };
