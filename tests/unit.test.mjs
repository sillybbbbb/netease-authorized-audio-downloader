import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(repoRoot, 'netease-authorized-audio-downloader.user.js');
const scriptSource = fs.readFileSync(scriptPath, 'utf8');

function loadUserscriptExports(overrides = {}) {
  let captured = null;
  const noop = () => {};
  const win = {
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
  };
  win.top = win;
  win.self = win;
  win.window = win;

  const sandbox = {
    window: win,
    unsafeWindow: win,
    document: {
      readyState: 'complete',
      documentElement: { dataset: {} },
      addEventListener: noop,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
    },
    location: {
      origin: 'https://music.163.com',
      pathname: '/playlist',
      search: '?id=1',
      hash: '',
    },
    console,
    URL,
    CustomEvent,
    WeakRef,
    WeakSet,
    WeakMap,
    Set,
    Map,
    Uint8Array,
    ArrayBuffer,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    GM_download: noop,
    GM_registerMenuCommand: noop,
    GM_xmlhttpRequest: noop,
    ...overrides,
    __NCM_ADL_TEST_HOOK__: (exportsObj) => {
      captured = exportsObj;
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(scriptSource, sandbox, { filename: scriptPath });
  assert.ok(captured, 'Expected __NCM_ADL_TEST_HOOK__ to receive exports');
  return captured;
}

const api = loadUserscriptExports();
const plain = (val) => (val && typeof val === 'object' ? { ...val } : val);

test('userscript metadata header includes 2.1.1, auto-update URLs, and document-start', () => {
  assert.match(scriptSource, /^\/\/ @version\s+2\.1\.1$/m);
  assert.match(scriptSource, /^\/\/ @run-at\s+document-start$/m);
  assert.match(scriptSource, /^\/\/ @noframes$/m);
  assert.match(
    scriptSource,
    /^\/\/ @updateURL\s+https:\/\/raw\.githubusercontent\.com\/sillybbbbb\/netease-authorized-audio-downloader\/main\/netease-authorized-audio-downloader\.user\.js$/m,
  );
  assert.match(
    scriptSource,
    /^\/\/ @downloadURL\s+https:\/\/raw\.githubusercontent\.com\/sillybbbbb\/netease-authorized-audio-downloader\/main\/netease-authorized-audio-downloader\.user\.js$/m,
  );
  assert.match(scriptSource, /^\/\/ @connect\s+music\.163\.com$/m);
  assert.match(scriptSource, /^\/\/ @connect\s+126\.net$/m);
  assert.match(scriptSource, /^\/\/ @connect\s+163\.com$/m);
});

test('detectAudioSignature identifies valid audio containers and rejects non-audio bytes', () => {
  const toBuf = (arr) => Uint8Array.from(arr).buffer;
  const strBuf = (text) => Uint8Array.from(Buffer.from(text, 'latin1')).buffer;

  // MP3 ID3v2
  assert.deepEqual(
    plain(api.detectAudioSignature(toBuf([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]))),
    { contentType: 'audio/mpeg', extension: '.mp3', proof: 'ID3' },
  );
  // Short 3-byte ID3
  assert.deepEqual(plain(api.detectAudioSignature(strBuf('ID3'))), {
    contentType: 'audio/mpeg',
    extension: '.mp3',
    proof: 'ID3',
  });
  // MPEG1 Layer III frame
  assert.deepEqual(plain(api.detectAudioSignature(toBuf([0xff, 0xfb, 0x90, 0x00]))), {
    contentType: 'audio/mpeg',
    extension: '.mp3',
    proof: 'MPEG frame',
  });
  // MPEG2 Layer III frame
  assert.deepEqual(plain(api.detectAudioSignature(toBuf([0xff, 0xf3, 0x44, 0x00]))), {
    contentType: 'audio/mpeg',
    extension: '.mp3',
    proof: 'MPEG frame',
  });
  // ADTS AAC
  assert.deepEqual(
    plain(api.detectAudioSignature(toBuf([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc]))),
    { contentType: 'audio/aac', extension: '.aac', proof: 'ADTS' },
  );
  // FLAC
  assert.deepEqual(plain(api.detectAudioSignature(strBuf('fLaC\x00\x00\x00\x22'))), {
    contentType: 'audio/flac',
    extension: '.flac',
    proof: 'fLaC',
  });
  // Ogg Vorbis
  assert.deepEqual(plain(api.detectAudioSignature(strBuf('OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01vorbis'))), {
    contentType: 'audio/ogg',
    extension: '.ogg',
    proof: 'OggS',
  });
  // Ogg Opus
  assert.deepEqual(
    plain(api.detectAudioSignature(strBuf('OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00OpusHead'))),
    { contentType: 'audio/opus', extension: '.opus', proof: 'OggS/OpusHead' },
  );
  // WAV
  assert.deepEqual(plain(api.detectAudioSignature(strBuf('RIFF\x24\x00\x00\x00WAVEfmt '))), {
    contentType: 'audio/wav',
    extension: '.wav',
    proof: 'RIFF/WAVE',
  });
  // WebM
  assert.deepEqual(
    plain(api.detectAudioSignature(toBuf([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]))),
    { contentType: 'audio/webm', extension: '.webm', proof: 'EBML/WebM' },
  );
  // M4A ftyp
  assert.deepEqual(plain(api.detectAudioSignature(strBuf('\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00M4A isom'))), {
    contentType: 'audio/mp4',
    extension: '.m4a',
    proof: 'M4A ftyp',
  });
  // MP4 isom/mp42 audio stream
  assert.deepEqual(plain(api.detectAudioSignature(strBuf('\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp42'))), {
    contentType: 'audio/mp4',
    extension: '.m4a',
    proof: 'MP4 ftyp (ISOM)',
  });
  // MP4 dash audio stream
  assert.deepEqual(plain(api.detectAudioSignature(strBuf('\x00\x00\x00\x14ftypdash\x00\x00\x00\x00iso6'))), {
    contentType: 'audio/mp4',
    extension: '.m4a',
    proof: 'MP4 ftyp (DASH)',
  });

  // Negative cases: UTF-16LE BOM, 0xFF padding, HTML, JSON, JPEG, QuickTime video, invalid ID3
  assert.equal(api.detectAudioSignature(toBuf([0xff, 0xfe, 0x61, 0x00])), null);
  assert.equal(api.detectAudioSignature(toBuf([0xff, 0xff, 0xff, 0xff])), null);
  assert.equal(api.detectAudioSignature(strBuf('<!DOCTYPE html><html>')), null);
  assert.equal(api.detectAudioSignature(strBuf('{"code":200,"data":[]}')), null);
  assert.equal(api.detectAudioSignature(toBuf([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])), null);
  assert.equal(api.detectAudioSignature(strBuf('\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00qt  ')), null);
  assert.equal(
    api.detectAudioSignature(toBuf([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00])),
    null,
  );
});

test('sanitizeFilename cleans illegal characters, Windows reserved names, and truncates safely', () => {
  assert.equal(api.sanitizeFilename('周杰伦 - 晴天?.mp3'), '周杰伦 - 晴天_.mp3');
  assert.equal(api.sanitizeFilename('a\\b/c:d*e?f"g<h>i|j\u0001k'), 'a_b_c_d_e_f_g_h_i_j_k');
  assert.equal(api.sanitizeFilename('Track Name . . '), 'Track Name');
  assert.equal(api.sanitizeFilename('CON'), 'CON_');
  assert.equal(api.sanitizeFilename('nul'), 'nul_');
  assert.equal(api.sanitizeFilename('COM1'), 'COM1_');
  assert.equal(api.sanitizeFilename('LPT9'), 'LPT9_');
  assert.equal(api.sanitizeFilename('   ...   '), '未命名歌曲');

  const longInput = `${'A'.repeat(178)} .${'B'.repeat(20)}`;
  const sanitizedLong = api.sanitizeFilename(longInput);
  assert.equal(sanitizedLong, 'A'.repeat(178));
  assert.ok(sanitizedLong.length <= 180);
});

test('URL, song ID, and Content-Type helpers behave deterministically', () => {
  assert.equal(api.normalizeMediaUrl('https://m8.music.126.net/song.mp3?auth=1'), 'https://m8.music.126.net/song.mp3?auth=1');
  assert.equal(api.normalizeMediaUrl('http://example.com/a.flac'), 'http://example.com/a.flac');
  assert.equal(api.normalizeMediaUrl('blob:https://music.163.com/uuid'), '');
  assert.equal(api.normalizeMediaUrl('data:audio/mp3;base64,AAA'), '');
  assert.equal(api.normalizeMediaUrl('javascript:alert(1)'), '');

  assert.equal(api.parseSongId('/song?id=123456'), '123456');
  assert.equal(api.parseSongId('https://music.163.com/#/song?id=98765&uct2=abc'), '98765');
  assert.equal(api.parseSongId('/album?albumId=123'), '');

  assert.equal(
    api.contentTypeFromHeaders('HTTP/1.1 200 OK\r\nContent-Type: Audio/FLAC; charset=utf-8\r\nContent-Length: 123'),
    'audio/flac',
  );
  assert.equal(api.extensionFromContentType('audio/mpeg'), '.mp3');
  assert.equal(api.extensionFromContentType('audio/x-flac'), '.flac');
  assert.equal(api.extensionFromContentType('audio/mp4'), '.m4a');
  assert.equal(api.extensionFromContentType('audio/opus'), '.opus');
  assert.equal(api.extensionFromContentType('application/octet-stream'), '');

  assert.equal(api.isKnownNonAudioContentType('text/html'), true);
  assert.equal(api.isKnownNonAudioContentType('image/jpeg'), true);
  assert.equal(api.isKnownNonAudioContentType('video/mp4'), true);
  assert.equal(api.isKnownNonAudioContentType('application/json; charset=utf-8'), true);
  assert.equal(api.isKnownNonAudioContentType('audio/mpeg'), false);
  assert.equal(api.isKnownNonAudioContentType('application/octet-stream'), false);
  assert.equal(api.isKnownNonAudioContentType(''), false);
});

test('installHookInPage hooks media elements, detached new Audio, fetch, and reused XHR', async () => {
  const eventTarget = new EventTarget();
  const capturedEvents = [];
  const EVENT_NAME = 'test-media-event';
  eventTarget.addEventListener(EVENT_NAME, (evt) => capturedEvents.push(evt.detail));

  class MockHTMLMediaElement {
    constructor(src = '') {
      this._src = src;
      this.currentSrc = src;
    }
    get src() {
      return this._src;
    }
    set src(value) {
      this._src = value;
      this.currentSrc = value;
    }
    setAttribute(name, value) {
      if (String(name).toLowerCase() === 'src') {
        this._src = value;
        this.currentSrc = value;
      }
    }
    play() {
      return Promise.resolve();
    }
    load() {}
  }

  class MockAudio extends MockHTMLMediaElement {}

  class MockXHR extends EventTarget {
    constructor() {
      super();
      this.status = 0;
      this.responseURL = '';
      this.headers = {};
    }
    open(method, url) {
      this.responseURL = url;
    }
    getResponseHeader(name) {
      return this.headers[String(name).toLowerCase()] || '';
    }
    triggerLoadEnd(status, contentType) {
      this.status = status;
      this.headers['content-type'] = contentType;
      this.dispatchEvent(new Event('loadend'));
    }
  }

  const mockWin = {
    CustomEvent,
    WeakRef,
    HTMLMediaElement: MockHTMLMediaElement,
    Audio: MockAudio,
    XMLHttpRequest: MockXHR,
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
    fetch: async (url) => {
      if (url.includes('404')) {
        return {
          ok: false,
          status: 404,
          url,
          headers: { get: () => 'text/html' },
        };
      }
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: () => 'audio/mpeg' },
      };
    },
  };

  // Install twice to confirm idempotency.
  api.installHookInPage(EVENT_NAME, mockWin);
  api.installHookInPage(EVENT_NAME, mockWin);
  assert.equal(mockWin.__ncmAdlMediaHookV2, true);

  // Detached new Audio(url)
  const detached = new mockWin.Audio('https://cdn.example.com/track-a.mp3');
  assert.ok(detached instanceof MockAudio);
  assert.equal(mockWin.__ncmAdlMediaElements.length, 1);
  assert.equal(mockWin.__ncmAdlMediaElements[0].deref(), detached);

  // src setter, setAttribute, play, load
  const el = new MockHTMLMediaElement();
  el.src = 'https://cdn.example.com/track-b.mp3';
  el.setAttribute('SRC', 'https://cdn.example.com/track-c.mp3');
  await el.play();
  el.load();

  // fetch 200 vs 404
  await mockWin.fetch('https://cdn.example.com/fetch-ok.mp3');
  await mockWin.fetch('https://cdn.example.com/fetch-404.mp3');

  // Reused XHR: open twice, 404 skipped, 200 emitted only once per loadend
  const xhr = new mockWin.XMLHttpRequest();
  xhr.open('GET', 'https://cdn.example.com/xhr-404.mp3');
  xhr.triggerLoadEnd(404, 'text/plain');
  xhr.open('GET', 'https://cdn.example.com/xhr-ok.flac');
  xhr.triggerLoadEnd(206, 'audio/flac');

  assert.deepEqual(
    capturedEvents.map((e) => [e.source, e.url, e.status]),
    [
      ['Audio.constructor', 'https://cdn.example.com/track-a.mp3', 200],
      ['HTMLMediaElement.src', 'https://cdn.example.com/track-b.mp3', 200],
      ['setAttribute', 'https://cdn.example.com/track-c.mp3', 200],
      ['HTMLMediaElement.play', 'https://cdn.example.com/track-c.mp3', 200],
      ['HTMLMediaElement.load', 'https://cdn.example.com/track-c.mp3', 200],
      ['fetch-response', 'https://cdn.example.com/fetch-ok.mp3', 200],
      ['xhr-response', 'https://cdn.example.com/xhr-ok.flac', 206],
    ],
  );
});

