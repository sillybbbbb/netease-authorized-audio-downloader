// ==UserScript==
// @name         网易云已授权音频批量下载器
// @namespace    codex.local/authorized-audio
// @version      2.0.0
// @description  勾选歌单歌曲，逐首播放并下载本次播放产生的 HTTP(S) 音频流。仅用于已获授权内容。
// @author       Codex
// @match        https://music.163.com/*
// @run-at       document-idle
// @grant        GM_download
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// ==/UserScript==

(() => {
  'use strict';

  try {
    if (window.top !== window.self) return;
  } catch {
    return;
  }

  const CONFIG = {
    streamTimeoutMs: 20_000,
    pollIntervalMs: 200,
    playbackWarmupMs: 1_500,
    betweenTracksMs: 800,
  };

  const MEDIA_EVENT = 'ncm-adl-media-url-v2';
  const DOC_GUARD = 'ncmAdlV2';
  const ROW_MARKER = 'ncmAdlReadyV2';
  const STYLE_ID = 'ncm-adl-style-v2';
  const PREFIX = '[授权音频下载器]';

  if (document.documentElement.dataset[DOC_GUARD] === '1') return;
  document.documentElement.dataset[DOC_GUARD] = '1';

  const state = {
    selectedKeys: new Set(),
    mediaEvents: [],
    mediaSequence: 0,
    running: false,
    stopRequested: false,
    toolbar: null,
    refreshTimer: null,
  };

  const log = (...args) => console.log(PREFIX, ...args);
  const warn = (...args) => console.warn(PREFIX, ...args);

  const STYLE_TEXT = `
    #ncm-adl-toolbar-v2 {
      position: fixed;
      z-index: 2147483646;
      top: 12px;
      right: 12px;
      width: 255px;
      padding: 12px;
      color: #222;
      background: rgba(255,255,255,.98);
      border: 1px solid #d5d5d5;
      border-radius: 8px;
      box-shadow: 0 4px 18px rgba(0,0,0,.2);
      font: 13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
    }
    #ncm-adl-toolbar-v2 .ncm-adl-title { margin-bottom: 8px; font-weight: 700; }
    #ncm-adl-toolbar-v2 .ncm-adl-actions { display:flex; gap:6px; margin:8px 0; }
    #ncm-adl-toolbar-v2 button {
      flex:1; padding:5px 8px; border:1px solid #ccc;
      border-radius:5px; background:#fff; cursor:pointer;
    }
    #ncm-adl-toolbar-v2 button.ncm-adl-primary {
      color:#fff; border-color:#c20c0c; background:#c20c0c;
    }
    #ncm-adl-toolbar-v2 button:disabled { opacity:.55; cursor:not-allowed; }
    #ncm-adl-toolbar-v2 .ncm-adl-status {
      min-height:38px; padding:6px; color:#555;
      background:#f6f6f6; border-radius:4px; word-break:break-word;
    }
    .ncm-adl-select-wrap-v2 {
      display:inline-flex; align-items:center; gap:3px;
      margin-right:5px; vertical-align:middle;
    }
    .ncm-adl-select-wrap-v2 input { width:14px; height:14px; margin:0; }
    .ncm-adl-row-state-v2 { min-width:14px; color:#777; font-size:12px; }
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

  function getSongRows() {
    const frame = document.getElementById('g_iframe');
    let playlistDocument;
    try {
      playlistDocument = frame?.contentDocument;
    } catch {
      return [];
    }
    if (!playlistDocument) return [];

    ensureStyle(playlistDocument);
    return [...playlistDocument.querySelectorAll('table.m-table tbody tr')].filter((row) =>
      row.querySelector('[data-res-action="play"][data-res-type="18"][data-res-id]'),
    );
  }

  function getTrack(row, index = 0) {
    const playButton = row.querySelector(
      '[data-res-action="play"][data-res-type="18"][data-res-id]',
    );
    const titleNode = row.querySelector('.ttc .txt a[href*="/song?id="] b[title]');
    const artistNode = row.querySelector('td:nth-last-child(2) .text[title]');
    const id = String(playButton?.dataset?.resId || '');
    const title = normalizeText(
      titleNode?.getAttribute('title') ||
      `歌曲 ${index + 1}`,
    );
    const artist = normalizeText(
      artistNode?.getAttribute('title') ||
      '未知歌手',
    );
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

  function enhanceRows() {
    const rows = getSongRows();
    if (!rows.length) return;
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
    if (state.toolbar?.isConnected) return state.toolbar;
    if (!force && !getSongRows().length) return null;
    ensureStyle(document);

    const toolbar = document.createElement('section');
    toolbar.id = 'ncm-adl-toolbar-v2';
    toolbar.innerHTML = `
      <div class="ncm-adl-title">已授权音频下载器 2.0.0（精确模式）</div>
      <label><input type="checkbox" class="ncm-adl-select-all-v2"> 全选当前可见歌曲</label>
      <div class="ncm-adl-actions">
        <button type="button" class="ncm-adl-primary ncm-adl-download-v2">下载所选</button>
        <button type="button" class="ncm-adl-stop-v2" disabled>停止</button>
      </div>
      <div class="ncm-adl-status">等待选择歌曲</div>
    `;

    toolbar.querySelector('.ncm-adl-select-all-v2').addEventListener('change', (event) => {
      const checked = event.currentTarget.checked;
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
    state.toolbar.querySelector('.ncm-adl-download-v2').disabled =
      state.running || state.selectedKeys.size === 0;
    state.toolbar.querySelector('.ncm-adl-stop-v2').disabled = !state.running;
    state.toolbar.querySelector('.ncm-adl-select-all-v2').disabled = state.running;
    if (!state.running) {
      setStatus(state.selectedKeys.size ? `已选择 ${state.selectedKeys.size} 首歌曲` : '等待选择歌曲');
    }
  }

  function installPageMediaHook() {
    const pageWindow = getPageWindow();
    pageWindow.addEventListener(MEDIA_EVENT, (event) => {
      const url = String(event?.detail?.url || '');
      if (!url) return;
      state.mediaSequence += 1;
      state.mediaEvents.push({
        sequence: state.mediaSequence,
        url,
        source: String(event?.detail?.source || 'page-hook'),
        contentType: String(event?.detail?.contentType || '').toLowerCase(),
      });
      if (state.mediaEvents.length > 80) state.mediaEvents.splice(0, state.mediaEvents.length - 80);
    });

    const script = document.createElement('script');
    script.textContent = `
      (() => {
        'use strict';
        if (window.__ncmAdlMediaHookV2) return;
        window.__ncmAdlMediaHookV2 = true;
        const eventName = ${JSON.stringify(MEDIA_EVENT)};
        const emit = (url, source, contentType) => {
          if (url == null || url === '') return;
          window.dispatchEvent(new CustomEvent(eventName, {
            detail: {
              url: String(url),
              source: String(source || 'unknown'),
              contentType: String(contentType || '').toLowerCase()
            }
          }));
        };
        const prototype = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
        if (prototype) {
          const descriptor = Object.getOwnPropertyDescriptor(prototype, 'src');
          if (descriptor && descriptor.set && descriptor.configurable) {
            Object.defineProperty(prototype, 'src', {
              configurable: descriptor.configurable,
              enumerable: descriptor.enumerable,
              get: descriptor.get,
              set(value) {
                emit(value, 'HTMLMediaElement.src', '');
                return descriptor.set.call(this, value);
              }
            });
          }
          const nativeSetAttribute = prototype.setAttribute;
          if (typeof nativeSetAttribute === 'function') {
            prototype.setAttribute = function(name, value) {
              if (String(name).toLowerCase() === 'src') emit(value, 'setAttribute', '');
              return nativeSetAttribute.call(this, name, value);
            };
          }
        }

        const nativeFetch = window.fetch;
        if (typeof nativeFetch === 'function') {
          window.fetch = function(...args) {
            return nativeFetch.apply(this, args).then((response) => {
              try {
                emit(
                  response.url,
                  'fetch-response',
                  response.headers.get('content-type') || ''
                );
              } catch {}
              return response;
            });
          };
        }

        const xhrPrototype = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
        if (xhrPrototype) {
          const nativeOpen = xhrPrototype.open;
          xhrPrototype.open = function(...args) {
            this.addEventListener('loadend', () => {
              try {
                emit(
                  this.responseURL,
                  'xhr-response',
                  this.getResponseHeader('content-type') || ''
                );
              } catch {}
            }, { once: true });
            return nativeOpen.apply(this, args);
          };
        }
      })();
    `;
    (pageWindow.document.head || pageWindow.document.documentElement).appendChild(script);
    script.remove();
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

  function getAudioCandidates() {
    const result = [];
    for (const { doc } of getContexts()) {
      doc.querySelectorAll('audio').forEach((audio) => {
        const url = normalizeMediaUrl(audio.currentSrc || audio.src);
        const contentType =
          audio.querySelector('source[src][type]')?.getAttribute('type') ||
          audio.getAttribute('type') ||
          '';
        if (url) {
          result.push({
            url,
            source: 'audio.currentSrc',
            contentType: String(contentType).toLowerCase(),
          });
        }
      });
    }
    return result;
  }

  function getPerformanceCandidates() {
    const result = [];
    for (const { win } of getContexts()) {
      try {
        win.performance.getEntriesByType('resource').forEach((entry) => {
          const url = normalizeMediaUrl(entry.name);
          if (!url) return;
          const type = String(entry.initiatorType || '').toLowerCase();
          result.push({
            url,
            source: `performance:${type || 'unknown'}`,
            contentType: '',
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
    const link = document.querySelector('#g_player .words a[href*="/song?id="]');
    return parseSongId(link?.getAttribute('href') || '');
  }

  function captureBaseline(track) {
    const urls = new Set([
      ...getAudioCandidates().map((item) => item.url),
      ...getPerformanceCandidates().map((item) => item.url),
      ...state.mediaEvents.map((item) => normalizeMediaUrl(item.url)).filter(Boolean),
    ]);
    return {
      mediaSequence: state.mediaSequence,
      urls,
      targetWasCurrent: Boolean(track.id && getCurrentSongId() === track.id),
    };
  }

  function triggerPlayback(row) {
    const button = row.querySelector(
      '[data-res-action="play"][data-res-type="18"][data-res-id]',
    );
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
      return { contentType: 'audio/mpeg', extension: '.mp3', proof: 'ID3' };
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
      const isAdts = (bytes[1] & 0xf6) === 0xf0;
      return isAdts
        ? { contentType: 'audio/aac', extension: '.aac', proof: 'ADTS' }
        : { contentType: 'audio/mpeg', extension: '.mp3', proof: 'MPEG frame' };
    }
    if (bytes.length >= 4 && ascii(0, 4) === 'fLaC') {
      return { contentType: 'audio/flac', extension: '.flac', proof: 'fLaC' };
    }
    if (bytes.length >= 4 && ascii(0, 4) === 'OggS') {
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
      bytes.length >= 12 &&
      ascii(4, 4) === 'ftyp' &&
      ascii(8, 3).toUpperCase() === 'M4A'
    ) {
      return { contentType: 'audio/mp4', extension: '.m4a', proof: 'M4A ftyp' };
    }
    return null;
  }

  function probeRequest(details) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        timeout: 12_000,
        ...details,
        onload: resolve,
        onerror: () => reject(new Error('探测请求网络错误')),
        ontimeout: () => reject(new Error('探测请求超时')),
        onabort: () => reject(new Error('探测请求已取消')),
      });
    });
  }

  async function validateAudioCandidate(candidate) {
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

    try {
      const headResponse = await probeRequest({
        method: 'HEAD',
        url: candidate.url,
      });
      const headType = contentTypeFromHeaders(headResponse.responseHeaders);
      if (headType.startsWith('audio/')) {
        return {
          ...candidate,
          contentType: headType,
          extension: extensionFromContentType(headType) || '.audio',
          proof: `HEAD Content-Type: ${headType}`,
        };
      }
      if (isKnownNonAudioContentType(headType)) return null;
    } catch {
      // HEAD 不可用时继续使用小范围字节探测。
    }

    try {
      const rangeResponse = await probeRequest({
        method: 'GET',
        url: candidate.url,
        headers: { Range: 'bytes=0-63' },
        responseType: 'arraybuffer',
      });
      const rangeType = contentTypeFromHeaders(rangeResponse.responseHeaders);
      if (rangeType.startsWith('audio/')) {
        return {
          ...candidate,
          contentType: rangeType,
          extension: extensionFromContentType(rangeType) || '.audio',
          proof: `Range Content-Type: ${rangeType}`,
        };
      }
      if (isKnownNonAudioContentType(rangeType)) return null;

      const signature = detectAudioSignature(rangeResponse.response);
      if (!signature) return null;
      return { ...candidate, ...signature };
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
        const freshEvents = state.mediaEvents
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
        const performanceCandidates = getPerformanceCandidates().filter(
          (item) => !baseline.urls.has(item.url),
        );

        const candidates = [];
        const seen = new Set();
        for (const candidate of [
          ...freshEvents,
          ...audioCandidates,
          ...performanceCandidates,
        ]) {
          if (!candidate.url || seen.has(candidate.url)) continue;
          seen.add(candidate.url);
          candidates.push(candidate);
        }

        for (const candidate of candidates) {
          if (checkedUrls.has(candidate.url)) continue;
          checkedUrls.add(candidate.url);
          setStatus(`验证音频响应：${track.artist} - ${track.title}`);
          const confirmed = await validateAudioCandidate(candidate);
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
    return (
      normalizeText(value)
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/[. ]+$/g, '')
        .slice(0, 180) ||
      '未命名歌曲'
    );
  }

  function downloadViaBlob(url, filename, onProgress) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        responseType: 'blob',
        timeout: 180_000,
        onprogress: (event) => {
          if (event?.lengthComputable && event.total) {
            onProgress?.(Math.round((event.loaded / event.total) * 100));
          }
        },
        onload: (response) => {
          if (
            response.status &&
            (response.status < 200 || response.status >= 300)
          ) {
            reject(new Error(`Blob 下载请求失败：HTTP ${response.status}`));
            return;
          }

          const blob = response.response;
          if (!blob || typeof blob.size !== 'number' || blob.size === 0) {
            reject(new Error('Blob 下载结果为空'));
            return;
          }

          const responseHeaders = String(response.responseHeaders || '');
          const contentTypeMatch = responseHeaders.match(/(?:^|\r?\n)content-type:\s*([^;\r\n]+)/i);
          const contentType = String(contentTypeMatch?.[1] || blob.type || '').toLowerCase();
          const rejectedContentType =
            contentType.startsWith('text/') ||
            contentType.includes('application/json') ||
            contentType.includes('application/javascript') ||
            contentType.includes('application/xml');
          if (rejectedContentType) {
            reject(new Error(`捕获地址不是音频：${contentType || '未知类型'}`));
            return;
          }

          const objectUrl = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = objectUrl;
          anchor.download = filename;
          anchor.style.display = 'none';
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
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
      GM_download({
        url,
        name: filename,
        saveAs: false,
        conflictAction: 'uniquify',
        onprogress: (event) => {
          if (event?.lengthComputable && event.total) {
            onProgress?.(Math.round((event.loaded / event.total) * 100));
          }
        },
        onload: resolve,
        onerror: (error) => {
          const code = String(error?.error || '');
          const canUseBlobFallback = [
            'not_whitelisted',
            'not_enabled',
            'not_permitted',
            'not_supported',
          ].includes(code);

          if (canUseBlobFallback) {
            warn(`${code}：改用 Blob 下载`, filename);
            setStatus(`扩展名/权限受限，改用 Blob 下载：${filename}`);
            downloadViaBlob(url, filename, onProgress).then(resolve, reject);
            return;
          }

          reject(new Error(error?.details || code || '下载失败'));
        },
        ontimeout: () => reject(new Error('下载超时')),
      });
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

    const stopped = state.stopRequested;
    state.running = false;
    state.stopRequested = false;
    updateToolbar();
    setStatus(
      `${stopped ? '已停止' : '批次完成'}：成功 ${success}，失败 ${failed}，` +
      `处理 ${success + failed}/${tracks.length} 首。`,
    );
  }

  function scheduleRefresh() {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(enhanceRows, 180);
  }

  function start() {
    ensureStyle(document);
    installPageMediaHook();
    enhanceRows();

    const observer = new MutationObserver(scheduleRefresh);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('hashchange', scheduleRefresh);
    setInterval(enhanceRows, 2500);

    GM_registerMenuCommand('显示/刷新已授权音频下载器', () => {
      ensureToolbar(true);
      enhanceRows();
      setStatus(`已刷新；识别到 ${getSongRows().length} 首歌曲。`);
    });
    log('2.0.0 精确模式已加载：按歌曲 ID、Content-Type 或音频文件头验证。');
  }

  start();
})();
