// ==UserScript==
// @name         网易云已授权音频批量下载器
// @namespace    codex.local/authorized-audio
// @version      2.1.1
// @description  勾选歌单歌曲，逐首播放并下载本次播放产生的 HTTP(S) 音频流。仅用于已获授权内容。
// @author       Codex
// @match        https://music.163.com/*
// @run-at       document-start
// @noframes
// @updateURL    https://raw.githubusercontent.com/sillybbbbb/netease-authorized-audio-downloader/main/netease-authorized-audio-downloader.user.js
// @downloadURL  https://raw.githubusercontent.com/sillybbbbb/netease-authorized-audio-downloader/main/netease-authorized-audio-downloader.user.js
// @grant        GM_download
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      music.163.com
// @connect      126.net
// @connect      127.net
// @connect      163.com
// @connect      163yun.com
// @connect      *
// ==/UserScript==

(() => {
  'use strict';

  try {
    if (window.top !== window.self) return;
  } catch {
    return;
  }

  const MEDIA_EVENT = 'ncm-adl-media-url-v2';
  const DOC_GUARD = 'ncmAdlV2';
  const WIN_GUARD = '__ncmAdlBootstrapV2';
  const ROW_MARKER = 'ncmAdlReadyV2';
  const STYLE_ID = 'ncm-adl-style-v2';
  const PREFIX = '[授权音频下载器]';

  if (window[WIN_GUARD]) return;
  if (document?.documentElement?.dataset?.[DOC_GUARD] === '1') return;
  window[WIN_GUARD] = true;

  function markDocumentGuard() {
    if (document?.documentElement?.dataset) {
      document.documentElement.dataset[DOC_GUARD] = '1';
    }
  }
  markDocumentGuard();

  const CONFIG = {
    streamTimeoutMs: 20_000,
    pollIntervalMs: 200,
    playbackWarmupMs: 1_500,
    betweenTracksMs: 800,
    probeTimeoutMs: 12_000,
    probeMaxBytes: 65_536,
    downloadTimeoutMs: 180_000,
    selectors: {
      frame: '#g_iframe',
      songRows: 'table.m-table tbody tr',
      playButton: '[data-res-action="play"][data-res-type="18"][data-res-id]',
      title: '.ttc .txt a[href*="/song?id="] b[title], .ttc .txt a[href*="/song?id="]',
      artistLinks: 'a[href*="/artist?id="]',
      artistPageName: '#artist-name, .n-artist .sname',
      artistCellFallback: 'td:nth-last-child(2) .text[title], td:nth-last-child(2) .text',
      currentSongLink: '#g_player .words a[href*="/song?id="]',
      playerPauseButton: '#g_player .btns a.ply.pas, #g_player .btns a[data-action="pause"]',
    },
  };

  const NON_MEDIA_INITIATORS = new Set([
    'img',
    'image',
    'css',
    'script',
    'link',
    'beacon',
    'iframe',
    'frame',
    'navigation',
    'font',
  ]);

  const state = {
    selectedKeys: new Set(),
    mediaElementEvents: [],
    networkEvents: [],
    mediaSequence: 0,
    running: false,
    stopRequested: false,
    autoPauseAfterCapture: true,
    muteDuringBatch: true,
    toolbar: null,
    toolbarCollapsed: false,
    toolbarHidden: false,
    preserveStatus: false,
    refreshTimer: null,
    frameObserver: null,
    observedFrameDoc: null,
    observedFrameEl: null,
    lastPageKey: '',
  };

  const originalMuteState = new WeakMap();

  const log = (...args) => console.log(PREFIX, ...args);
  const warn = (...args) => console.warn(PREFIX, ...args);

  const STYLE_TEXT = `
    #ncm-adl-toolbar-v2 {
      position: fixed;
      z-index: 2147483646;
      top: 12px;
      right: 12px;
      width: 268px;
      padding: 10px 12px;
      color: #222;
      background: rgba(255,255,255,.98);
      border: 1px solid #d5d5d5;
      border-radius: 8px;
      box-shadow: 0 4px 18px rgba(0,0,0,.2);
      font: 13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-title {
      font-weight: 700;
      font-size: 13px;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-win-btns {
      display: inline-flex;
      gap: 4px;
      flex-shrink: 0;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-win-btn {
      flex: 0 0 auto;
      width: 22px;
      height: 22px;
      padding: 0;
      line-height: 20px;
      text-align: center;
      border: 1px solid #d8d8d8;
      border-radius: 4px;
      background: #fafafa;
      color: #444;
      cursor: pointer;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-body {
      margin-top: 8px;
    }
    #ncm-adl-toolbar-v2.ncm-adl-collapsed .ncm-adl-body {
      display: none;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-options {
      display: flex;
      flex-direction: column;
      gap: 3px;
      margin-top: 6px;
      font-size: 12px;
      color: #444;
    }
    #ncm-adl-toolbar-v2 label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
      user-select: none;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-actions {
      display: flex;
      gap: 6px;
      margin: 8px 0;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-actions button {
      flex: 1;
      padding: 5px 8px;
      border: 1px solid #ccc;
      border-radius: 5px;
      background: #fff;
      cursor: pointer;
    }
    #ncm-adl-toolbar-v2 button.ncm-adl-primary {
      color: #fff;
      border-color: #c20c0c;
      background: #c20c0c;
    }
    #ncm-adl-toolbar-v2 button:disabled {
      opacity: .55;
      cursor: not-allowed;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-status {
      min-height: 38px;
      padding: 6px;
      color: #555;
      background: #f6f6f6;
      border-radius: 4px;
      word-break: break-word;
    }
    .ncm-adl-select-wrap-v2 {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      margin-right: 5px;
      vertical-align: middle;
    }
    .ncm-adl-select-wrap-v2 input {
      width: 14px;
      height: 14px;
      margin: 0;
    }
    .ncm-adl-row-state-v2 {
      min-width: 14px;
      color: #777;
      font-size: 12px;
    }
  `;

  function normalizeText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function parseSongId(value) {
    const match = String(value || '').match(/[?&#]id=(\d+)/);
    return match ? match[1] : '';
  }

  function sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function getPageWindow() {
    return typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  }

  function getContexts() {
    const contexts = [];
    const visited = new Set();

    function visit(targetWindow) {
      if (!targetWindow || visited.has(targetWindow)) return;
      visited.add(targetWindow);
      try {
        const targetDocument = targetWindow.document;
        void targetDocument.documentElement;
        contexts.push({ win: targetWindow, doc: targetDocument });
        for (let index = 0; index < targetWindow.frames.length; index += 1) {
          visit(targetWindow.frames[index]);
        }
      } catch {
        // 不访问跨域 frame。
      }
    }

    visit(getPageWindow());
    return contexts;
  }

  function ensureStyle(targetDocument) {
    if (!targetDocument?.documentElement || targetDocument.getElementById(STYLE_ID)) return;
    const style = targetDocument.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE_TEXT;
    (targetDocument.head || targetDocument.documentElement).appendChild(style);
  }

  function getPlaylistFrame() {
    return document.querySelector(CONFIG.selectors.frame);
  }

  function getCurrentPageKey(frame) {
    try {
      const frameHref = frame?.contentWindow?.location?.href;
      if (frameHref && frameHref !== 'about:blank') return frameHref;
    } catch {
      // frame 跨域或导航中。
    }
    return `${location.pathname}${location.search}${location.hash}`;
  }

  function getSongRows() {
    const frame = getPlaylistFrame();
    let playlistDocument;
    try {
      playlistDocument = frame?.contentDocument;
    } catch {
      return [];
    }
    if (!playlistDocument) return [];

    ensureStyle(playlistDocument);
    return [...playlistDocument.querySelectorAll(CONFIG.selectors.songRows)].filter((row) =>
      row.querySelector(CONFIG.selectors.playButton),
    );
  }

  function getTrack(row, index = 0) {
    const playButton = row.querySelector(CONFIG.selectors.playButton);
    const id = String(playButton?.dataset?.resId || '');
    const rawTitleEl = row.querySelector(CONFIG.selectors.title);
    const titleB = rawTitleEl?.querySelector?.('b[title]') || rawTitleEl;
    const title = normalizeText(
      titleB?.getAttribute?.('title') ||
      rawTitleEl?.getAttribute?.('title') ||
      rawTitleEl?.textContent ||
      `歌曲 ${index + 1}`,
    );

    let artist = '';
    const artistLinks = [...(row.querySelectorAll?.(CONFIG.selectors.artistLinks) || [])];
    if (artistLinks.length) {
      const titledContainer = artistLinks[0].closest?.('.text[title]');
      artist = normalizeText(titledContainer?.getAttribute?.('title'));
      if (!artist) {
        const names = [];
        const seenNames = new Set();
        for (const link of artistLinks) {
          const name = normalizeText(link.getAttribute?.('title') || link.textContent);
          if (name && !seenNames.has(name)) {
            seenNames.add(name);
            names.push(name);
          }
        }
        artist = names.join('/');
      }
    }

    if (!artist) {
      const pageArtist = row.ownerDocument?.querySelector?.(CONFIG.selectors.artistPageName);
      artist = normalizeText(pageArtist?.getAttribute?.('title') || pageArtist?.textContent);
    }

    if (!artist) {
      const fallbackNode = row.querySelector?.(CONFIG.selectors.artistCellFallback);
      const fallbackCell = fallbackNode?.closest?.('td') || fallbackNode;
      const hasAlbumLink = Boolean(fallbackCell?.querySelector?.('a[href*="/album?id="]'));
      const candidateText = normalizeText(
        fallbackNode?.getAttribute?.('title') || fallbackNode?.textContent,
      );
      if (candidateText && !hasAlbumLink && !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(candidateText)) {
        artist = candidateText;
      }
    }

    if (!artist) artist = '未知歌手';
    const key = id ? `id:${id}` : `invalid:${index}`;
    return { key, id, title, artist };
  }

  function findRowByKey(key) {
    const rows = getSongRows();
    for (let index = 0; index < rows.length; index += 1) {
      if (getTrack(rows[index], index).key === key) return rows[index];
    }
    return null;
  }

  function setRowState(row, text, title = '') {
    const element = row?.querySelector('.ncm-adl-row-state-v2');
    if (!element) return;
    element.textContent = text;
    element.title = title;
  }

  function syncSelectionForCurrentView(rows) {
    const pageKey = getCurrentPageKey(getPlaylistFrame());
    if (state.lastPageKey && state.lastPageKey !== pageKey && !state.running) {
      state.selectedKeys.clear();
      state.toolbarHidden = false;
      state.preserveStatus = false;
    }
    state.lastPageKey = pageKey;

    if (!state.running) {
      const validKeys = new Set(rows.map((row, index) => getTrack(row, index).key));
      for (const key of [...state.selectedKeys]) {
        if (!validKeys.has(key)) state.selectedKeys.delete(key);
      }
    }
  }

  function enhanceRows() {
    const rows = getSongRows();
    syncSelectionForCurrentView(rows);

    if (!rows.length) {
      updateToolbar();
      return;
    }
    ensureToolbar();

    rows.forEach((row, index) => {
      const track = getTrack(row, index);
      if (row.dataset[ROW_MARKER] === '1') {
        const checkbox = row.querySelector('.ncm-adl-select-v2');
        if (checkbox) checkbox.checked = state.selectedKeys.has(track.key);
        return;
      }

      const targetDocument = row.ownerDocument;
      const cell = row.querySelector('td') || row;
      const wrapper = targetDocument.createElement('span');
      wrapper.className = 'ncm-adl-select-wrap-v2';
      wrapper.title = `选择：${track.artist} - ${track.title}`;

      const checkbox = targetDocument.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'ncm-adl-select-v2';
      checkbox.checked = state.selectedKeys.has(track.key);
      checkbox.addEventListener('click', (event) => event.stopPropagation());
      checkbox.addEventListener('change', () => {
        const latest = getTrack(row, index);
        state.preserveStatus = false;
        if (checkbox.checked) state.selectedKeys.add(latest.key);
        else state.selectedKeys.delete(latest.key);
        updateToolbar();
      });

      const rowState = targetDocument.createElement('span');
      rowState.className = 'ncm-adl-row-state-v2';
      wrapper.append(checkbox, rowState);
      cell.prepend(wrapper);
      row.dataset[ROW_MARKER] = '1';
    });

    updateToolbar();
  }

  function ensureToolbar(force = false) {
    if (state.toolbar?.isConnected) {
      if (force) state.toolbarHidden = false;
      updateToolbar();
      return state.toolbar;
    }
    if (!force && !getSongRows().length) return null;
    if (!document.body) return null;
    ensureStyle(document);

    const toolbar = document.createElement('section');
    toolbar.id = 'ncm-adl-toolbar-v2';
    toolbar.innerHTML = `
      <div class="ncm-adl-header">
        <div class="ncm-adl-title">已授权音频下载器 2.1.1（精确模式）</div>
        <div class="ncm-adl-win-btns">
          <button type="button" class="ncm-adl-win-btn ncm-adl-collapse-v2" title="折叠/展开">−</button>
          <button type="button" class="ncm-adl-win-btn ncm-adl-hide-v2" title="隐藏面板（可在油猴菜单重新打开）">×</button>
        </div>
      </div>
      <div class="ncm-adl-body">
        <label><input type="checkbox" class="ncm-adl-select-all-v2"> 全选当前可见歌曲</label>
        <div class="ncm-adl-options">
          <label><input type="checkbox" class="ncm-adl-opt-pause-v2" checked> 捕获后暂停播放</label>
          <label><input type="checkbox" class="ncm-adl-opt-mute-v2" checked> 批量下载时静音</label>
        </div>
        <div class="ncm-adl-actions">
          <button type="button" class="ncm-adl-primary ncm-adl-download-v2">下载所选</button>
          <button type="button" class="ncm-adl-stop-v2" disabled>停止</button>
        </div>
        <div class="ncm-adl-status">等待选择歌曲</div>
      </div>
    `;

    toolbar.querySelector('.ncm-adl-collapse-v2').addEventListener('click', () => {
      state.toolbarCollapsed = !state.toolbarCollapsed;
      toolbar.classList.toggle('ncm-adl-collapsed', state.toolbarCollapsed);
      const btn = toolbar.querySelector('.ncm-adl-collapse-v2');
      if (btn) btn.textContent = state.toolbarCollapsed ? '+' : '−';
    });

    toolbar.querySelector('.ncm-adl-hide-v2').addEventListener('click', () => {
      state.toolbarHidden = true;
      state.preserveStatus = false;
      updateToolbar();
    });

    toolbar.querySelector('.ncm-adl-select-all-v2').addEventListener('change', (event) => {
      const checked = event.currentTarget.checked;
      state.preserveStatus = false;
      getSongRows().forEach((row, index) => {
        if (row.offsetParent === null) return;
        const checkbox = row.querySelector('.ncm-adl-select-v2');
        const track = getTrack(row, index);
        if (checkbox) checkbox.checked = checked;
        if (checked) state.selectedKeys.add(track.key);
        else state.selectedKeys.delete(track.key);
      });
      updateToolbar();
    });

    toolbar.querySelector('.ncm-adl-opt-pause-v2').addEventListener('change', (event) => {
      state.autoPauseAfterCapture = Boolean(event.currentTarget.checked);
    });

    toolbar.querySelector('.ncm-adl-opt-mute-v2').addEventListener('change', (event) => {
      state.muteDuringBatch = Boolean(event.currentTarget.checked);
    });

    toolbar.querySelector('.ncm-adl-download-v2').addEventListener('click', runBatch);
    toolbar.querySelector('.ncm-adl-stop-v2').addEventListener('click', () => {
      state.stopRequested = true;
      setStatus('正在停止：当前下载结束后不再处理下一首。');
    });

    document.body.appendChild(toolbar);
    state.toolbar = toolbar;
    updateToolbar();
    return toolbar;
  }

  function setStatus(message) {
    const element = state.toolbar?.querySelector('.ncm-adl-status');
    if (element) element.textContent = message;
  }

  function updateToolbar() {
    if (!state.toolbar?.isConnected) return;
    const rows = getSongRows();
    const visibleRows = rows.filter((row) => row.offsetParent !== null);
    const selectedInView = rows.filter((row, index) =>
      state.selectedKeys.has(getTrack(row, index).key),
    ).length;

    const shouldHide =
      state.toolbarHidden ||
      (!state.running && !state.preserveStatus && rows.length === 0);
    state.toolbar.style.display = shouldHide ? 'none' : '';

    const downloadBtn = state.toolbar.querySelector('.ncm-adl-download-v2');
    const stopBtn = state.toolbar.querySelector('.ncm-adl-stop-v2');
    const selectAllInput = state.toolbar.querySelector('.ncm-adl-select-all-v2');
    const pauseOption = state.toolbar.querySelector('.ncm-adl-opt-pause-v2');
    const muteOption = state.toolbar.querySelector('.ncm-adl-opt-mute-v2');

    if (downloadBtn) downloadBtn.disabled = state.running || selectedInView === 0;
    if (stopBtn) stopBtn.disabled = !state.running;
    if (pauseOption) pauseOption.disabled = state.running;
    if (muteOption) muteOption.disabled = state.running;

    if (selectAllInput) {
      selectAllInput.disabled = state.running || visibleRows.length === 0;
      const checkedVisible = visibleRows.filter((row) =>
        state.selectedKeys.has(getTrack(row, rows.indexOf(row)).key),
      ).length;
      selectAllInput.checked =
        visibleRows.length > 0 && checkedVisible === visibleRows.length;
      selectAllInput.indeterminate =
        checkedVisible > 0 && checkedVisible < visibleRows.length;
    }

    if (!state.running && !state.preserveStatus) {
      setStatus(selectedInView ? `已选择 ${selectedInView} 首歌曲` : '等待选择歌曲');
    }
  }

  function installHookInPage(eventName, targetWin) {
    const win = targetWin || (typeof window !== 'undefined' ? window : null);
    if (!win || win.__ncmAdlMediaHookV2) return;
    win.__ncmAdlMediaHookV2 = true;

    const MAX_ELEMENTS = 24;
    if (!Array.isArray(win.__ncmAdlMediaElements)) {
      win.__ncmAdlMediaElements = [];
    }

    const trackMediaElement = (element) => {
      if (!element || typeof element !== 'object') return;
      const list = win.__ncmAdlMediaElements;
      const alive = [];
      let exists = false;
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i];
        const refObj = typeof entry?.deref === 'function' ? entry.deref() : entry?.ref;
        if (!refObj) continue;
        if (refObj === element) exists = true;
        alive.push(entry);
      }
      if (!exists) {
        const RefCtor = typeof win.WeakRef === 'function'
          ? win.WeakRef
          : typeof WeakRef === 'function'
            ? WeakRef
            : null;
        alive.push(RefCtor ? new RefCtor(element) : { ref: element });
      }
      if (alive.length > MAX_ELEMENTS) {
        alive.splice(0, alive.length - MAX_ELEMENTS);
      }
      win.__ncmAdlMediaElements = alive;
    };

    const emit = (url, source, contentType, status = 0) => {
      if (url == null || url === '') return;
      try {
        const EventCtor = win.CustomEvent || CustomEvent;
        win.dispatchEvent(
          new EventCtor(eventName, {
            detail: {
              url: String(url),
              source: String(source || 'unknown'),
              contentType: String(contentType || '').toLowerCase(),
              status: Number(status) || 0,
            },
          }),
        );
      } catch {
        // 忽略事件派发异常。
      }
    };

    const extractMediaElementSrc = (element) => {
      if (!element) return '';
      if (element.currentSrc) return element.currentSrc;
      if (element.src) return element.src;
      if (typeof element.querySelector === 'function') {
        const sourceEl = element.querySelector('source[src]');
        if (sourceEl) return sourceEl.getAttribute('src') || sourceEl.src || '';
      }
      return '';
    };

    const prototype = win.HTMLMediaElement && win.HTMLMediaElement.prototype;
    if (prototype) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, 'src');
      if (descriptor && descriptor.set && descriptor.configurable) {
        Object.defineProperty(prototype, 'src', {
          configurable: descriptor.configurable,
          enumerable: descriptor.enumerable,
          get: descriptor.get,
          set(value) {
            trackMediaElement(this);
            emit(value, 'HTMLMediaElement.src', '', 200);
            return descriptor.set.call(this, value);
          },
        });
      }

      const nativeSetAttribute = prototype.setAttribute;
      if (typeof nativeSetAttribute === 'function') {
        prototype.setAttribute = function (name, value) {
          if (String(name).toLowerCase() === 'src') {
            trackMediaElement(this);
            emit(value, 'setAttribute', '', 200);
          }
          return nativeSetAttribute.call(this, name, value);
        };
      }

      const nativePlay = prototype.play;
      if (typeof nativePlay === 'function') {
        prototype.play = function (...args) {
          trackMediaElement(this);
          const mediaUrl = extractMediaElementSrc(this);
          if (mediaUrl) emit(mediaUrl, 'HTMLMediaElement.play', '', 200);
          return nativePlay.apply(this, args);
        };
      }

      const nativeLoad = prototype.load;
      if (typeof nativeLoad === 'function') {
        prototype.load = function (...args) {
          trackMediaElement(this);
          const mediaUrl = extractMediaElementSrc(this);
          if (mediaUrl) emit(mediaUrl, 'HTMLMediaElement.load', '', 200);
          return nativeLoad.apply(this, args);
        };
      }
    }

    const NativeAudio = win.Audio;
    if (typeof NativeAudio === 'function' && typeof Proxy === 'function') {
      win.Audio = new Proxy(NativeAudio, {
        construct(target, args) {
          const el = new target(...args);
          trackMediaElement(el);
          if (args[0]) {
            emit(args[0], 'Audio.constructor', '', 200);
          }
          return el;
        },
      });
    }

    const nativeFetch = win.fetch;
    if (typeof nativeFetch === 'function') {
      win.fetch = function (...args) {
        return nativeFetch.apply(this, args).then((response) => {
          try {
            if (response && response.ok && response.status >= 200 && response.status < 300) {
              emit(
                response.url,
                'fetch-response',
                response.headers?.get?.('content-type') || '',
                response.status,
              );
            }
          } catch {
            // 忽略响应读取异常。
          }
          return response;
        });
      };
    }

    const xhrPrototype = win.XMLHttpRequest && win.XMLHttpRequest.prototype;
    if (xhrPrototype && typeof xhrPrototype.open === 'function') {
      const nativeOpen = xhrPrototype.open;
      const hookedXhrs = new WeakSet();
      xhrPrototype.open = function (...args) {
        if (!hookedXhrs.has(this)) {
          hookedXhrs.add(this);
          this.addEventListener('loadend', () => {
            try {
              if (this.status >= 200 && this.status < 300) {
                emit(
                  this.responseURL,
                  'xhr-response',
                  this.getResponseHeader('content-type') || '',
                  this.status,
                );
              }
            } catch {
              // 忽略 XHR 状态读取异常。
            }
          });
        }
        return nativeOpen.apply(this, args);
      };
    }
  }

  function installPageMediaHook() {
    const pageWindow = getPageWindow();
    if (!pageWindow) return;

    if (!pageWindow.__ncmAdlListenerAttachedV2) {
      pageWindow.__ncmAdlListenerAttachedV2 = true;
      pageWindow.addEventListener(MEDIA_EVENT, (event) => {
        const url = String(event?.detail?.url || '');
        if (!url) return;
        const source = String(event?.detail?.source || 'page-hook');
        const contentType = normalizeContentType(event?.detail?.contentType || '');
        const status = Number(event?.detail?.status || 0);

        const isMediaElementSource =
          source.startsWith('HTMLMediaElement.') ||
          source === 'setAttribute' ||
          source.startsWith('Audio.');

        if (isMediaElementSource && state.running && state.muteDuringBatch) {
          setBatchMute(true);
        }

        if (!isMediaElementSource) {
          if (status > 0 && (status < 200 || status >= 300)) return;
          if (isKnownNonAudioContentType(contentType)) return;
        }

        state.mediaSequence += 1;
        const item = {
          sequence: state.mediaSequence,
          url,
          source,
          contentType,
          status,
        };

        if (isMediaElementSource) {
          state.mediaElementEvents.push(item);
          if (state.mediaElementEvents.length > 60) {
            state.mediaElementEvents.splice(0, state.mediaElementEvents.length - 60);
          }
        } else {
          state.networkEvents.push(item);
          if (state.networkEvents.length > 120) {
            state.networkEvents.splice(0, state.networkEvents.length - 120);
          }
        }
      });
    }

    const mountTarget =
      pageWindow.document?.head || pageWindow.document?.documentElement;
    if (mountTarget && !pageWindow.__ncmAdlMediaHookV2) {
      try {
        const script = pageWindow.document.createElement('script');
        script.textContent = `(${installHookInPage.toString()})(${JSON.stringify(MEDIA_EVENT)});`;
        mountTarget.appendChild(script);
        script.remove();
      } catch {
        // 若受 CSP 限制则走下方 unsafeWindow 回退。
      }
    }

    if (!pageWindow.__ncmAdlMediaHookV2) {
      installHookInPage(MEDIA_EVENT, pageWindow);
    }
  }

  function normalizeMediaUrl(value) {
    try {
      const raw = String(value || '').trim();
      if (!/^https?:\/\//i.test(raw)) return '';
      if (/blob\s*:/i.test(raw)) return '';

      const parsed = new URL(raw);
      if (!['http:', 'https:'].includes(parsed.protocol)) return '';
      return parsed.href;
    } catch {
      return '';
    }
  }

  function getTrackedAudioElements() {
    const elements = new Set();
    for (const { doc } of getContexts()) {
      try {
        doc.querySelectorAll('audio').forEach((audio) => elements.add(audio));
      } catch {
        // 忽略不可访问文档。
      }
    }
    const pageWindow = getPageWindow();
    const tracked = pageWindow?.__ncmAdlMediaElements;
    if (Array.isArray(tracked)) {
      for (const entry of tracked) {
        const el = typeof entry?.deref === 'function' ? entry.deref() : entry?.ref;
        if (el) elements.add(el);
      }
    }
    return [...elements];
  }

  function setBatchMute(enabled) {
    for (const audio of getTrackedAudioElements()) {
      try {
        if (enabled) {
          if (!originalMuteState.has(audio)) {
            originalMuteState.set(audio, Boolean(audio.muted));
          }
          audio.muted = true;
        } else if (originalMuteState.has(audio)) {
          audio.muted = originalMuteState.get(audio);
          originalMuteState.delete(audio);
        }
      } catch {
        // 忽略静音状态操作异常。
      }
    }
  }

  function pausePlayback() {
    let pausedAny = false;
    try {
      const pauseBtn = document.querySelector(CONFIG.selectors.playerPauseButton);
      if (pauseBtn && typeof pauseBtn.click === 'function') {
        pauseBtn.click();
        pausedAny = true;
      }
    } catch {
      // 忽略播放器按钮点击异常。
    }

    for (const audio of getTrackedAudioElements()) {
      try {
        if (!audio.paused && typeof audio.pause === 'function') {
          audio.pause();
          pausedAny = true;
        }
      } catch {
        // 忽略音频暂停异常。
      }
    }
    return pausedAny;
  }

  function getAudioCandidates() {
    const result = [];
    for (const audio of getTrackedAudioElements()) {
      const url = normalizeMediaUrl(audio.currentSrc || audio.src);
      const sourceType =
        typeof audio.querySelector === 'function'
          ? audio.querySelector('source[src][type]')?.getAttribute('type')
          : '';
      const contentType = sourceType || audio.getAttribute?.('type') || '';
      if (url) {
        result.push({
          url,
          source: 'audio.currentSrc',
          contentType: String(contentType).toLowerCase(),
          status: 200,
        });
      }
    }
    return result;
  }

  function getPerformanceCandidates() {
    const result = [];
    for (const { win } of getContexts()) {
      try {
        win.performance.getEntriesByType('resource').forEach((entry) => {
          const type = String(entry.initiatorType || '').toLowerCase();
          if (type && NON_MEDIA_INITIATORS.has(type)) return;
          if (
            typeof entry.responseStatus === 'number' &&
            entry.responseStatus > 0 &&
            (entry.responseStatus < 200 || entry.responseStatus >= 300)
          ) {
            return;
          }
          const url = normalizeMediaUrl(entry.name);
          if (!url) return;
          result.push({
            url,
            source: `performance:${type || 'unknown'}`,
            contentType: '',
            status: typeof entry.responseStatus === 'number' ? entry.responseStatus : 0,
            startTime: entry.startTime,
          });
        });
      } catch {
        // frame 导航期间可能暂时不可读。
      }
    }
    return result.sort((a, b) => b.startTime - a.startTime);
  }

  function getCurrentSongId() {
    const link = document.querySelector(CONFIG.selectors.currentSongLink);
    return parseSongId(link?.getAttribute('href') || '');
  }

  function captureBaseline(track) {
    const urls = new Set([
      ...getAudioCandidates().map((item) => item.url),
      ...getPerformanceCandidates().map((item) => item.url),
      ...state.mediaElementEvents.map((item) => normalizeMediaUrl(item.url)).filter(Boolean),
      ...state.networkEvents.map((item) => normalizeMediaUrl(item.url)).filter(Boolean),
    ]);
    return {
      mediaSequence: state.mediaSequence,
      urls,
      targetWasCurrent: Boolean(track.id && getCurrentSongId() === track.id),
    };
  }

  function triggerPlayback(row) {
    const button = row.querySelector(CONFIG.selectors.playButton);
    if (!button) throw new Error('未找到歌曲播放按钮');
    button.click();
  }

  function normalizeContentType(value) {
    return String(value || '').split(';', 1)[0].trim().toLowerCase();
  }

  function extensionFromContentType(contentType) {
    const extensions = {
      'audio/mpeg': '.mp3',
      'audio/mp3': '.mp3',
      'audio/flac': '.flac',
      'audio/x-flac': '.flac',
      'audio/mp4': '.m4a',
      'audio/x-m4a': '.m4a',
      'audio/aac': '.aac',
      'audio/ogg': '.ogg',
      'audio/wav': '.wav',
      'audio/x-wav': '.wav',
      'audio/opus': '.opus',
      'audio/webm': '.webm',
    };
    return extensions[normalizeContentType(contentType)] || '';
  }

  function isKnownNonAudioContentType(contentType) {
    const value = normalizeContentType(contentType);
    return Boolean(
      value.startsWith('text/') ||
      value.startsWith('image/') ||
      value.startsWith('video/') ||
      value.includes('json') ||
      value.includes('javascript') ||
      value.includes('xml') ||
      value.includes('font') ||
      value.includes('css'),
    );
  }

  function contentTypeFromHeaders(headers) {
    const match = String(headers || '').match(
      /(?:^|\r?\n)content-type:\s*([^;\r\n]+)/i,
    );
    return normalizeContentType(match?.[1] || '');
  }

  function detectAudioSignature(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer || new ArrayBuffer(0));
    const ascii = (start, length) =>
      String.fromCharCode(...bytes.slice(start, start + length));

    if (bytes.length >= 3 && ascii(0, 3) === 'ID3') {
      if (
        bytes.length < 10 ||
        ((bytes[6] & 0x80) === 0 &&
          (bytes[7] & 0x80) === 0 &&
          (bytes[8] & 0x80) === 0 &&
          (bytes[9] & 0x80) === 0)
      ) {
        return { contentType: 'audio/mpeg', extension: '.mp3', proof: 'ID3' };
      }
    }

    if (bytes.length >= 4 && ascii(0, 4) === 'fLaC') {
      return { contentType: 'audio/flac', extension: '.flac', proof: 'fLaC' };
    }

    if (bytes.length >= 4 && ascii(0, 4) === 'OggS') {
      const headerAscii = ascii(0, Math.min(bytes.length, 64));
      if (headerAscii.includes('OpusHead')) {
        return { contentType: 'audio/opus', extension: '.opus', proof: 'OggS/OpusHead' };
      }
      return { contentType: 'audio/ogg', extension: '.ogg', proof: 'OggS' };
    }

    if (
      bytes.length >= 12 &&
      ascii(0, 4) === 'RIFF' &&
      ascii(8, 4) === 'WAVE'
    ) {
      return { contentType: 'audio/wav', extension: '.wav', proof: 'RIFF/WAVE' };
    }

    if (
      bytes.length >= 4 &&
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    ) {
      const headerAscii = ascii(0, Math.min(bytes.length, 64)).toLowerCase();
      if (headerAscii.includes('webm')) {
        return { contentType: 'audio/webm', extension: '.webm', proof: 'EBML/WebM' };
      }
    }

    if (bytes.length >= 12 && ascii(4, 4) === 'ftyp') {
      const boxSize =
        ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
      const limit = boxSize >= 12 ? Math.min(bytes.length, boxSize) : bytes.length;
      const majorBrand = ascii(8, 4).trim().toUpperCase();
      const compatBrands = [];
      for (let offset = 16; offset + 4 <= limit; offset += 4) {
        compatBrands.push(ascii(offset, 4).trim().toUpperCase());
      }
      const allBrands = [majorBrand, ...compatBrands];
      if (majorBrand !== 'QT' && majorBrand !== 'M4V') {
        if (allBrands.some((brand) => brand === 'M4A' || brand === 'M4B' || brand === 'F4A')) {
          return { contentType: 'audio/mp4', extension: '.m4a', proof: 'M4A ftyp' };
        }
        const mp4Brands = new Set(['ISOM', 'ISO2', 'ISO5', 'ISO6', 'MP41', 'MP42', 'DASH']);
        if (allBrands.some((brand) => mp4Brands.has(brand))) {
          return {
            contentType: 'audio/mp4',
            extension: '.m4a',
            proof: `MP4 ftyp (${majorBrand || 'UNKNOWN'})`,
          };
        }
      }
    }

    if (bytes.length >= 7 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) {
      const profile = (bytes[2] >> 6) & 0x03;
      const sampleRateIndex = (bytes[2] >> 2) & 0x0f;
      const frameLength =
        ((bytes[3] & 0x03) << 11) |
        (bytes[4] << 3) |
        ((bytes[5] >> 5) & 0x07);
      if (profile <= 2 && sampleRateIndex <= 12 && frameLength >= 7) {
        return { contentType: 'audio/aac', extension: '.aac', proof: 'ADTS' };
      }
    }

    if (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
      const versionBits = (bytes[1] >> 3) & 0x03;
      const layerBits = (bytes[1] >> 1) & 0x03;
      const bitrateIndex = (bytes[2] >> 4) & 0x0f;
      const sampleRateIndex = (bytes[2] >> 2) & 0x03;
      if (
        versionBits !== 1 &&
        (layerBits === 1 || layerBits === 2) &&
        bitrateIndex !== 0 &&
        bitrateIndex !== 15 &&
        sampleRateIndex !== 3
      ) {
        return { contentType: 'audio/mpeg', extension: '.mp3', proof: 'MPEG frame' };
      }
    }

    return null;
  }

  function getRequestHeaders(extra = {}) {
    let referer = 'https://music.163.com/';
    try {
      if (
        typeof location !== 'undefined' &&
        location.origin &&
        /^https?:/i.test(location.origin)
      ) {
        referer = `${location.origin}/`;
      }
    } catch {
      // 使用默认 Referer。
    }
    return {
      Referer: referer,
      ...extra,
    };
  }

  function probeRequest(details) {
    const { maxBytes = 0, headers, timeout, ...rest } = details;
    return new Promise((resolve, reject) => {
      let settled = false;
      let handle = null;

      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };

      const abortSafely = () => {
        try {
          handle?.abort?.();
        } catch {
          // 忽略中止异常。
        }
      };

      handle = GM_xmlhttpRequest({
        timeout: timeout || CONFIG.probeTimeoutMs,
        ...rest,
        headers: getRequestHeaders(headers),
        onreadystatechange: (response) => {
          if (settled || response?.readyState !== 2) return;
          const status = Number(response.status || 0);
          if (status >= 400) {
            finish(reject, new Error(`探测响应状态异常：HTTP ${status}`));
            abortSafely();
            return;
          }
          if (status >= 200 && status < 300) {
            const ct = contentTypeFromHeaders(response.responseHeaders);
            if (
              isKnownNonAudioContentType(ct) ||
              (ct.startsWith('audio/') && rest.responseType !== 'arraybuffer')
            ) {
              finish(resolve, response);
              abortSafely();
            }
          }
        },
        onprogress: (event) => {
          if (settled || !maxBytes) return;
          if (typeof event?.loaded === 'number' && event.loaded > maxBytes) {
            finish(reject, new Error(`探测响应超过 ${maxBytes} 字节上限`));
            abortSafely();
          }
        },
        onload: (response) => finish(resolve, response),
        onerror: () => finish(reject, new Error('探测请求网络错误')),
        ontimeout: () => finish(reject, new Error('探测请求超时')),
        onabort: () => finish(reject, new Error('探测请求已取消')),
      });
    });
  }

  async function validateAudioCandidate(candidate, remainingMs = CONFIG.probeTimeoutMs) {
    if (candidate.status && (candidate.status < 200 || candidate.status >= 300)) {
      return null;
    }

    const hintedType = normalizeContentType(candidate.contentType);
    if (hintedType.startsWith('audio/')) {
      return {
        ...candidate,
        contentType: hintedType,
        extension: extensionFromContentType(hintedType) || '.audio',
        proof: `Content-Type: ${hintedType}`,
      };
    }
    if (isKnownNonAudioContentType(hintedType)) return null;

    const probeTimeout = Math.max(1_000, Math.min(CONFIG.probeTimeoutMs, remainingMs));

    try {
      const headResponse = await probeRequest({
        method: 'HEAD',
        url: candidate.url,
        timeout: probeTimeout,
      });
      const headStatus = Number(headResponse.status || 0);
      if (headStatus >= 200 && headStatus < 300) {
        const headType = contentTypeFromHeaders(headResponse.responseHeaders);
        if (headType.startsWith('audio/')) {
          try {
            const rangeResponse = await probeRequest({
              method: 'GET',
              url: candidate.url,
              headers: { Range: 'bytes=0-63' },
              responseType: 'arraybuffer',
              timeout: probeTimeout,
              maxBytes: CONFIG.probeMaxBytes,
            });
            const rangeStatus = Number(rangeResponse.status || 0);
            if (rangeStatus >= 200 && rangeStatus < 300) {
              const signature = detectAudioSignature(rangeResponse.response);
              if (signature) {
                return {
                  ...candidate,
                  contentType: signature.contentType,
                  extension: signature.extension,
                  proof: `HEAD ${headType} + ${signature.proof}`,
                };
              }
            }
          } catch {
            // 忽略字节探测异常，回退使用 HEAD Content-Type。
          }
          return {
            ...candidate,
            contentType: headType,
            extension: extensionFromContentType(headType) || '.audio',
            proof: `HEAD Content-Type: ${headType}`,
          };
        }
        if (isKnownNonAudioContentType(headType)) return null;
      }
    } catch {
      // HEAD 不可用时继续使用小范围字节探测。
    }

    try {
      const rangeResponse = await probeRequest({
        method: 'GET',
        url: candidate.url,
        headers: { Range: 'bytes=0-63' },
        responseType: 'arraybuffer',
        timeout: probeTimeout,
        maxBytes: CONFIG.probeMaxBytes,
      });
      const rangeStatus = Number(rangeResponse.status || 0);
      if (rangeStatus < 200 || rangeStatus >= 300) return null;

      const rangeType = contentTypeFromHeaders(rangeResponse.responseHeaders);
      if (isKnownNonAudioContentType(rangeType)) return null;

      const signature = detectAudioSignature(rangeResponse.response);
      if (signature) {
        return {
          ...candidate,
          contentType: signature.contentType,
          extension: signature.extension,
          proof: rangeType
            ? `Range ${rangeType} + ${signature.proof}`
            : signature.proof,
        };
      }
      if (rangeType.startsWith('audio/')) {
        return {
          ...candidate,
          contentType: rangeType,
          extension: extensionFromContentType(rangeType) || '.audio',
          proof: `Range Content-Type: ${rangeType}`,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  async function waitForTargetStream(track, baseline) {
    const deadline = Date.now() + CONFIG.streamTimeoutMs;
    let playbackConfirmedAt = baseline.targetWasCurrent ? Date.now() : 0;
    let warmupAnnounced = false;
    const checkedUrls = new Set();

    while (Date.now() < deadline) {
      if (state.stopRequested) throw new Error('用户已停止任务');

      const currentSongId = getCurrentSongId();
      if (!playbackConfirmedAt && currentSongId === track.id) {
        playbackConfirmedAt = Date.now();
      }

      if (playbackConfirmedAt && !warmupAnnounced) {
        warmupAnnounced = true;
        setStatus(
          `快速播放 ${Math.ceil(CONFIG.playbackWarmupMs / 100) / 10} 秒以生成音频流：` +
          `${track.artist} - ${track.title}`,
        );
      }

      const warmupComplete = Boolean(
        playbackConfirmedAt &&
        Date.now() - playbackConfirmedAt >= CONFIG.playbackWarmupMs,
      );

      if (playbackConfirmedAt && currentSongId && currentSongId !== track.id) {
        throw new Error(`播放器已离开目标歌曲 ID ${track.id}`);
      }

      if (warmupComplete) {
        const freshMediaElementEvents = state.mediaElementEvents
          .filter((item) => item.sequence > baseline.mediaSequence)
          .slice()
          .reverse()
          .map((item) => ({
            ...item,
            url: normalizeMediaUrl(item.url),
          }))
          .filter((item) => item.url);

        const audioCandidates = getAudioCandidates().filter(
          (item) => baseline.targetWasCurrent || !baseline.urls.has(item.url),
        );

        const freshNetworkEvents = state.networkEvents
          .filter((item) => item.sequence > baseline.mediaSequence)
          .slice()
          .reverse()
          .map((item) => ({
            ...item,
            url: normalizeMediaUrl(item.url),
          }))
          .filter((item) => item.url);

        const performanceCandidates = getPerformanceCandidates().filter(
          (item) => !baseline.urls.has(item.url),
        );

        const candidates = [];
        const seen = new Set();
        for (const candidate of [
          ...freshMediaElementEvents,
          ...audioCandidates,
          ...freshNetworkEvents,
          ...performanceCandidates,
        ]) {
          if (!candidate.url || seen.has(candidate.url)) continue;
          seen.add(candidate.url);
          candidates.push(candidate);
        }

        for (const candidate of candidates) {
          if (state.stopRequested) throw new Error('用户已停止任务');
          const remainingMs = deadline - Date.now();
          if (remainingMs <= 0) break;
          if (checkedUrls.has(candidate.url)) continue;
          checkedUrls.add(candidate.url);

          setStatus(`验证音频响应：${track.artist} - ${track.title}`);
          const confirmed = await validateAudioCandidate(candidate, remainingMs);
          if (confirmed) {
            log('已精确验证音频资源', {
              trackId: track.id,
              url: confirmed.url,
              proof: confirmed.proof,
            });
            return confirmed;
          }
        }
      }

      await sleep(CONFIG.pollIntervalMs);
    }

    throw new Error(
      `未找到可由 Content-Type 或文件头证明属于歌曲 ID ${track.id} 的音频资源`,
    );
  }

  function inferExtension(confirmedStream) {
    return (
      confirmedStream.extension ||
      extensionFromContentType(confirmedStream.contentType) ||
      '.audio'
    );
  }

  function sanitizeFilename(value) {
    let cleaned =
      normalizeText(value)
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/[. ]+$/g, '')
        .slice(0, 180)
        .replace(/[. ]+$/g, '') ||
      '未命名歌曲';
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
      cleaned = `${cleaned}_`;
    }
    return cleaned;
  }

  function triggerBlobDownload(blob, filename) {
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.addEventListener('click', (event) => {
      event.stopPropagation();
      event.stopImmediatePropagation?.();
    });
    // 不要挂载到 document.body，避免被网易云顶层委托路由拦截成 #blob:... 跳转 404。
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    return objectUrl;
  }

  function downloadViaBlob(url, filename, onProgress) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        headers: getRequestHeaders(),
        responseType: 'blob',
        timeout: CONFIG.downloadTimeoutMs,
        onprogress: (event) => {
          if (event?.lengthComputable && event.total) {
            onProgress?.(Math.round((event.loaded / event.total) * 100));
          }
        },
        onload: (response) => {
          if (
            !response.status ||
            response.status < 200 ||
            response.status >= 300
          ) {
            reject(new Error(`Blob 下载请求失败：HTTP ${response.status || '未知'}`));
            return;
          }

          const blob = response.response;
          if (!blob || typeof blob.size !== 'number' || blob.size === 0) {
            reject(new Error('Blob 下载结果为空'));
            return;
          }

          const contentType =
            contentTypeFromHeaders(response.responseHeaders) ||
            normalizeContentType(blob.type);
          if (isKnownNonAudioContentType(contentType)) {
            reject(new Error(`捕获地址不是音频：${contentType || '未知类型'}`));
            return;
          }

          triggerBlobDownload(blob, filename);
          resolve();
        },
        onerror: () => reject(new Error('Blob 下载网络错误')),
        ontimeout: () => reject(new Error('Blob 下载超时')),
        onabort: () => reject(new Error('Blob 下载已取消')),
      });
    });
  }

  function downloadStream(url, filename, onProgress) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let handle = null;

      const watchdog = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          handle?.abort?.();
        } catch {
          // 忽略中止异常。
        }
        reject(new Error('下载超时'));
      }, CONFIG.downloadTimeoutMs + 5_000);

      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        fn(value);
      };

      try {
        // 不传 Referer 等受限请求头，避免 Chrome Browser API 拒绝 GM_download。
        handle = GM_download({
          url,
          name: filename,
          timeout: CONFIG.downloadTimeoutMs,
          saveAs: false,
          conflictAction: 'uniquify',
          onprogress: (event) => {
            if (event?.lengthComputable && event.total) {
              onProgress?.(Math.round((event.loaded / event.total) * 100));
            }
          },
          onload: () => finish(resolve),
          onerror: (error) => {
            if (settled) return;
            const code = String(error?.error || '');
            const isAbortOrTimeout = code === 'aborted' || code === 'timeout';
            if (!isAbortOrTimeout) {
              settled = true;
              clearTimeout(watchdog);
              const detail =
                [code, error?.details].filter(Boolean).join(' / ') || 'unknown';
              warn(`${detail}：改用 Blob 下载`, filename);
              setStatus(`GM_download 受限，改用 Blob 下载：${filename}`);
              downloadViaBlob(url, filename, onProgress).then(resolve, reject);
              return;
            }
            finish(reject, new Error(error?.details || code || '下载失败'));
          },
          ontimeout: () => finish(reject, new Error('下载超时')),
        });
      } catch (error) {
        clearTimeout(watchdog);
        if (!settled) {
          settled = true;
          warn('GM_download 调用异常，改用 Blob 下载', error);
          downloadViaBlob(url, filename, onProgress).then(resolve, reject);
        }
      }
    });
  }

  async function processTrack(track, index, total) {
    const row = findRowByKey(track.key);
    if (!row) throw new Error('无法重新定位歌曲行');
    const latest = getTrack(row, index);
    if (!latest.id) throw new Error('歌曲行缺少确定的 data-res-id');
    const baseline = captureBaseline(latest);

    setRowState(row, '…', '正在切换并识别媒体');
    setStatus(`识别 ${index + 1}/${total}：${latest.artist} - ${latest.title}`);
    triggerPlayback(row);

    const confirmedStream = await waitForTargetStream(latest, baseline);
    if (state.autoPauseAfterCapture) {
      pausePlayback();
    }

    const filename =
      sanitizeFilename(`${latest.artist} - ${latest.title}`) +
      inferExtension(confirmedStream);

    setRowState(row, '↓', filename);
    await downloadStream(confirmedStream.url, filename, (percent) => {
      setStatus(`下载 ${index + 1}/${total}（${percent}%）：${filename}`);
    });
    setRowState(row, '✓', filename);
    log('下载完成', {
      track: latest,
      filename,
      streamUrl: confirmedStream.url,
      proof: confirmedStream.proof,
    });
  }

  async function runBatch() {
    if (state.running) return;
    state.preserveStatus = false;
    const tracks = getSongRows()
      .filter((row) => row.querySelector('.ncm-adl-select-v2')?.checked)
      .map((row, index) => getTrack(row, index));

    if (!tracks.length) {
      setStatus('请先选择歌曲。');
      return;
    }

    state.running = true;
    state.stopRequested = false;
    updateToolbar();
    let success = 0;
    let failed = 0;

    try {
      if (state.muteDuringBatch) {
        setBatchMute(true);
      }

      for (let index = 0; index < tracks.length; index += 1) {
        if (state.stopRequested) break;
        const track = tracks[index];
        try {
          await processTrack(track, index, tracks.length);
          success += 1;
        } catch (error) {
          failed += 1;
          const message = error instanceof Error ? error.message : String(error);
          setRowState(findRowByKey(track.key), '✕', message);
          warn(`${track.artist} - ${track.title}`, message);
        }
        if (!state.stopRequested && index < tracks.length - 1) {
          setStatus(`成功 ${success}，失败 ${failed}；准备下一首…`);
          await sleep(CONFIG.betweenTracksMs);
        }
      }
    } finally {
      setBatchMute(false);
      const stopped = state.stopRequested;
      state.running = false;
      state.stopRequested = false;
      state.preserveStatus = true;
      updateToolbar();
      setStatus(
        `${stopped ? '已停止' : '批次完成'}：成功 ${success}，失败 ${failed}，` +
        `处理 ${success + failed}/${tracks.length} 首。`,
      );
    }
  }

  function scheduleRefresh() {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(() => {
      attachFrameObserver();
      enhanceRows();
    }, 180);
  }

  function attachFrameDocumentObserver(frame) {
    let frameDoc = null;
    try {
      frameDoc = frame.contentDocument;
    } catch {
      return;
    }
    if (!frameDoc?.documentElement || state.observedFrameDoc === frameDoc) return;

    if (state.frameObserver) {
      state.frameObserver.disconnect();
      state.frameObserver = null;
    }

    state.observedFrameDoc = frameDoc;
    const observer = new MutationObserver(scheduleRefresh);
    observer.observe(frameDoc.body || frameDoc.documentElement, {
      childList: true,
      subtree: true,
    });
    state.frameObserver = observer;
  }

  function attachFrameObserver() {
    const frame = getPlaylistFrame();
    if (!frame) return;

    if (state.observedFrameEl !== frame) {
      state.observedFrameEl = frame;
      frame.addEventListener('load', () => {
        attachFrameDocumentObserver(frame);
        scheduleRefresh();
      });
    }

    attachFrameDocumentObserver(frame);
  }

  function initDomUi() {
    markDocumentGuard();
    ensureStyle(document);
    attachFrameObserver();
    enhanceRows();

    window.addEventListener('hashchange', scheduleRefresh);
    setInterval(() => {
      attachFrameObserver();
      enhanceRows();
    }, 2500);
  }

  function start() {
    installPageMediaHook();

    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('显示/刷新已授权音频下载器', () => {
        state.toolbarHidden = false;
        state.preserveStatus = true;
        ensureToolbar(true);
        attachFrameObserver();
        enhanceRows();
        setStatus(`已刷新；识别到 ${getSongRows().length} 首歌曲。`);
      });
    }

    if (document?.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initDomUi, { once: true });
    } else {
      initDomUi();
    }

    log('2.1.1 精确模式已加载：document-start Hook、歌曲 ID、Content-Type 与音频文件头验证。');
  }

  if (typeof globalThis.__NCM_ADL_TEST_HOOK__ === 'function') {
    globalThis.__NCM_ADL_TEST_HOOK__({
      CONFIG,
      normalizeText,
      parseSongId,
      normalizeMediaUrl,
      normalizeContentType,
      extensionFromContentType,
      isKnownNonAudioContentType,
      contentTypeFromHeaders,
      detectAudioSignature,
      sanitizeFilename,
      installHookInPage,
      getTrack,
      triggerBlobDownload,
      downloadStream,
    });
    return;
  }

  start();
})();