test('getTrack resolves playlist, album, and artist page rows accurately', () => {
  const { selectors } = api.CONFIG;

  // Helper to construct deterministic lightweight row mocks
  function makeRow({ id, titleBAttr, titleText, artistTitle, artistLinks = [], pageArtist = '', fallback = null }) {
    const ownerDocument = {
      querySelector(sel) {
        if (sel === selectors.artistPageName && pageArtist) {
          return { getAttribute: () => null, textContent: pageArtist };
        }
        return null;
      },
    };

    const titleNode = {
      getAttribute: (attr) => (attr === 'title' ? titleBAttr || null : null),
      textContent: titleText || '',
      querySelector(sel) {
        if (sel === 'b[title]' && titleBAttr) {
          return { getAttribute: () => titleBAttr, textContent: titleBAttr };
        }
        return null;
      },
    };

    const linkObjs = artistLinks.map((name) => ({
      getAttribute: () => null,
      textContent: name,
      closest(sel) {
        if (sel === '.text[title]' && artistTitle) {
          return { getAttribute: (a) => (a === 'title' ? artistTitle : null) };
        }
        return null;
      },
    }));

    return {
      ownerDocument,
      querySelector(sel) {
        if (sel === selectors.playButton) return { dataset: { resId: id } };
        if (sel === selectors.title) return titleNode;
        if (sel === selectors.artistCellFallback && fallback) {
          return {
            getAttribute: (a) => (a === 'title' ? fallback.title || null : null),
            textContent: fallback.text || '',
            closest(cSel) {
              if (cSel === 'td') {
                return {
                  querySelector(innerSel) {
                    if (innerSel === 'a[href*="/album?id="]' && fallback.hasAlbumLink) {
                      return {};
                    }
                    return null;
                  },
                };
              }
              return null;
            },
          };
        }
        return null;
      },
      querySelectorAll(sel) {
        if (sel === selectors.artistLinks) return linkObjs;
        return [];
      },
    };
  }

  // 1. Standard playlist row with b[title] and .text[title]
  const playlistRow = makeRow({
    id: '101',
    titleBAttr: '夜曲 (Live)',
    titleText: '夜曲...',
    artistTitle: '周杰伦',
    artistLinks: ['周杰伦'],
  });
  assert.deepEqual(plain(api.getTrack(playlistRow, 0)), {
    key: 'id:101',
    id: '101',
    title: '夜曲 (Live)',
    artist: '周杰伦',
  });

  // 2. Multi-artist row without .text[title] wrapper
  const collabRow = makeRow({
    id: '102',
    titleText: '珊瑚海',
    artistLinks: ['周杰伦', '梁心颐', '周杰伦'],
  });
  assert.deepEqual(plain(api.getTrack(collabRow, 0)), {
    key: 'id:102',
    id: '102',
    title: '珊瑚海',
    artist: '周杰伦/梁心颐',
  });

  // 3. Album page row: no artist links, nth-last-child(2) has duration 04:32 (must NOT be used as artist)
  const albumRowDuration = makeRow({
    id: '103',
    titleBAttr: '七里香',
    fallback: { title: '04:32', text: '04:32', hasAlbumLink: false },
  });
  assert.deepEqual(plain(api.getTrack(albumRowDuration, 0)), {
    key: 'id:103',
    id: '103',
    title: '七里香',
    artist: '未知歌手',
  });

  // 4. Fallback cell containing album link (must NOT be used as artist)
  const albumLinkFallbackRow = makeRow({
    id: '104',
    titleBAttr: '晴天',
    fallback: { title: '叶惠美', text: '叶惠美', hasAlbumLink: true },
  });
  assert.deepEqual(plain(api.getTrack(albumLinkFallbackRow, 0)), {
    key: 'id:104',
    id: '104',
    title: '晴天',
    artist: '未知歌手',
  });

  // 5. Artist page row: uses #artist-name from ownerDocument when row omits artist column
  const artistPageRow = makeRow({
    id: '105',
    titleBAttr: '江南',
    pageArtist: '林俊杰',
    fallback: { title: '04:28', text: '04:28' },
  });
  assert.deepEqual(plain(api.getTrack(artistPageRow, 0)), {
    key: 'id:105',
    id: '105',
    title: '江南',
    artist: '林俊杰',
  });
});

test('triggerBlobDownload clicks a detached anchor and stops click propagation without touching document.body', () => {
  let appendedToBody = false;
  let clicked = false;
  let stopped = false;
  let stoppedImmediate = false;
  const clickListeners = [];
  const createdAnchor = {
    href: '',
    download: '',
    rel: '',
    addEventListener(type, fn) {
      if (type === 'click') clickListeners.push(fn);
    },
    click() {
      clicked = true;
      const evt = {
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          stoppedImmediate = true;
        },
      };
      clickListeners.forEach((fn) => fn(evt));
    },
  };

  const revoked = [];
  const customApi = loadUserscriptExports({
    document: {
      readyState: 'complete',
      documentElement: { dataset: {} },
      body: {
        appendChild() {
          appendedToBody = true;
        },
      },
      createElement(tag) {
        assert.equal(tag, 'a');
        return createdAnchor;
      },
      addEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
    },
    URL: class MockURL extends URL {
      static createObjectURL() {
        return 'blob:https://music.163.com/test-id';
      }
      static revokeObjectURL(u) {
        revoked.push(u);
      }
    },
    setTimeout: (fn) => {
      fn();
      return 1;
    },
  });

  const objectUrl = customApi.triggerBlobDownload({ size: 123 }, '苏娆 - 这世界.m4a');
  assert.equal(objectUrl, 'blob:https://music.163.com/test-id');
  assert.equal(appendedToBody, false);
  assert.equal(clicked, true);
  assert.equal(stopped, true);
  assert.equal(stoppedImmediate, true);
  assert.equal(createdAnchor.href, 'blob:https://music.163.com/test-id');
  assert.equal(createdAnchor.download, '苏娆 - 这世界.m4a');
  assert.equal(createdAnchor.rel, 'noopener');
  assert.deepEqual(revoked, ['blob:https://music.163.com/test-id']);
});

test('downloadStream calls GM_download without restricted headers and falls back cleanly on error', async () => {
  const gmDownloadCalls = [];
  const customApi = loadUserscriptExports({
    GM_download(opts) {
      gmDownloadCalls.push(opts);
      opts.onload();
      return { abort() {} };
    },
  });

  await customApi.downloadStream('https://m10.music.126.net/test.m4a', '苏娆 - 这世界.m4a');
  assert.equal(gmDownloadCalls.length, 1);
  assert.equal('headers' in gmDownloadCalls[0], false);
  assert.equal(gmDownloadCalls[0].name, '苏娆 - 这世界.m4a');

  // Verify fallback to Blob download when GM_download fails with non-abort/timeout error
  const xhrCalls = [];
  let detachedClick = false;
  const fallbackApi = loadUserscriptExports({
    document: {
      readyState: 'complete',
      documentElement: { dataset: {} },
      createElement() {
        return {
          addEventListener() {},
          click() {
            detachedClick = true;
          },
        };
      },
      addEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
    },
    URL: class MockURL extends URL {
      static createObjectURL() {
        return 'blob:https://music.163.com/fallback-id';
      }
      static revokeObjectURL() {}
    },
    setTimeout: () => 1,
    GM_download(opts) {
      opts.onerror({ error: '', details: 'forbidden' });
      return { abort() {} };
    },
    GM_xmlhttpRequest(opts) {
      xhrCalls.push(opts);
      opts.onload({
        status: 200,
        response: { size: 42, type: 'audio/mp4' },
        responseHeaders: 'content-type: audio/mp4\r\n',
      });
    },
  });

  await fallbackApi.downloadStream('https://m10.music.126.net/test.m4a', '苏娆 - 这世界.m4a');
  assert.equal(xhrCalls.length, 1);
  assert.equal(detachedClick, true);
});
