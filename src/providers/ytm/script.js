// Injected at document start inside Lyssna's hidden YouTube Music WebView.
// Runs only on https://music.youtube.com; Google sign-in pages stay untouched.
// Behaviorally referenced from ytmdesktop (ytmhook.ts, playerstatestore.ts,
// remote.ts, volume-ratio, extras.ts).
(function () {
  "use strict";

  if (window.top !== window.self || window.location.hostname !== "music.youtube.com") {
    return;
  }
  if (window.__LYSSNA_YTM_INSTALLED__) {
    return;
  }
  window.__LYSSNA_YTM_INSTALLED__ = true;

  // --- Host messaging transport (CSP-immune native WebView channel) ---
  function postToHost(payload) {
    try {
      const json = JSON.stringify(payload);
      if (typeof window.__lyssnaYtmPost === "function") {
        window.__lyssnaYtmPost(json);
      } else if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
        window.chrome.webview.postMessage(json);
      } else if (
        window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.lyssnaYtm
      ) {
        window.webkit.messageHandlers.lyssnaYtm.postMessage(json);
      }
    } catch (_err) {
      // Never leak host bridge failures back into YouTube Music.
    }
  }

  function logHost(level, message) {
    postToHost({ type: "log", level, message: String(message) });
  }

  // --- Exponential volume curve (adapted from ytmdesktop volume-ratio) ---
  (function installVolumeCurve() {
    try {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume");
      if (!descriptor || !descriptor.get || !descriptor.set) return;
      const originalGet = descriptor.get;
      const originalSet = descriptor.set;
      const storedVolumes = new WeakMap();
      Object.defineProperty(HTMLMediaElement.prototype, "volume", {
        configurable: true,
        enumerable: true,
        get: function () {
          const cached = storedVolumes.get(this);
          if (typeof cached === "number") return cached;
          return Math.cbrt(originalGet.call(this));
        },
        set: function (value) {
          const clamped = Math.max(0, Math.min(1, Number(value)));
          if (!Number.isFinite(clamped)) return;
          storedVolumes.set(this, clamped);
          originalSet.call(this, clamped * clamped * clamped);
        },
      });
    } catch (err) {
      logHost("warn", "volume curve setup skipped: " + err);
    }
  })();

  // --- Passive audio stream & MSE capture for TTML Creator waveform/spectrogram ---
  const capturedAudioUrls = new Map(); // videoId -> { url, mime }
  const capturedMseChunks = new Map(); // videoId -> { chunks: Uint8Array[], bytes: number }
  const MAX_CAPTURED_TRACKS = 2;
  const MAX_MSE_BYTES_PER_TRACK = 24 * 1024 * 1024;

  function activeVideoIdHint() {
    try {
      const api = getPlayerApi();
      if (api && typeof api.getPlayerResponse === "function") {
        const id = api.getPlayerResponse()?.videoDetails?.videoId;
        if (id) return String(id);
      }
      const match = String(window.location.href || "").match(/[?&]v=([A-Za-z0-9_-]{11})/);
      if (match) return match[1];
    } catch (_err) {}
    return "";
  }

  function recordAudioUrl(rawUrl) {
    try {
      if (typeof rawUrl !== "string" || !rawUrl.includes("googlevideo.com/videoplayback")) return;
      const parsed = new URL(rawUrl);
      const mime = parsed.searchParams.get("mime") || "";
      if (!mime.startsWith("audio/")) return;
      // Skip SABR/UMP endpoints; MSE capture handles those cleanly.
      if (parsed.searchParams.get("ump") === "1") return;
      const vid = activeVideoIdHint();
      if (!vid) return;
      parsed.searchParams.delete("range");
      parsed.searchParams.delete("rn");
      parsed.searchParams.delete("rbuf");
      if (capturedAudioUrls.size >= 8 && !capturedAudioUrls.has(vid)) {
        const oldest = capturedAudioUrls.keys().next().value;
        if (oldest) capturedAudioUrls.delete(oldest);
      }
      const existing = capturedAudioUrls.get(vid);
      // Prefer audio/mp4 if we already have one; otherwise store latest.
      if (!existing || !existing.mime.startsWith("audio/mp4") || mime.startsWith("audio/mp4")) {
        capturedAudioUrls.set(vid, { url: parsed.toString(), mime });
      }
    } catch (_err) {}
  }

  function isContainerInitSegment(u8) {
    if (!u8 || u8.length < 8) return false;
    // WebM / Matroska EBML header
    if (u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) return true;
    // ISO BMFF / MP4 `ftyp` box
    if (u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) return true;
    return false;
  }

  (function installAudioCaptureHooks() {
    try {
      const origFetch = window.fetch;
      if (typeof origFetch === "function") {
        window.fetch = function (input, init) {
          try {
            const url = typeof input === "string" ? input : input && input.url;
            if (url) recordAudioUrl(url);
          } catch (_err) {}
          return origFetch.apply(this, arguments);
        };
      }
    } catch (_err) {}

    try {
      const origOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (_method, url) {
        try {
          if (typeof url === "string") recordAudioUrl(url);
        } catch (_err) {}
        return origOpen.apply(this, arguments);
      };
    } catch (_err) {}

    try {
      if (typeof MediaSource !== "undefined" && MediaSource.prototype.addSourceBuffer) {
        const origAdd = MediaSource.prototype.addSourceBuffer;
        MediaSource.prototype.addSourceBuffer = function (mimeType) {
          const sb = origAdd.apply(this, arguments);
          try {
            if (typeof mimeType === "string" && mimeType.toLowerCase().startsWith("audio/")) {
              sb.__lyssnaAudio = true;
            }
          } catch (_err) {}
          return sb;
        };
      }
      if (typeof SourceBuffer !== "undefined" && SourceBuffer.prototype.appendBuffer) {
        const origAppend = SourceBuffer.prototype.appendBuffer;
        SourceBuffer.prototype.appendBuffer = function (data) {
          try {
            if (this.__lyssnaAudio && data) {
              const vid = activeVideoIdHint();
              if (vid) {
                const view =
                  data instanceof ArrayBuffer
                    ? new Uint8Array(data)
                    : ArrayBuffer.isView(data)
                      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                      : null;
                if (view && view.byteLength > 0) {
                  let entry = capturedMseChunks.get(vid);
                  if (!entry || isContainerInitSegment(view)) {
                    if (capturedMseChunks.size >= MAX_CAPTURED_TRACKS && !capturedMseChunks.has(vid)) {
                      const oldest = capturedMseChunks.keys().next().value;
                      if (oldest) capturedMseChunks.delete(oldest);
                    }
                    entry = { chunks: [], bytes: 0 };
                    capturedMseChunks.set(vid, entry);
                  }
                  if (entry.bytes + view.byteLength <= MAX_MSE_BYTES_PER_TRACK) {
                    entry.chunks.push(view.slice());
                    entry.bytes += view.byteLength;
                  }
                }
              }
            }
          } catch (_err) {}
          return origAppend.apply(this, arguments);
        };
      }
    } catch (_err) {}
  })();

  // ---- Video mirror: a copy of the video YouTube feeds this page's media
  // engine, kept per MediaSource, so Lyssna's window can feed its own and
  // play the very same video natively: YouTube's own picture and frame
  // pacing, nothing re-encoded.
  const MIRROR_BUDGET = 128 * 1024 * 1024;
  const mirrors = new Map();
  const mirrorOf = new WeakMap();
  let mirrorSink = null;

  function mirrorKind(u8) {
    if (u8.byteLength < 8) return "";
    if (u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) return "init";
    if (u8[0] === 0x1f && u8[1] === 0x43 && u8[2] === 0xb6 && u8[3] === 0x75) return "segment";
    const box = String.fromCharCode(u8[4], u8[5], u8[6], u8[7]);
    if (box === "ftyp" || box === "moov") return "init";
    if (box === "moof" || box === "styp" || box === "sidx" || box === "emsg" || box === "prft") return "segment";
    return "";
  }

  function mirrorNew(ms) {
    const state = {
      ms,
      url: "",
      sb: null,
      closed: false,
      base: { mime: "", tso: 0, aws: 0, awe: null, duration: null, mode: "", init: null },
      ops: [],
      bytes: 0,
    };
    mirrorOf.set(ms, state);
    ms.addEventListener("sourceclose", () => {
      state.closed = true;
      state.ops = [];
      state.bytes = 0;
      state.base.init = null;
      if (state.url) mirrors.delete(state.url);
    });
    return state;
  }

  function mirrorFold(base, op) {
    if (op.op === "append" && op.kind === "init") base.init = op.data;
    else if (op.op === "changeType") base.mime = op.mime;
    else if (op.op in base && op.op !== "init") base[op.op] = op.value;
  }

  // Older video is dropped only where a segment starts, so what is kept
  // always parses from its first byte.
  function mirrorTrim(state) {
    let dropped = 0;
    for (let i = 1; i < state.ops.length; i++) {
      const before = state.ops[i - 1];
      if (before.data) dropped += before.data.byteLength;
      const op = state.ops[i];
      if (op.op === "append" && op.kind && state.bytes - dropped <= MIRROR_BUDGET * 0.75) {
        for (const old of state.ops.slice(0, i)) mirrorFold(state.base, old);
        state.ops = state.ops.slice(i);
        state.bytes -= dropped;
        return;
      }
    }
  }

  function mirrorRecord(state, op) {
    if (state.closed) return;
    state.ops.push(op);
    if (op.data) {
      state.bytes += op.data.byteLength;
      if (op.kind && state.bytes > MIRROR_BUDGET) mirrorTrim(state);
    }
    if (mirrorSink) mirrorSink(state, op);
  }

  (function installMirrorHooks() {
    try {
      if (typeof MediaSource === "undefined" || typeof SourceBuffer === "undefined") return;
      const origUrl = URL.createObjectURL;
      URL.createObjectURL = function (object) {
        const url = origUrl.apply(this, arguments);
        try {
          if (object instanceof MediaSource) {
            const state = mirrorOf.get(object) || mirrorNew(object);
            state.url = url;
            mirrors.set(url, state);
          }
        } catch (_err) {}
        return url;
      };
      const origAdd = MediaSource.prototype.addSourceBuffer;
      MediaSource.prototype.addSourceBuffer = function (mime) {
        const sb = origAdd.apply(this, arguments);
        try {
          if (typeof mime === "string" && mime.toLowerCase().startsWith("video/")) {
            const state = mirrorOf.get(this) || mirrorNew(this);
            if (!state.sb) {
              state.sb = sb;
              state.base.mime = mime;
              sb.__lyssnaMirror = state;
            }
          }
        } catch (_err) {}
        return sb;
      };
      const origAppend = SourceBuffer.prototype.appendBuffer;
      SourceBuffer.prototype.appendBuffer = function (data) {
        const result = origAppend.apply(this, arguments);
        const state = this.__lyssnaMirror;
        if (state) {
          try {
            const bytes =
              data instanceof ArrayBuffer
                ? new Uint8Array(data.slice(0))
                : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
            if (bytes.byteLength) mirrorRecord(state, { op: "append", data: bytes, kind: mirrorKind(bytes) });
          } catch (_err) {}
        }
        return result;
      };
      const wrap = (proto, name, record) => {
        const orig = proto[name];
        proto[name] = function () {
          const result = orig.apply(this, arguments);
          try {
            record(this, arguments);
          } catch (_err) {}
          return result;
        };
      };
      wrap(SourceBuffer.prototype, "remove", (sb, args) => {
        if (sb.__lyssnaMirror) mirrorRecord(sb.__lyssnaMirror, { op: "remove", start: args[0], end: args[1] });
      });
      wrap(SourceBuffer.prototype, "abort", (sb) => {
        if (sb.__lyssnaMirror) mirrorRecord(sb.__lyssnaMirror, { op: "abort" });
      });
      wrap(SourceBuffer.prototype, "changeType", (sb, args) => {
        if (sb.__lyssnaMirror) mirrorRecord(sb.__lyssnaMirror, { op: "changeType", mime: args[0] });
      });
      wrap(MediaSource.prototype, "endOfStream", (ms) => {
        const state = mirrorOf.get(ms);
        if (state && state.sb) mirrorRecord(state, { op: "eos" });
      });
      const setter = (proto, name, op, find) => {
        const desc = Object.getOwnPropertyDescriptor(proto, name);
        if (!desc || !desc.set) return;
        Object.defineProperty(proto, name, {
          configurable: true,
          enumerable: desc.enumerable,
          get: desc.get,
          set(value) {
            desc.set.call(this, value);
            try {
              const state = find(this);
              if (state && state.sb) {
                const plain = typeof value === "number" && !isFinite(value) ? null : value;
                mirrorRecord(state, { op, value: plain });
              }
            } catch (_err) {}
          },
        });
      };
      const ofBuffer = (sb) => sb.__lyssnaMirror;
      setter(SourceBuffer.prototype, "timestampOffset", "tso", ofBuffer);
      setter(SourceBuffer.prototype, "appendWindowStart", "aws", ofBuffer);
      setter(SourceBuffer.prototype, "appendWindowEnd", "awe", ofBuffer);
      setter(SourceBuffer.prototype, "mode", "mode", ofBuffer);
      setter(MediaSource.prototype, "duration", "duration", (ms) => mirrorOf.get(ms));
    } catch (_err) {}
  })();

  // --- Early YTM DI hook (adapted from ytmdesktop ytmhook.ts) ---
  let ytmPlayerController = null;
  let ytmStateStore = null;

  const originalMapSet = Map.prototype.set;
  Object.defineProperty(Map.prototype, "set", {
    configurable: true,
    writable: true,
    value: function (key, value) {
      try {
        if (key && key.name === "PLAYER_CONTROLLER_TOKEN" && value && value.useClass) {
          const OriginalClass = value.useClass;
          value.useClass = new Proxy(OriginalClass, {
            construct(target, args, newTarget) {
              const instance = Reflect.construct(target, args, newTarget);
              ytmPlayerController = instance;
              return instance;
            },
          });
        }
        if (key && key.name === "STATE_STORE_TOKEN" && value && value.useFactory) {
          const originalFactory = value.useFactory;
          value.useFactory = new Proxy(originalFactory, {
            apply(target, thisArg, args) {
              const instance = Reflect.apply(target, thisArg, args);
              ytmStateStore = instance;
              return instance;
            },
          });
        }
      } catch (_err) {
        // Keep Map.prototype.set resilient for all other callers.
      }
      return originalMapSet.call(this, key, value);
    },
  });

  // --- Helpers ---
  function textRuns(obj) {
    if (!obj || !Array.isArray(obj.runs)) return "";
    return obj.runs.map((r) => (r && typeof r.text === "string" ? r.text : "")).join("");
  }

  function parseDurationMs(text) {
    if (!text || typeof text !== "string") return 0;
    const parts = text.trim().split(":").map((p) => Number.parseInt(p, 10));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
    if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
    if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
    return 0;
  }

  function mapThumbnails(thumbnailObj) {
    const list = thumbnailObj && Array.isArray(thumbnailObj.thumbnails) ? thumbnailObj.thumbnails : [];
    return list
      .filter((t) => t && typeof t.url === "string" && t.url.startsWith("https://"))
      .map((t) => ({
        url: t.url,
        width: typeof t.width === "number" ? t.width : null,
        height: typeof t.height === "number" ? t.height : null,
      }));
  }

  function unwrapQueueRenderer(item) {
    if (!item) return null;
    if (item.playlistPanelVideoRenderer) return item.playlistPanelVideoRenderer;
    if (
      item.playlistPanelVideoWrapperRenderer &&
      item.playlistPanelVideoWrapperRenderer.primaryRenderer &&
      item.playlistPanelVideoWrapperRenderer.primaryRenderer.playlistPanelVideoRenderer
    ) {
      return item.playlistPanelVideoWrapperRenderer.primaryRenderer.playlistPanelVideoRenderer;
    }
    return null;
  }

  function extractAlbumFromByline(renderer) {
    const runs = renderer && renderer.longBylineText && Array.isArray(renderer.longBylineText.runs)
      ? renderer.longBylineText.runs
      : [];
    for (const run of runs) {
      const browse = run && run.navigationEndpoint && run.navigationEndpoint.browseEndpoint;
      const pageType =
        browse &&
        browse.browseEndpointContextSupportedConfigs &&
        browse.browseEndpointContextSupportedConfigs.browseEndpointContextMusicConfig &&
        browse.browseEndpointContextSupportedConfigs.browseEndpointContextMusicConfig.pageType;
      if (pageType === "MUSIC_PAGE_TYPE_ALBUM" && browse.browseId) {
        return { id: String(browse.browseId), text: String(run.text || "") };
      }
    }
    return null;
  }

  // The song's artists, each with a channel ID when they have a page. The names
  // sit before the first bullet, with separators in the UI language between
  // them. Empty when they aren't known: an upload names its uploader there and
  // an episode its show.
  function extractArtists(renderer) {
    const byline = renderer?.longBylineText?.runs || renderer?.shortBylineText?.runs;
    const videoType =
      renderer?.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs
        ?.watchEndpointMusicConfig?.musicVideoType;
    if (!Array.isArray(byline)) return [];
    if (videoType === "MUSIC_VIDEO_TYPE_PODCAST_EPISODE") return [];
    const bullet = byline.findIndex((run) => String(run?.text || "").trim() === "•");
    const artists = [];
    for (const [index, run] of (bullet < 0 ? byline : byline.slice(0, bullet)).entries()) {
      const name = String(run?.text || "").trim();
      const browse = run?.navigationEndpoint?.browseEndpoint;
      const pageType =
        browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;
      if (pageType && pageType !== "MUSIC_PAGE_TYPE_ARTIST") return [];
      // Names and separators alternate, so an unlinked name is at an even place.
      const unlinked = index % 2 === 0 && videoType !== "MUSIC_VIDEO_TYPE_UGC";
      if (name && (pageType || unlinked)) {
        artists.push({ id: pageType && browse.browseId ? String(browse.browseId) : null, name });
      }
    }
    return artists;
  }

  // The songs the listener queued, in order. YouTube Music keeps them in its
  // one list with the rest, so they are found again by their videoIds.
  let userQueued = [];
  let queueAdds = Promise.resolve();

  function upcomingInQueue(queue) {
    const items = (Array.isArray(queue?.items) ? queue.items : []).map(unwrapQueueRenderer);
    const start = items.findIndex((r) => r && r.selected) + 1;
    return { start, ids: items.slice(start).map((r) => (r && r.videoId) || "") };
  }

  // Where the queued songs start among the upcoming ones, or -1. Those that
  // played or were skipped past are forgotten.
  function userQueuedAt(ids) {
    while (userQueued.length) {
      for (let at = 0; at + userQueued.length <= ids.length; at++) {
        if (userQueued.every((id, i) => ids[at + i] === id)) return at;
      }
      userQueued.shift();
    }
    return -1;
  }

  function addToQueue(ytmStore, app, target) {
    const ret = dispatchYtAction("yt-service-request", [
      app,
      {
        queueAddEndpoint: {
          queueTarget: {
            videoId: target.videoId,
            playlistId: target.playlistId,
          },
        },
      },
    ]);
    const request = ret[0] && ret[0].ajaxPromise;
    if (!request) return Promise.resolve();
    const added = request.then(
      (response) => {
        const items = ((response && response.data && response.data.queueDatas) || []).map((d) => d.content);
        const ids = items.map((item) => unwrapQueueRenderer(item)?.videoId || "");
        const q = ytmStore.getState().queue;
        const { start, ids: upcoming } = upcomingInQueue(q);
        const block = userQueuedAt(upcoming);
        const index = start + (target.next || block < 0 ? 0 : block + userQueued.length);
        // Known before the store reports the longer list.
        userQueued = target.next
          ? block === 0
            ? [...ids, ...userQueued]
            : ids
          : [...userQueued, ...ids];
        ytmStore.dispatch({
          type: "ADD_ITEMS",
          payload: {
            nextQueueItemId: q.nextQueueItemId,
            index,
            items,
            shuffleEnabled: q.shuffleEnabled,
            shouldAssignIds: true,
          },
        });
      },
      (error) => logHost("warn", "queueAdd failed: " + error),
    );
    // A request that never answers must not hold up the songs after it.
    return Promise.race([added, new Promise((resolve) => window.setTimeout(resolve, 10000))]);
  }

  function mapQueueItem(item) {
    const renderer = unwrapQueueRenderer(item);
    if (!renderer || !renderer.videoId) return null;
    const duration = textRuns(renderer.lengthText);
    return {
      videoId: String(renderer.videoId),
      title: textRuns(renderer.title),
      author: textRuns(renderer.shortBylineText),
      artists: extractArtists(renderer),
      duration,
      durationMs: parseDurationMs(duration),
      selected: Boolean(renderer.selected),
      thumbnails: mapThumbnails(renderer.thumbnail),
      album: extractAlbumFromByline(renderer),
      playlistId:
        renderer.navigationEndpoint &&
        renderer.navigationEndpoint.watchEndpoint &&
        renderer.navigationEndpoint.watchEndpoint.playlistId
          ? String(renderer.navigationEndpoint.watchEndpoint.playlistId)
          : null,
    };
  }

  function mapVideoState(code) {
    switch (code) {
      case -1: return "UNSTARTED";
      case 0: return "ENDED";
      case 1: return "PLAYING";
      case 2: return "PAUSED";
      case 3: return "BUFFERING";
      case 5: return "CUED";
      default: return "UNKNOWN";
    }
  }

  function mapVideoType(raw) {
    switch (raw) {
      case "MUSIC_VIDEO_TYPE_ATV": return "MUSIC_AUDIO";
      case "MUSIC_VIDEO_TYPE_OMV":
      case "MUSIC_VIDEO_TYPE_UGC": return "MUSIC_VIDEO";
      case "MUSIC_VIDEO_TYPE_PRIVATELY_OWNED_TRACK": return "MUSIC_UPLOADED";
      case "MUSIC_VIDEO_TYPE_PODCAST_EPISODE": return "PODCAST_EPISODE";
      default: return "UNKNOWN";
    }
  }

  function getLikeStatus(state, videoId) {
    try {
      const storeStatus = state && state.likeStatus && state.likeStatus.videos && state.likeStatus.videos[videoId];
      if (storeStatus) return storeStatus;
      const overlay = state && state.playerPage && state.playerPage.playerOverlay && state.playerPage.playerOverlay.playerOverlayRenderer;
      if (overlay) {
        if (overlay.actions && overlay.actions[0] && overlay.actions[0].likeButtonRenderer) {
          return overlay.actions[0].likeButtonRenderer.likeStatus || "INDIFFERENT";
        }
        if (overlay.videoActionBar && overlay.videoActionBar.videoActionBarViewModel) {
          const btn = overlay.videoActionBar.videoActionBarViewModel.buttons && overlay.videoActionBar.videoActionBarViewModel.buttons[0];
          const seg = btn && btn.buttonViewModel && btn.buttonViewModel.segmentedLikeDislikeButtonViewModel;
          const status =
            seg &&
            seg.likeButtonViewModel &&
            seg.likeButtonViewModel.likeButtonViewModel &&
            seg.likeButtonViewModel.likeButtonViewModel.likeStatusEntity &&
            seg.likeButtonViewModel.likeButtonViewModel.likeStatusEntity.likeStatus;
          if (status) return status;
        }
      }
    } catch (_err) {
      // Ignore transient overlay shapes.
    }
    return "UNKNOWN";
  }

  function parseCompactCount(text) {
    if (typeof text !== "string") return null;
    const match = text.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([KMB])?/i);
    if (!match) return null;
    const num = Number.parseFloat(match[1]);
    if (!Number.isFinite(num) || num <= 0) return null;
    const suffix = (match[2] || "").toUpperCase();
    const mult = suffix === "B" ? 1e9 : suffix === "M" ? 1e6 : suffix === "K" ? 1e3 : 1;
    return Math.round(num * mult);
  }

  function getLikeCount(state) {
    try {
      const overlay =
        state && state.playerPage && state.playerPage.playerOverlay && state.playerPage.playerOverlay.playerOverlayRenderer;
      if (!overlay) return null;
      if (overlay.actions && overlay.actions[0] && overlay.actions[0].likeButtonRenderer) {
        const lbr = overlay.actions[0].likeButtonRenderer;
        const text = lbr.likeCountText?.simpleText || textRuns(lbr.likeCountText);
        const parsed = parseCompactCount(text);
        if (parsed != null) return parsed;
      }
      if (overlay.videoActionBar && overlay.videoActionBar.videoActionBarViewModel) {
        const btn = overlay.videoActionBar.videoActionBarViewModel.buttons && overlay.videoActionBar.videoActionBarViewModel.buttons[0];
        const seg = btn && btn.buttonViewModel && btn.buttonViewModel.segmentedLikeDislikeButtonViewModel;
        const toggle = seg?.likeButtonViewModel?.likeButtonViewModel?.toggleButtonViewModel?.toggleButtonViewModel;
        const title =
          toggle?.defaultButtonViewModel?.buttonViewModel?.title ||
          toggle?.toggledButtonViewModel?.buttonViewModel?.title ||
          "";
        const parsed = parseCompactCount(title);
        if (parsed != null) return parsed;
      }
    } catch (_err) {}
    return null;
  }

  function isSignedIn() {
    try {
      if (window.ytcfg && typeof window.ytcfg.get === "function") {
        const loggedIn = window.ytcfg.get("LOGGED_IN");
        if (typeof loggedIn === "boolean") return loggedIn;
      }
    } catch (_err) {
      // Ignore
    }
    return /(?:^|;\s*)(?:SAPISID|__Secure-[13]PAPISID)=/.test(document.cookie || "");
  }

  function getCookie(name) {
    const match = (document.cookie || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
    return match ? decodeURIComponent(match[1]) : null;
  }

  async function sha1Hex(text) {
    const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  async function buildSapisidHash() {
    const ts = Math.floor(Date.now() / 1000);
    const origin = "https://music.youtube.com";
    const sapisid = getCookie("SAPISID");
    const sapisid1p = getCookie("__Secure-1PAPISID");
    const sapisid3p = getCookie("__Secure-3PAPISID");
    const parts = [];
    if (sapisid) {
      parts.push(`SAPISIDHASH ${ts}_${await sha1Hex(`${ts} ${sapisid} ${origin}`)}`);
    } else if (sapisid3p) {
      parts.push(`SAPISIDHASH ${ts}_${await sha1Hex(`${ts} ${sapisid3p} ${origin}`)}`);
    }
    if (sapisid1p) {
      parts.push(`SAPISID1PHASH ${ts}_${await sha1Hex(`${ts} ${sapisid1p} ${origin}`)}`);
    }
    if (sapisid3p) {
      parts.push(`SAPISID3PHASH ${ts}_${await sha1Hex(`${ts} ${sapisid3p} ${origin}`)}`);
    }
    return parts.length > 0 ? parts.join(" ") : null;
  }

  async function callInnerTube(params) {
    const endpoint = params && typeof params.endpoint === "string" ? params.endpoint : "";
    if (!endpoint.startsWith("/youtubei/v1/") || endpoint.includes("..") || endpoint.includes("?")) {
      throw new Error("Invalid InnerTube endpoint");
    }
    const ytcfg = window.ytcfg;
    const apiKey = ytcfg && typeof ytcfg.get === "function" ? ytcfg.get("INNERTUBE_API_KEY") : null;
    const baseContext = ytcfg && typeof ytcfg.get === "function" ? ytcfg.get("INNERTUBE_CONTEXT") : null;
    const body = Object.assign({}, params.body || {});
    if (params.clientOverride && params.clientOverride.clientName) {
      body.context = {
        client: {
          clientName: params.clientOverride.clientName,
          clientVersion: params.clientOverride.clientVersion || "7.12.5",
          ...(params.clientOverride.hl ? { hl: params.clientOverride.hl } : {}),
        },
      };
    } else if (!body.context && baseContext) {
      body.context = structuredClone(baseContext);
    }

    const headers = { "Content-Type": "application/json" };
    if (!params.clientOverride || params.includeAuth) {
      const auth = await buildSapisidHash();
      if (auth) {
        headers["Authorization"] = auth;
        headers["X-Origin"] = "https://music.youtube.com";
      }
      if (ytcfg && typeof ytcfg.get === "function") {
        const authUser = ytcfg.get("SESSION_INDEX");
        if (authUser !== undefined && authUser !== null) {
          headers["X-Goog-AuthUser"] = String(authUser);
        }
        const pageId = ytcfg.get("DELEGATED_SESSION_ID");
        if (pageId) {
          headers["X-Goog-PageId"] = String(pageId);
        }
        const visitorId = ytcfg.get("VISITOR_DATA");
        if (visitorId) {
          headers["X-Goog-Visitor-Id"] = String(visitorId);
        }
        if (!params.clientOverride) {
          const clientName = ytcfg.get("INNERTUBE_CONTEXT_CLIENT_NAME");
          if (clientName !== undefined && clientName !== null) {
            headers["X-Youtube-Client-Name"] = String(clientName);
          }
          const clientVersion = ytcfg.get("INNERTUBE_CONTEXT_CLIENT_VERSION");
          if (clientVersion) {
            headers["X-Youtube-Client-Version"] = String(clientVersion);
          }
        }
        if (ytcfg.get("LOGGED_IN")) {
          headers["X-Youtube-Bootstrap-Logged-In"] = "true";
        }
      }
    }

    const url = apiKey ? `${endpoint}?key=${encodeURIComponent(apiKey)}&prettyPrint=false` : `${endpoint}?prettyPrint=false`;
    const response = await fetch(url, {
      method: "POST",
      credentials: params.clientOverride && !params.includeAuth ? "omit" : "include",
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      let detail = "";
      try {
        detail = (await response.text()).slice(0, 180);
      } catch (_err) {}
      logHost("warn", `InnerTube ${endpoint} HTTP ${response.status}: ${detail}`);
      throw new Error(`InnerTube ${endpoint} returned HTTP ${response.status}`);
    }
    return await response.json();
  }

  function extractLikeEndpoints(state, target) {
    const overlay = state && state.playerPage && state.playerPage.playerOverlay && state.playerPage.playerOverlay.playerOverlayRenderer;
    if (!overlay) return { like: null, dislike: null, indifferent: null };
    if (overlay.actions && overlay.actions[0] && overlay.actions[0].likeButtonRenderer) {
      const endpoints = overlay.actions[0].likeButtonRenderer.serviceEndpoints || [];
      let like = null;
      let dislike = null;
      let indifferent = null;
      for (const ep of endpoints) {
        const status = ep && ep.likeEndpoint && ep.likeEndpoint.status;
        if (status === "LIKE") like = ep;
        else if (status === "DISLIKE") dislike = ep;
        else if (status === "INDIFFERENT") indifferent = ep;
      }
      return { like, dislike, indifferent };
    }
    if (overlay.videoActionBar && overlay.videoActionBar.videoActionBarViewModel) {
      const btn = overlay.videoActionBar.videoActionBarViewModel.buttons && overlay.videoActionBar.videoActionBarViewModel.buttons[0];
      const seg = btn && btn.buttonViewModel && btn.buttonViewModel.segmentedLikeDislikeButtonViewModel;
      if (seg) {
        const likeToggle = seg.likeButtonViewModel?.likeButtonViewModel?.toggleButtonViewModel?.toggleButtonViewModel;
        const dislikeToggle = seg.dislikeButtonViewModel?.dislikeButtonViewModel?.toggleButtonViewModel?.toggleButtonViewModel;
        return {
          like: likeToggle?.defaultButtonViewModel?.buttonViewModel?.onTap?.innertubeCommand || null,
          dislike: dislikeToggle?.defaultButtonViewModel?.buttonViewModel?.onTap?.innertubeCommand || null,
          indifferent:
            (target === "DISLIKE"
              ? dislikeToggle?.toggledButtonViewModel?.buttonViewModel?.onTap?.innertubeCommand
              : likeToggle?.toggledButtonViewModel?.buttonViewModel?.onTap?.innertubeCommand) || null,
        };
      }
    }
    return { like: null, dislike: null, indifferent: null };
  }

  function dispatchYtAction(actionName, args) {
    const app = document.querySelector("ytmusic-app");
    if (!app) return [];
    const returnValue = [];
    app.dispatchEvent(
      new CustomEvent("yt-action", {
        bubbles: true,
        cancelable: false,
        composed: true,
        detail: {
          actionName,
          args,
          optionalAction: false,
          returnValue,
        },
      }),
    );
    return returnValue;
  }

  // --- Command & RPC handlers ---
  function getStore() {
    if (ytmStateStore && ytmStateStore.store) return ytmStateStore.store;
    const app = document.querySelector("ytmusic-app");
    if (app && app.store) return app.store;
    return null;
  }

  function getPlayerApi() {
    if (ytmPlayerController && ytmPlayerController.playerApi) return ytmPlayerController.playerApi;
    const player = document.querySelector("ytmusic-player");
    if (player && player.playerApi) return player.playerApi;
    const movie = document.getElementById("movie_player");
    if (movie && typeof movie.playVideo === "function") return movie;
    return null;
  }

  // Remember the most recent requested volume and playback speed so startup syncs
  // arriving before `playerApi` attaches are applied the instant the player is ready.
  let pendingVolume = null;
  let pendingPlaybackRate = 1.0;

  function applyPlaybackRate(rate) {
    const clamped = Math.max(0.25, Math.min(2.0, Number(rate) || 1.0));
    pendingPlaybackRate = clamped;
    try {
      const playerApi = getPlayerApi();
      if (playerApi && typeof playerApi.setPlaybackRate === "function") {
        playerApi.setPlaybackRate(clamped);
      }
      const video = findActiveVideo();
      if (video) {
        video.preservesPitch = true;
        video.playbackRate = clamped;
      }
    } catch (_err) {}
  }

  // YouTube's player only knows its own speed steps, so it puts the video back
  // to 1x whenever it resyncs (buffering, quality switches, new segments).
  document.addEventListener(
    "ratechange",
    (event) => {
      const video = event.target;
      if (!(video instanceof HTMLMediaElement) || pendingPlaybackRate === 1.0) return;
      if (Math.abs(video.playbackRate - pendingPlaybackRate) < 0.001) return;
      if (document.querySelector(".html5-video-player.ad-showing")) return;
      video.preservesPitch = true;
      video.playbackRate = pendingPlaybackRate;
    },
    true,
  );

  function dispatchNavigate(endpoint) {
    if (!endpoint || typeof endpoint !== "object") return;
    let resolved = endpoint;
    const we = endpoint.watchEndpoint;
    if (
      we &&
      typeof we.videoId === "string" &&
      we.videoId &&
      typeof we.playlistId === "string" &&
      we.playlistId &&
      !we.playlistSetVideoId &&
      // A radio asks for a new mix, not the matching song already queued.
      we.params !== "wAEB"
    ) {
      try {
        const ytmStore = getStore();
        const queue = ytmStore && ytmStore.getState().queue;
        const items = Array.isArray(queue?.items) ? queue.items : [];
        const match = items
          .map(unwrapQueueRenderer)
          .find(
            (r) =>
              r &&
              r.videoId === we.videoId &&
              r.navigationEndpoint?.watchEndpoint?.playlistId === we.playlistId,
          );
        if (match?.navigationEndpoint?.watchEndpoint) {
          resolved = { watchEndpoint: match.navigationEndpoint.watchEndpoint };
        }
      } catch (_err) {}
    }
    const app = document.querySelector("ytmusic-app");
    const target = app || document;
    target.dispatchEvent(new CustomEvent("yt-navigate", { bubbles: true, detail: { endpoint: resolved } }));
  }

  // A seek sent right after starting a song, as resuming where Lyssna left
  // off does, arrives before the song has loaded and would be lost; it is
  // held until that song plays.
  let navigatedTo = null;
  let heldSeek = null;
  function applyHeldSeek() {
    if (!heldSeek) return;
    const video = findActiveVideo();
    const api = getPlayerApi();
    if (Date.now() - heldSeek.at > 15000 || !api) {
      heldSeek = null;
      return;
    }
    if (activeVideoIdHint() !== heldSeek.videoId || !video || video.readyState < 1) {
      window.setTimeout(applyHeldSeek, 150);
      return;
    }
    const seconds = heldSeek.seconds;
    heldSeek = null;
    api.seekTo(seconds);
  }

  function executeCommand(command, args) {
    if (command === "navigate") {
      const videoId = args[0] && args[0].watchEndpoint && args[0].watchEndpoint.videoId;
      navigatedTo = typeof videoId === "string" && videoId ? { videoId, at: Date.now() } : null;
      heldSeek = null;
      dispatchNavigate(args[0]);
      return;
    }
    if (
      command === "seekTo" &&
      navigatedTo &&
      Date.now() - navigatedTo.at < 15000 &&
      activeVideoIdHint() !== navigatedTo.videoId &&
      typeof args[0] === "number" &&
      Number.isFinite(args[0])
    ) {
      heldSeek = { videoId: navigatedTo.videoId, seconds: Math.max(0, args[0]), at: navigatedTo.at };
      applyHeldSeek();
      return;
    }
    if (command === "setPlaybackRate") {
      applyPlaybackRate(args[0]);
      return;
    }
    if (command === "stopClip") {
      stopActiveClip();
      return;
    }
    if (command === "skipAd") {
      const api = getPlayerApi();
      if (api && typeof api.skipAd === "function") {
        try { api.skipAd(); } catch (_err) {}
      }
      const btn = document.querySelector(
        ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern",
      );
      if (btn && typeof btn.click === "function") btn.click();
      return;
    }
    if (command === "setVolume") {
      const vol = Math.max(0, Math.min(100, Math.round(Number(args[0]))));
      if (Number.isFinite(vol)) {
        pendingVolume = vol;
        const playerApi = getPlayerApi();
        const ytmStore = getStore();
        if (playerApi && typeof playerApi.setVolume === "function") {
          playerApi.setVolume(vol);
        }
        if (ytmStore) {
          ytmStore.dispatch({ type: "SET_VOLUME", payload: vol });
        }
      }
      return;
    }

    if (command === "setMetersEnabled") {
      setMetersEnabled(Boolean(args[0]));
      return;
    }

    const ytmStore = getStore();
    const playerApi = getPlayerApi();
    if (!playerApi) return;

    switch (command) {
      case "playPause":
        if (playerApi.getPlayerState() === 1) playerApi.pauseVideo();
        else playerApi.playVideo();
        break;
      case "play":
        playerApi.playVideo();
        break;
      case "pause":
        playerApi.pauseVideo();
        break;
      case "stopAd":
        playerApi.pauseVideo();
        // pauseVideo can miss the ad's own <video>, so pause every element directly.
        document.querySelectorAll("video").forEach((el) => el.pause());
        break;
      case "next":
        playerApi.nextVideo();
        break;
      case "previous":
        playerApi.previousVideo();
        break;
      case "seekTo":
        if (typeof args[0] === "number" && Number.isFinite(args[0])) {
          playerApi.seekTo(Math.max(0, args[0]));
        }
        break;
      case "mute":
        playerApi.mute();
        if (ytmStore) ytmStore.dispatch({ type: "SET_MUTED", payload: true });
        break;
      case "unmute":
        playerApi.unMute();
        if (ytmStore) ytmStore.dispatch({ type: "SET_MUTED", payload: false });
        break;
      case "repeatMode":
        if (ytmStore && (args[0] === "NONE" || args[0] === "ALL" || args[0] === "ONE")) {
          ytmStore.dispatch({ type: "SET_REPEAT", payload: args[0] });
        }
        break;
      case "shuffle":
        if (ytmPlayerController && ytmPlayerController.queue && typeof ytmPlayerController.queue.shuffle === "function") {
          ytmPlayerController.queue.shuffle();
        }
        break;
      case "playQueueIndex": {
        let index = Number(args[0]);
        const queue = ytmStore && ytmStore.getState().queue;
        if (!queue || !Number.isInteger(index) || index < 0) break;
        const items = Array.isArray(queue.items) ? queue.items : [];
        const automix = Array.isArray(queue.automixItems) ? queue.automixItems : [];
        const song = index < items.length ? items[index] : automix[index - items.length];
        const renderer = unwrapQueueRenderer(song);
        const watchEndpoint = renderer && renderer.navigationEndpoint && renderer.navigationEndpoint.watchEndpoint;
        if (watchEndpoint) {
          dispatchNavigate({ watchEndpoint });
        }
        break;
      }
      case "playQueueVideo": {
        const videoId = typeof args[0] === "string" ? args[0] : "";
        if (!videoId) break;
        const queue = ytmStore && ytmStore.getState().queue;
        const items = Array.isArray(queue?.items) ? queue.items : [];
        const automix = Array.isArray(queue?.automixItems) ? queue.automixItems : [];
        const unwrappedItems = items.map(unwrapQueueRenderer);
        const selectedIdx = unwrappedItems.findIndex((r) => r && r.selected);
        let chosen = null;
        // Prefer the next occurrence after the currently playing index so duplicate
        // entries inside a playlist jump forward rather than back to the top.
        for (let i = Math.max(0, selectedIdx + 1); i < unwrappedItems.length; i++) {
          if (unwrappedItems[i] && unwrappedItems[i].videoId === videoId) {
            chosen = unwrappedItems[i];
            break;
          }
        }
        if (!chosen) {
          chosen = unwrappedItems.find((r) => r && r.videoId === videoId) || null;
        }
        if (!chosen) {
          chosen = automix.map(unwrapQueueRenderer).find((r) => r && r.videoId === videoId) || null;
        }
        const watchEndpoint = chosen && chosen.navigationEndpoint && chosen.navigationEndpoint.watchEndpoint;
        if (watchEndpoint) {
          dispatchNavigate({ watchEndpoint });
        } else {
          const playlistId =
            typeof playerApi.getPlaylistId === "function" ? playerApi.getPlaylistId() || null : null;
          const fallbackWatch = playlistId ? { videoId, playlistId } : { videoId };
          dispatchNavigate({ watchEndpoint: fallbackWatch });
        }
        break;
      }
      case "queueAdd": {
        const target = args[0] || {};
        const app = document.querySelector("ytmusic-app");
        // One at a time, so songs added together keep their order.
        queueAdds = queueAdds.then(() => addToQueue(ytmStore, app, target)).catch((error) => {
          logHost("warn", "queueAdd failed: " + error);
        });
        break;
      }
      case "queueRemoveVideo": {
        const { start, ids } = upcomingInQueue(ytmStore.getState().queue);
        const at = ids.indexOf(args[0]);
        if (at < 0) break;
        const block = userQueuedAt(ids);
        if (block >= 0 && at >= block && at < block + userQueued.length) {
          userQueued.splice(at - block, 1);
        }
        ytmStore.dispatch({ type: "REMOVE_ITEM", payload: start + at });
        break;
      }
      case "queueClear": {
        const { start, ids } = upcomingInQueue(ytmStore.getState().queue);
        const block = userQueuedAt(ids);
        const count = userQueued.length;
        userQueued = [];
        if (block < 0) break;
        for (let i = count - 1; i >= 0; i--) {
          ytmStore.dispatch({ type: "REMOVE_ITEM", payload: start + block + i });
        }
        break;
      }
      case "queueMove": {
        const move = args[0] || {};
        if (Number.isInteger(move.fromIndex) && Number.isInteger(move.toIndex)) {
          ytmStore.dispatch({
            type: "MOVE_ITEM",
            payload: { fromIndex: move.fromIndex, toIndex: move.toIndex },
          });
        }
        break;
      }
      case "setLikeStatus": {
        const wanted = args[0]; // "LIKE" | "DISLIKE" | "INDIFFERENT"
        const state = ytmStore.getState();
        const endpoints = extractLikeEndpoints(state, wanted);
        const endpoint =
          wanted === "LIKE"
            ? endpoints.like
            : wanted === "DISLIKE"
              ? endpoints.dislike
              : endpoints.indifferent;
        const app = document.querySelector("ytmusic-app");
        if (endpoint && app) {
          dispatchYtAction("yt-service-request", [app, endpoint]);
        }
        break;
      }
      case "toggleLike": {
        const state = ytmStore.getState();
        const videoId = playerApi.getPlayerResponse()?.videoDetails?.videoId;
        const current = getLikeStatus(state, videoId);
        executeCommand("setLikeStatus", [current === "LIKE" ? "INDIFFERENT" : "LIKE"]);
        break;
      }
      default:
        logHost("warn", "Unknown YTM command: " + command);
    }
  }

  async function handleRpc(id, method, params) {
    try {
      let data = null;
      switch (method) {
        case "innertube":
          data = await callInnerTube(params);
          break;
        case "getAccountProfile":
          data = {
            signedIn: isSignedIn(),
            accountMenu: isSignedIn()
              ? await callInnerTube({ endpoint: "/youtubei/v1/account/account_menu", body: {} })
              : null,
          };
          break;
        case "setLikeStatus": {
          const videoId = params && typeof params.videoId === "string" ? params.videoId : "";
          const status = params && typeof params.status === "string" ? params.status : "LIKE";
          if (!videoId) throw new Error("Missing videoId");
          const endpoint =
            status === "LIKE"
              ? "/youtubei/v1/like/like"
              : status === "DISLIKE"
                ? "/youtubei/v1/like/dislike"
                : "/youtubei/v1/like/removelike";
          const app = document.querySelector("ytmusic-app");
          let dispatched = false;
          if (app) {
            try {
              const ret = dispatchYtAction("yt-service-request", [
                app,
                {
                  likeEndpoint: {
                    status,
                    target: { videoId },
                  },
                },
              ]);
              if (ret[0] && ret[0].ajaxPromise) {
                await ret[0].ajaxPromise;
                dispatched = true;
              }
            } catch (err) {
              logHost("warn", "yt-service-request likeEndpoint failed, falling back to fetch: " + err);
            }
          }
          if (!dispatched) {
            await callInnerTube({ endpoint, body: { target: { videoId } } });
          }
          data = { ok: true, videoId, status };
          break;
        }
        case "getTimedLyrics": {
          const playerApi = getPlayerApi();
          const currentVideoId =
            playerApi && typeof playerApi.getPlayerResponse === "function"
              ? playerApi.getPlayerResponse()?.videoDetails?.videoId || ""
              : "";
          const requestedVideoId =
            params && typeof params.videoId === "string" && params.videoId
              ? params.videoId
              : currentVideoId;
          let browseId = params && typeof params.browseId === "string" ? params.browseId : null;
          // Always resolve the MPLY lyrics tab from `/youtubei/v1/next` for the exact
          // requested videoId instead of reading `state.playerPage.playerPageTabs`, which
          // lags behind `playerApi` during track switches and can return the previous song's
          // lyrics browseId.
          if (!browseId && requestedVideoId) {
            try {
              const nextResp = await callInnerTube({
                endpoint: "/youtubei/v1/next",
                body: { videoId: requestedVideoId },
              });
              const nextTabs =
                nextResp?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
                  ?.watchNextTabbedResultsRenderer?.tabs || [];
              for (const tab of nextTabs) {
                const idCandidate = tab?.tabRenderer?.endpoint?.browseEndpoint?.browseId;
                if (typeof idCandidate === "string" && idCandidate.startsWith("MPLY")) {
                  browseId = idCandidate;
                  break;
                }
              }
            } catch (_err) {}
          }
          if (!browseId) {
            data = null;
          } else {
            data = await callInnerTube({
              endpoint: "/youtubei/v1/browse",
              body: { browseId },
              clientOverride: { clientName: "ANDROID_MUSIC", clientVersion: "7.12.5" },
            });
            const hasTimed = Boolean(
              data?.contents?.elementRenderer?.newElement?.type?.componentType?.model
                ?.timedLyricsModel?.lyricsData?.timedLyricsData?.length,
            );
            if (!hasTimed) {
              try {
                const webLyrics = await callInnerTube({
                  endpoint: "/youtubei/v1/browse",
                  body: { browseId },
                });
                if (
                  webLyrics?.contents?.sectionListRenderer?.contents?.[0]
                    ?.musicDescriptionShelfRenderer
                ) {
                  data = webLyrics;
                }
              } catch (_err) {}
            }
          }
          break;
        }
        case "getTrackMeta": {
          const playerApi = getPlayerApi();
          const requestedVideoId =
            params && typeof params.videoId === "string" && params.videoId
              ? params.videoId
              : activeVideoIdHint();
          if (!requestedVideoId) throw new Error("Missing videoId");
          let resp =
            playerApi && typeof playerApi.getPlayerResponse === "function"
              ? playerApi.getPlayerResponse()
              : null;
          const liveMatches =
            resp &&
            resp.videoDetails &&
            resp.videoDetails.videoId === requestedVideoId &&
            (resp.microformat?.microformatDataRenderer?.description ||
              resp.videoDetails?.shortDescription ||
              resp.microformat?.microformatDataRenderer?.publishDate);
          if (!liveMatches) {
            resp = await callInnerTube({
              endpoint: "/youtubei/v1/player",
              body: { videoId: requestedVideoId },
            });
          }
          const vd = resp?.videoDetails || {};
          const mf = resp?.microformat?.microformatDataRenderer || {};
          let description = String(mf.description || vd.shortDescription || "");
          // YouTube Music describes a song by its artists alone. YouTube's own
          // page has the label, credits and release date.
          if (vd.musicVideoType === "MUSIC_VIDEO_TYPE_ATV" && !/^Released on:/im.test(description)) {
            try {
              const web = await callInnerTube({
                endpoint: "/youtubei/v1/player",
                body: { videoId: requestedVideoId },
                clientOverride: { clientName: "WEB", clientVersion: "2.20250401.01.00", hl: "en" },
              });
              description = String(web?.videoDetails?.shortDescription || description);
            } catch (_err) {}
          }
          data = {
            videoId: requestedVideoId,
            title: String(vd.title || ""),
            author: String(vd.author || ""),
            channelId: vd.channelId ? String(vd.channelId) : null,
            description,
            publishDate: mf.publishDate ? String(mf.publishDate) : null,
          };
          break;
        }
        case "getTrackPeaks": {
          const videoId = params && typeof params.videoId === "string" ? params.videoId : "";
          const buckets = Math.max(1, Math.min(8000, Number(params?.buckets) || 2400));
          if (!videoId) throw new Error("Missing videoId");
          const audioBuf = await decodeTrackAudio(videoId);
          data = computeAudioPeaks(audioBuf, buckets);
          break;
        }
        case "getTrackPcmSlice": {
          const videoId = params && typeof params.videoId === "string" ? params.videoId : "";
          const fromMs = Math.max(0, Number(params?.fromMs) || 0);
          const toMs = Math.max(fromMs, Number(params?.toMs) || fromMs);
          if (!videoId) throw new Error("Missing videoId");
          const audioBuf = await decodeTrackAudio(videoId);
          data = encodeMonoPcmSlice(audioBuf, fromMs, toMs);
          break;
        }
        case "playClip": {
          const videoId = params && typeof params.videoId === "string" ? params.videoId : "";
          const fromMs = Math.max(0, Number(params?.fromMs) || 0);
          const toMs = Math.max(fromMs, Number(params?.toMs) || fromMs);
          if (!videoId) throw new Error("Missing videoId");
          const audioBuf = await decodeTrackAudio(videoId);
          playAudioClip(audioBuf, fromMs, toMs);
          data = { ok: true };
          break;
        }
        case "getMusicVideo": {
          const videoId = params && typeof params.videoId === "string" ? params.videoId : "";
          if (!videoId) throw new Error("Missing videoId");
          data = await fetchMusicVideoForTrack(videoId);
          break;
        }
        case "getSignedStreams": {
          const videoId = params && typeof params.videoId === "string" ? params.videoId : "";
          if (!videoId) throw new Error("Missing videoId");
          data = await fetchSignedStreamsForVideo(videoId);
          break;
        }
        case "rtcOffer": {
          const sdp = params && typeof params.sdp === "string" ? params.sdp : "";
          if (!sdp) throw new Error("Missing offer");
          data = await liveVideoAnswer(sdp, !!(params && params.mirror));
          break;
        }
        case "rtcClose": {
          // A close that arrives after a newer connection was made is late:
          // it must not end the new one.
          const session = params && typeof params.session === "number" ? params.session : 0;
          const closed = !session || session === liveSession;
          if (closed) liveVideoClose();
          data = { closed };
          break;
        }
        case "streamVideo": {
          videoFrames = !!(params && params.on);
          data = { ok: true };
          break;
        }
        case "getSkipAdPoint": {
          const btn = document.querySelector(
            ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern",
          );
          if (!btn || btn.disabled) {
            data = null;
            break;
          }
          const rect = btn.getBoundingClientRect();
          data =
            rect.width > 0 && rect.height > 0
              ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
              : null;
          break;
        }
        case "ping":
          data = { ready: Boolean(ytmPlayerController && ytmStateStore), signedIn: isSignedIn() };
          break;
        default:
          throw new Error("Unknown YTM RPC method: " + method);
      }
      postToHost({ type: "rpcResponse", id, ok: true, data });
    } catch (err) {
      postToHost({
        type: "rpcResponse",
        id,
        ok: false,
        error: err && err.message ? String(err.message) : String(err),
      });
    }
  }

  function handleHostMessage(raw) {
    try {
      const msg = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!msg || typeof msg.type !== "string") return;
      if (msg.type === "command") {
        executeCommand(msg.command, Array.isArray(msg.args) ? msg.args : []);
      } else if (msg.type === "rpcRequest") {
        void handleRpc(String(msg.id), String(msg.method), msg.params || {});
      }
    } catch (err) {
      logHost("error", "Failed to handle host message: " + err);
    }
  }

  if (window.chrome && window.chrome.webview && typeof window.chrome.webview.addEventListener === "function") {
    window.chrome.webview.addEventListener("message", (event) => handleHostMessage(event.data));
  }
  window.__LYSSNA_YTM_RECEIVE__ = handleHostMessage;

  // --- Player & Store observers (adapted from ytmdesktop playerstatestore.ts) ---
  let storeAttached = false;
  let playerAttached = false;
  let sendStoreStateFn = null;

  function attachStoreObservers(ytmStore) {
    if (storeAttached || !ytmStore || typeof ytmStore.getState !== "function") return;
    storeAttached = true;
    let lastStoreKey = "";

    function sendStoreState() {
      try {
        const state = ytmStore.getState();
        const playerApi = getPlayerApi();
        const videoId =
          (playerApi && typeof playerApi.getPlayerResponse === "function"
            ? playerApi.getPlayerResponse()?.videoDetails?.videoId
            : "") || "";
        const likeStatus = getLikeStatus(state, videoId);
        const likeCount = getLikeCount(state);
        const volume = typeof state.player?.volume === "number" ? Math.round(state.player.volume) : 100;
        const muted = Boolean(state.player?.muted);
        const adPlaying =
          Boolean(state.player?.adPlaying) ||
          Boolean(document.querySelector(".html5-video-player.ad-showing"));

        const rawItems = Array.isArray(state.queue?.items) ? state.queue.items : [];
        const rawAutomix = Array.isArray(state.queue?.automixItems) ? state.queue.automixItems : [];
        const items = rawItems.map(mapQueueItem).filter(Boolean);
        const automixItems = rawAutomix.map(mapQueueItem).filter(Boolean);
        const selectedIdx = items.findIndex((it) => it.selected);
        const queuedNext =
          userQueuedAt(upcomingInQueue(state.queue).ids) === 0 ? userQueued.length : 0;

        const payload = {
          type: "storeState",
          queue: {
            items,
            automixItems,
            selectedIndex: selectedIdx >= 0 ? selectedIdx : null,
            queued: queuedNext,
            autoplay: Boolean(state.queue?.autoplay),
            isInfinite: Boolean(state.queue?.isInfinite),
            repeatMode: state.queue?.repeatMode || "NONE",
            shuffleEnabled: Boolean(state.queue?.shuffleEnabled),
          },
          videoId,
          likeStatus,
          likeCount,
          volume,
          muted,
          adPlaying,
        };
        const dedupeKey = JSON.stringify(payload);
        if (dedupeKey === lastStoreKey) return;
        lastStoreKey = dedupeKey;
        postToHost(payload);
      } catch (err) {
        logHost("warn", "sendStoreState failed: " + err);
      }
    }

    sendStoreStateFn = sendStoreState;
    if (typeof ytmStore.subscribe === "function") {
      ytmStore.subscribe(() => {
        sendStoreState();
      });
    }

    // Hide Chromecast state just like ytmdesktop.
    try {
      if (typeof ytmStore.dispatch === "function") {
        ytmStore.dispatch({ type: "SET_CAST_AVAILABLE", payload: false });
        if (pendingVolume !== null) {
          ytmStore.dispatch({ type: "SET_VOLUME", payload: pendingVolume });
        }
      }
    } catch (_err) {}

    sendStoreState();
    logHost("info", "YTM store observers attached");
  }

  function attachPlayerObservers(playerApi) {
    if (playerAttached || !playerApi || typeof playerApi.addEventListener !== "function") return;
    playerAttached = true;

    if (pendingVolume !== null) {
      try {
        if (typeof playerApi.setVolume === "function") {
          playerApi.setVolume(pendingVolume);
        }
        const ytmStore = getStore();
        if (ytmStore && typeof ytmStore.dispatch === "function") {
          ytmStore.dispatch({ type: "SET_VOLUME", payload: pendingVolume });
        }
      } catch (_err) {}
    }

    let lastReportedVideoId = "";
    let lastPlayerState = null;
    function sendVideoDetails(onlyNewVideo = false) {
      try {
        const ytmStore = getStore();
        const state = ytmStore ? ytmStore.getState() : {};
        const response =
          typeof playerApi.getPlayerResponse === "function" ? playerApi.getPlayerResponse() : null;
        if (!response || !response.videoDetails || !response.videoDetails.videoId) return;
        const vd = response.videoDetails;
        if (onlyNewVideo && (!vd.title || vd.videoId === lastReportedVideoId)) return;
        const playlistId =
          typeof playerApi.getPlaylistId === "function" ? playerApi.getPlaylistId() || null : null;

        let title = String(vd.title || "");
        let author = String(vd.author || "");
        let channelId = vd.channelId ? String(vd.channelId) : null;
        let thumbnails = mapThumbnails(vd.thumbnail);
        let album = null;
        let hasFullMetadata = false;

        const rawItems = Array.isArray(state.queue?.items) ? state.queue.items : [];
        // A new song can be reported before the queue marks it as selected.
        const matching = rawItems
          .map(unwrapQueueRenderer)
          .filter((r) => r && r.videoId === vd.videoId);
        const selectedItem = matching.find((r) => r.selected) || matching[0];
        let artists = [];
        if (selectedItem) {
          hasFullMetadata = true;
          const fullTitle = textRuns(selectedItem.title);
          if (fullTitle) title = fullTitle;
          const fullThumbs = mapThumbnails(selectedItem.thumbnail);
          if (fullThumbs.length > 0) thumbnails = fullThumbs;
          album = extractAlbumFromByline(selectedItem);
          artists = extractArtists(selectedItem);
          if (artists.length > 0) {
            author = artists[0].name;
            channelId = artists[0].id;
          }
        }

        const likeStatus = getLikeStatus(state, vd.videoId);
        const likeCount = getLikeCount(state);
        const parsedViews = Number.parseInt(String(vd.viewCount || "").replace(/[^\d]/g, ""), 10);
        const viewCount = Number.isFinite(parsedViews) && parsedViews > 0 ? parsedViews : null;
        const desc = String(
          response.microformat?.microformatDataRenderer?.description || vd.shortDescription || "",
        );
        const releasedMatch = desc.match(/^Released on:\s*(\d{4}(?:-\d{2}-\d{2})?)/im);
        const pubDate = String(response.microformat?.microformatDataRenderer?.publishDate || "").slice(0, 10);
        // A song's publish date is when YouTube got it, not its release. Without
        // the release date here, the host asks getTrackMeta for it.
        const isSong = vd.musicVideoType === "MUSIC_VIDEO_TYPE_ATV";
        const releaseDate =
          (releasedMatch && releasedMatch[1]) ||
          (!isSong && /^\d{4}/.test(pubDate) ? pubDate : null);
        postToHost({
          type: "videoDetails",
          details: {
            videoId: String(vd.videoId),
            title,
            author,
            channelId,
            artists,
            album,
            lengthSeconds: Number(vd.lengthSeconds) || 0,
            thumbnails,
            playlistId,
            videoType: mapVideoType(vd.musicVideoType),
            likeStatus,
            hasFullMetadata,
            isLive: Boolean(vd.isLive),
            viewCount,
            likeCount,
            releaseDate,
          },
        });
        lastReportedVideoId = vd.videoId;
      } catch (err) {
        logHost("warn", "sendVideoDetails failed: " + err);
      }
    }

    playerApi.addEventListener("onVideoProgress", (progress) => {
      try {
        if (typeof progress === "number" && Number.isFinite(progress)) {
          postToHost({ type: "progress", progressSeconds: progress });
        }
      } catch (_err) {}
    });

    playerApi.addEventListener("onStateChange", (code) => {
      try {
        const startedPlaying = code === 1 && lastPlayerState !== 1;
        lastPlayerState = code;
        if (code === 1 && pendingPlaybackRate !== 1.0) {
          applyPlaybackRate(pendingPlaybackRate);
        }
        const stateName = mapVideoState(code);
        const progress = typeof playerApi.getCurrentTime === "function" ? playerApi.getCurrentTime() : null;
        postToHost({
          type: "playerState",
          state: stateName,
          progressSeconds: typeof progress === "number" && Number.isFinite(progress) ? progress : null,
        });
        if (startedPlaying) sendVideoDetails();
        if (code === 0) {
          postToHost({ type: "signal", signal: "ENDED" });
        }
      } catch (_err) {}
    });

    playerApi.addEventListener("onVideoDataChange", (event) => {
      try {
        if (event && event.playertype === 1) {
          if (event.type === "newdata") {
            postToHost({ type: "signal", signal: "NEW_PLAYBACK" });
            sendVideoDetails(true);
          }
          if (event.type === "dataloaded" || event.type === "dataupdated") {
            sendVideoDetails();
            if (sendStoreStateFn) sendStoreStateFn();
          }
        }
      } catch (_err) {}
    });

    try {
      const progressState =
        typeof playerApi.getProgressState === "function" ? playerApi.getProgressState() : null;
      if (progressState && typeof progressState.current === "number") {
        postToHost({ type: "progress", progressSeconds: progressState.current });
      }
      if (typeof playerApi.getPlayerState === "function") {
        postToHost({
          type: "playerState",
          state: mapVideoState(playerApi.getPlayerState()),
          progressSeconds: progressState ? progressState.current : null,
        });
      }
      sendVideoDetails();
    } catch (_err) {}
    logHost("info", "YTM player observers attached");
  }

  // --- Live Web Audio FFT visualizer tap (48 log spectrum bars + 3 level bars) ---
  const SPECTRUM_BARS = 48;
  const attachedVideos = new WeakMap();
  let audioCtx = null;
  let audioAnalyser = null;
  let freqDbBuf = null;
  let lastMetersZero = true;

  // ---- Live video: this player's own picture, sent to Lyssna's window over a
  // local WebRTC connection. It is the very video whose sound is playing, so
  // it plays in full and in step, age-restricted ones included.
  let livePc = null;
  let liveVideoEl = null;
  let liveStream = null;
  let liveSender = null;
  let liveWatch = 0;
  const LIVE_MAX_BITRATE = 40000000;

  function liveTrack(video) {
    try {
      liveStream = video.captureStream ? video.captureStream() : null;
    } catch (_err) {
      liveStream = null;
    }
    const track = liveStream ? liveStream.getVideoTracks()[0] || null : null;
    if (track) track.contentHint = "motion";
    liveVideoEl = video;
    return track;
  }

  // Ask for the best picture up to 1440p. YouTube picks quality from the
  // player's size, and the hidden window's player is small, so it would
  // otherwise send 360p; above 1440p the encoder spends its bitrate on
  // pixels the canvas never shows, and the picture blocks up.
  const QUALITY_ORDER = ["hd1440", "hd1080", "hd720", "large", "medium", "small", "tiny"];
  function liveQuality() {
    const apis = [getPlayerApi(), document.getElementById("movie_player")].filter(
      (api, index, all) => api && all.indexOf(api) === index,
    );
    for (const api of apis) {
      try {
        const levels =
          typeof api.getAvailableQualityLevels === "function" ? api.getAvailableQualityLevels() : [];
        const best = QUALITY_ORDER.find((level) => levels.includes(level));
        if (!best) continue;
        const current = typeof api.getPlaybackQuality === "function" ? api.getPlaybackQuality() : "";
        if (current === best) continue;
        if (typeof api.setPlaybackQualityRange === "function") api.setPlaybackQualityRange(best, best);
        if (typeof api.setPlaybackQuality === "function") api.setPlaybackQuality(best);
      } catch (_err) {}
    }
  }

  let liveScale = 0;
  async function liveTune() {
    if (!liveSender) return;
    const video = liveVideoEl;
    const scale =
      video && video.videoWidth
        ? Math.max(1, video.videoWidth / 2560, video.videoHeight / 1440)
        : 1;
    if (scale === liveScale) return;
    liveScale = scale;
    try {
      const params = liveSender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = LIVE_MAX_BITRATE;
      params.encodings[0].maxFramerate = 60;
      params.encodings[0].scaleResolutionDownBy = scale;
      // Smoothness first; the connection is local, so the picture has the
      // bandwidth to stay sharp too.
      params.degradationPreference = "maintain-framerate";
      await liveSender.setParameters(params);
    } catch (_err) {}
  }

  // YouTube swaps the media under the same element, or the element itself,
  // between songs and ads; the connection keeps going with the new picture.
  function liveFollow() {
    if (!livePc || !liveSender) return;
    const video = findActiveVideo();
    const current = liveSender.track;
    const stale =
      !current ||
      current.readyState === "ended" ||
      video !== liveVideoEl ||
      (liveStream && !liveStream.getVideoTracks().includes(current));
    if (video && stale) {
      const track = liveTrack(video);
      if (track && track !== current) liveSender.replaceTrack(track).catch(() => {});
    }
    liveQuality();
    liveTune();
  }

  function liveVideoClose() {
    window.clearInterval(liveWatch);
    liveWatch = 0;
    mirrorSink = null;
    liveMirror = null;
    liveQueue = [];
    liveClockFrom(null);
    if (livePc) {
      try {
        livePc.close();
      } catch (_err) {}
    }
    livePc = null;
    liveData = null;
    liveClock = null;
    liveScale = 0;
    liveSender = null;
    liveStream = null;
    liveVideoEl = null;
  }

  // Start the encoder near full rate: otherwise it starts at ~300 kbps and
  // the first seconds are blurry while it ramps up.
  function liveBitrates(sdp) {
    return sdp.replace(
      /^(a=fmtp:\d+ [^\r\n]*)/gm,
      (line) =>
        line.includes("apt=") || line.includes("x-google-")
          ? line
          : line + ";x-google-start-bitrate=25000;x-google-min-bitrate=15000;x-google-max-bitrate=40000",
    );
  }

  // ---- Mirror sending: the media operations go over one ordered channel,
  // the play position over another that never waits behind video data.
  let liveData = null;
  let liveClock = null;
  let liveMirror = null;
  let liveQueue = [];
  let liveClockEl = null;
  const LIVE_PIECE = 64 * 1024;
  const LIVE_HIGH_WATER = 8 * 1024 * 1024;
  const LIVE_CLOCK_EVENTS = ["play", "pause", "playing", "waiting", "seeking", "seeked", "ratechange"];

  function livePump() {
    const channel = liveData;
    if (!channel || channel.readyState !== "open") return;
    while (liveQueue.length && channel.bufferedAmount < LIVE_HIGH_WATER) {
      channel.send(liveQueue.shift());
    }
  }

  function liveOp(op) {
    if (op.op === "append") {
      liveQueue.push(JSON.stringify({ op: "append", n: op.data.byteLength }));
      for (let at = 0; at < op.data.byteLength; at += LIVE_PIECE) {
        liveQueue.push(op.data.subarray(at, at + LIVE_PIECE));
      }
    } else {
      const { data: _data, kind: _kind, ...plain } = op;
      liveQueue.push(JSON.stringify(plain));
    }
  }

  function liveMirrorStart(state) {
    liveMirror = state;
    liveQueue = [];
    const base = state.base;
    liveOp({ op: "source", mime: base.mime });
    if (base.mode) liveOp({ op: "mode", value: base.mode });
    if (base.duration !== null) liveOp({ op: "duration", value: base.duration });
    if (base.tso) liveOp({ op: "tso", value: base.tso });
    if (base.init) {
      liveOp({ op: "append", data: base.init });
      // The kept video starts at a segment; anything the init append left
      // half-parsed is dropped first.
      liveOp({ op: "abort" });
    }
    if (base.aws) liveOp({ op: "aws", value: base.aws });
    if (base.awe !== null) liveOp({ op: "awe", value: base.awe });
    for (const op of state.ops) liveOp(op);
    livePump();
  }

  function liveSendClock() {
    const video = liveClockEl;
    const channel = liveClock;
    if (!video || !channel || channel.readyState !== "open") return;
    channel.send(
      JSON.stringify({
        t: video.currentTime,
        p: video.paused || video.readyState < 3,
        r: video.playbackRate,
        id: activeVideoIdHint() || "",
      }),
    );
  }

  function liveClockFrom(video) {
    if (liveClockEl === video) return;
    for (const name of LIVE_CLOCK_EVENTS) {
      if (liveClockEl) liveClockEl.removeEventListener(name, liveSendClock);
      if (video) video.addEventListener(name, liveSendClock);
    }
    liveClockEl = video;
  }

  function liveMirrorTick() {
    const video = findActiveVideo();
    liveClockFrom(video);
    const state = video ? mirrors.get(video.currentSrc || video.src) : null;
    if (liveData && liveData.readyState === "open" && state && state.sb && state !== liveMirror) {
      liveMirrorStart(state);
    }
    liveQuality();
    liveSendClock();
  }

  let liveSession = 0;
  async function liveVideoAnswer(offerSdp, wantMirror) {
    liveVideoClose();
    const session = ++liveSession;
    const video = findActiveVideo();
    if (!video) throw new Error("No video playing");
    const pc = new RTCPeerConnection({ iceServers: [] });
    livePc = pc;
    const data = pc.createDataChannel("mse", { negotiated: true, id: 0 });
    data.binaryType = "arraybuffer";
    data.bufferedAmountLowThreshold = 1024 * 1024;
    data.onbufferedamountlow = livePump;
    data.onopen = () => {
      if (liveData === data) liveMirror = null;
    };
    liveData = data;
    liveClock = pc.createDataChannel("clock", { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    // The offer's receive-only video line must exist before the track is
    // added, so the track is sent on it rather than on a new, unanswered one.
    await pc.setRemoteDescription({ type: "offer", sdp: liveBitrates(offerSdp) });
    const mirror = wantMirror && !!mirrors.get(video.currentSrc || video.src);
    if (mirror) {
      mirrorSink = (state, op) => {
        if (state === liveMirror) {
          liveOp(op);
          livePump();
        }
      };
    } else {
      const track = liveTrack(video);
      if (!track) throw new Error("This video can't be captured");
      liveSender = pc.addTrack(track, new MediaStream([track]));
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") return resolve();
      const done = () => {
        if (pc.iceGatheringState === "complete") resolve();
      };
      pc.addEventListener("icegatheringstatechange", done);
      setTimeout(resolve, 2000);
    });
    if (!mirror) await liveTune();
    liveQuality();
    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        if (livePc === pc) liveVideoClose();
      }
    });
    liveWatch = mirror ? window.setInterval(liveMirrorTick, 250) : window.setInterval(liveFollow, 1000);
    return {
      sdp: pc.localDescription ? pc.localDescription.sdp : answer.sdp,
      mode: mirror ? "mirror" : "track",
      session,
    };
  }

  function findActiveVideo() {
    const videos = document.querySelectorAll("video");
    for (const v of videos) {
      if (v && (v.currentSrc || v.src)) return v;
    }
    return videos[0] || null;
  }

  function ensureAudioAnalyser(video) {
    if (!video) return null;
    const src = String(video.currentSrc || video.src || "");
    // Only tap same-origin MSE blob streams so a non-CORS external URL can never be muted.
    if (!src.startsWith("blob:")) return null;
    const existing = attachedVideos.get(video);
    if (existing) {
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      return existing;
    }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) {
        audioCtx = new Ctx();
      }
      if (!audioAnalyser) {
        audioAnalyser = audioCtx.createAnalyser();
        audioAnalyser.fftSize = 2048;
        audioAnalyser.smoothingTimeConstant = 0.55;
        freqDbBuf = new Float32Array(audioAnalyser.frequencyBinCount);
        audioAnalyser.connect(audioCtx.destination);
      }
      const source = audioCtx.createMediaElementSource(video);
      source.connect(audioAnalyser);
      attachedVideos.set(video, audioAnalyser);
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      logHost("info", "YTM Web Audio visualiser analyser attached");
      return audioAnalyser;
    } catch (err) {
      logHost("warn", "YTM visualiser analyser attach failed: " + err);
      return null;
    }
  }

  let meterBinsSampleRate = 0;
  let meterBinsFftSize = 0;
  let meterBins = null;
  let metersEnabled = false;
  let meterTimer = null;

  function ensureMeterBins(sampleRate, fftSize, bufLen) {
    if (meterBins && meterBinsSampleRate === sampleRate && meterBinsFftSize === fftSize) {
      return meterBins;
    }
    const hzPerBin = sampleRate / fftSize;
    const lowHz = 40;
    const highHz = 16000;
    const specs = new Array(SPECTRUM_BARS);
    for (let i = 0; i < SPECTRUM_BARS; i++) {
      const f0 = lowHz * Math.pow(highHz / lowHz, i / SPECTRUM_BARS);
      const f1 = lowHz * Math.pow(highHz / lowHz, (i + 1) / SPECTRUM_BARS);
      const from = Math.max(1, Math.floor(f0 / hzPerBin));
      const to = Math.min(bufLen, Math.max(from + 1, Math.ceil(f1 / hzPerBin)));
      const tilt = 3.0 * Math.log2(f0 / lowHz);
      specs[i] = [from, to, tilt];
    }
    const band = (minHz, maxHz, liftDb) => {
      const from = Math.max(1, Math.floor(minHz / hzPerBin));
      const to = Math.min(bufLen, Math.max(from + 1, Math.ceil(maxHz / hzPerBin)));
      return [from, to, liftDb];
    };
    meterBins = {
      specs,
      bands: [band(20, 200, 0), band(200, 2500, 6), band(2500, 16000, 14)],
    };
    meterBinsSampleRate = sampleRate;
    meterBinsFftSize = fftSize;
    return meterBins;
  }

  function setMetersEnabled(enabled) {
    metersEnabled = enabled;
    if (enabled) {
      if (!meterTimer) meterTimer = setInterval(sampleAudioMeters, 33);
    } else if (meterTimer) {
      clearInterval(meterTimer);
      meterTimer = null;
    }
  }

  function sampleAudioMeters() {
    if (!metersEnabled) return;
    try {
      const video = findActiveVideo();
      const ytmStore = getStore();
      const adPlaying =
        Boolean(ytmStore && ytmStore.getState()?.player?.adPlaying) ||
        Boolean(document.querySelector(".html5-video-player.ad-showing"));
      const isPlaying = Boolean(video && !video.paused && !video.ended && video.readyState >= 2 && !adPlaying);
      if (!isPlaying) {
        if (!lastMetersZero) {
          lastMetersZero = true;
          postToHost({ type: "audioMeters", levels: [0, 0, 0], spectrum: new Array(SPECTRUM_BARS).fill(0) });
        }
        return;
      }
      const analyser = ensureAudioAnalyser(video);
      if (!analyser || !freqDbBuf || !audioCtx) return;

      const v = typeof video.volume === "number" && Number.isFinite(video.volume) ? video.volume : 1;
      const linearGain = video.muted ? 0 : v * v * v;
      if (linearGain <= 0.0005) {
        if (!lastMetersZero) {
          lastMetersZero = true;
          postToHost({ type: "audioMeters", levels: [0, 0, 0], spectrum: new Array(SPECTRUM_BARS).fill(0) });
        }
        return;
      }
      // Compensate for the cubic HTMLMediaElement volume curve so the visualiser
      // responds consistently at any listening volume (just like native PCM metering).
      const volCompDb = Math.min(48, Math.max(0, -20 * Math.log10(linearGain)));

      analyser.getFloatFrequencyData(freqDbBuf);
      const { specs, bands } = ensureMeterBins(
        audioCtx.sampleRate || 48000,
        analyser.fftSize,
        freqDbBuf.length,
      );
      const spectrum = new Array(SPECTRUM_BARS);
      let anySignal = false;
      for (let i = 0; i < SPECTRUM_BARS; i++) {
        const [from, to, tilt] = specs[i];
        let peakDb = -120;
        for (let b = from; b < to; b++) {
          if (freqDbBuf[b] > peakDb) peakDb = freqDbBuf[b];
        }
        const db = peakDb + volCompDb + tilt;
        const bar = Math.round(Math.max(0, Math.min(1, (db + 72.0) / 80.0)) * 255);
        spectrum[i] = bar;
        if (bar > 0) anySignal = true;
      }

      const levels = [0, 0, 0];
      for (let i = 0; i < 3; i++) {
        const [from, to, liftDb] = bands[i];
        let peakDb = -120;
        for (let b = from; b < to; b++) {
          if (freqDbBuf[b] > peakDb) peakDb = freqDbBuf[b];
        }
        levels[i] = Math.round(Math.max(0, Math.min(1, (peakDb + volCompDb + liftDb + 72.0) / 72.0)) * 255);
      }
      if (anySignal || levels[0] > 0 || levels[1] > 0 || levels[2] > 0 || !lastMetersZero) {
        lastMetersZero = !(anySignal || levels[0] > 0 || levels[1] > 0 || levels[2] > 0);
        postToHost({ type: "audioMeters", levels, spectrum });
      }
    } catch (_err) {}
  }

  // --- TTML Creator decoded audio cache, waveform peaks, PCM slices & clip playback ---
  const decodedAudioCache = new Map(); // videoId -> { buffer: AudioBuffer, fromMseBytes: number }
  const inflightAudioDecode = new Map(); // videoId -> Promise<AudioBuffer>
  let decodeCtx = null;
  let activeClipSource = null;

  function ensureDecodeCtx() {
    if (!decodeCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error("Web Audio unavailable");
      decodeCtx = new Ctx({ sampleRate: 44100 });
    }
    return decodeCtx;
  }

  function pickDirectVideoFormatUrl(playerResponse) {
    const formats = [
      ...(Array.isArray(playerResponse?.streamingData?.adaptiveFormats)
        ? playerResponse.streamingData.adaptiveFormats
        : []),
      ...(Array.isArray(playerResponse?.streamingData?.formats)
        ? playerResponse.streamingData.formats
        : []),
    ];
    const candidates = formats.filter(
      (f) =>
        f &&
        typeof f.url === "string" &&
        f.url.startsWith("https://") &&
        typeof f.mimeType === "string" &&
        f.mimeType.startsWith("video/") &&
        !f.url.includes("ump=1"),
    );
    if (!candidates.length) return null;
    const score = (f) => {
      const h = Number(f.height) || 0;
      const mp4 = f.mimeType.includes("video/mp4") ? 1000 : 0;
      const avc = f.mimeType.includes("avc1") ? 500 : 0;
      const res = h >= 360 && h <= 720 ? 300 - Math.abs(720 - h) : h > 720 ? 200 - Math.min(200, (h - 720) / 4) : h;
      return mp4 + avc + res;
    };
    candidates.sort((a, b) => score(b) - score(a));
    return candidates[0].url;
  }

  function extractCounterpartFromItems(items, videoId) {
    if (!Array.isArray(items)) return null;
    for (const item of items) {
      const wrapper = item?.playlistPanelVideoWrapperRenderer;
      if (!wrapper) continue;
      const primary = wrapper.primaryRenderer?.playlistPanelVideoRenderer;
      if (primary?.videoId !== videoId) continue;
      const counterparts = Array.isArray(wrapper.counterpart) ? wrapper.counterpart : [];
      for (const entry of counterparts) {
        const alt = entry?.counterpartRenderer?.playlistPanelVideoRenderer;
        if (alt?.videoId && alt.videoId !== videoId) {
          return String(alt.videoId);
        }
      }
    }
    return null;
  }

  async function findMusicVideoId(videoId) {
    const store = getStore();
    const state = store && typeof store.getState === "function" ? store.getState() : null;
    const fromQueue =
      extractCounterpartFromItems(state?.queue?.items, videoId) ||
      extractCounterpartFromItems(state?.queue?.automixItems, videoId);
    if (fromQueue) return fromQueue;

    const api = getPlayerApi();
    const liveResp =
      api && typeof api.getPlayerResponse === "function" ? api.getPlayerResponse() : null;
    const liveType = liveResp?.videoDetails?.musicVideoType;
    if (
      liveResp?.videoDetails?.videoId === videoId &&
      (liveType === "MUSIC_VIDEO_TYPE_OMV" || liveType === "MUSIC_VIDEO_TYPE_UGC")
    ) {
      return videoId;
    }

    try {
      const next = await callInnerTube({
        endpoint: "/youtubei/v1/next",
        body: { videoId },
      });
      const contents =
        next?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
          ?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content
          ?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents;
      const fromNext = extractCounterpartFromItems(contents, videoId);
      if (fromNext) return fromNext;
    } catch (_err) {}

    return null;
  }

  async function fetchMusicVideoForTrack(videoId) {
    const mvId = await findMusicVideoId(videoId);
    if (!mvId) return { url: null, videoId: null };

    try {
      const api = getPlayerApi();
      const liveResp =
        api && typeof api.getPlayerResponse === "function" ? api.getPlayerResponse() : null;
      if (liveResp?.videoDetails?.videoId === mvId) {
        const url = pickDirectVideoFormatUrl(liveResp);
        if (url) return { url, videoId: mvId };
      }
    } catch (_err) {}

    for (const override of [
      { clientName: "IOS", clientVersion: "20.10.4" },
      { clientName: "ANDROID_MUSIC", clientVersion: "7.12.5" },
      null,
    ]) {
      try {
        const resp = await callInnerTube({
          endpoint: "/youtubei/v1/player",
          body: { videoId: mvId },
          clientOverride: override,
        });
        const url = pickDirectVideoFormatUrl(resp);
        if (url) return { url, videoId: mvId };
      } catch (_err) {}
    }
    return { url: null, videoId: mvId };
  }

  async function fetchSignedStreamsForVideo(videoId) {
    const clients = [
      {
        override: { clientName: "IOS", clientVersion: "20.10.4" },
        ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
      },
      {
        override: { clientName: "ANDROID_MUSIC", clientVersion: "7.12.5" },
        ua: "com.google.android.apps.youtube.music/7.12.5 (Linux; U; Android 14) gzip",
      },
      {
        override: { clientName: "TVHTML5", clientVersion: "7.20250101.12.00" },
        ua: "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
      },
      { override: null, ua: navigator.userAgent },
    ];
    for (const entry of clients) {
      try {
        const resp = await callInnerTube({
          endpoint: "/youtubei/v1/player",
          body: { videoId, contentCheckOk: true, racyCheckOk: true },
          clientOverride: entry.override,
          includeAuth: true,
        });
        const adaptive = Array.isArray(resp?.streamingData?.adaptiveFormats)
          ? resp.streamingData.adaptiveFormats
          : [];
        const audio = adaptive
          .filter(
            (f) =>
              f &&
              typeof f.url === "string" &&
              f.url.startsWith("https://") &&
              typeof f.mimeType === "string" &&
              f.mimeType.startsWith("audio/mp4") &&
              !f.url.includes("ump=1") &&
              Number(f.contentLength) > 0,
          )
          .sort((a, b) => {
            const sa = (a.mimeType.includes("mp4a.40.2") ? 1e6 : 0) + (Number(a.bitrate) || 0);
            const sb = (b.mimeType.includes("mp4a.40.2") ? 1e6 : 0) + (Number(b.bitrate) || 0);
            return sb - sa;
          })[0];
        const videoUrl = pickDirectVideoFormatUrl(resp);
        if (audio || videoUrl) {
          const durationMs = (Number(resp?.videoDetails?.lengthSeconds) || 0) * 1000;
          return {
            durationMs,
            audioUrl: audio ? audio.url : null,
            audioLength: audio ? Number(audio.contentLength) || 0 : 0,
            videoUrl: videoUrl || null,
            userAgent: entry.ua,
          };
        }
      } catch (_err) {}
    }
    return null;
  }

  function pickDirectAudioFormatUrl(playerResponse) {
    const formats = playerResponse?.streamingData?.adaptiveFormats;
    if (!Array.isArray(formats)) return null;
    const candidates = formats
      .filter(
        (f) =>
          f &&
          typeof f.url === "string" &&
          f.url.startsWith("https://") &&
          typeof f.mimeType === "string" &&
          f.mimeType.startsWith("audio/") &&
          !f.url.includes("ump=1"),
      )
      .sort((a, b) => (Number(a.bitrate) || 999999) - (Number(b.bitrate) || 999999));
    return candidates.length > 0 ? candidates[0].url : null;
  }

  async function fetchAudioBytesForVideo(videoId) {
    // 1. Captured live non-UMP googlevideo.com audio URL (already signed & PO-tokened).
    const captured = capturedAudioUrls.get(videoId);
    if (captured && captured.url) {
      try {
        const res = await fetch(captured.url);
        if (res.ok) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 1024) return { buf, fromMseBytes: 0 };
        }
      } catch (_err) {}
    }

    // 2. Direct adaptiveFormats URL from live player response (if matching videoId).
    try {
      const api = getPlayerApi();
      const liveResp = api && typeof api.getPlayerResponse === "function" ? api.getPlayerResponse() : null;
      if (liveResp?.videoDetails?.videoId === videoId) {
        const url = pickDirectAudioFormatUrl(liveResp);
        if (url) {
          const res = await fetch(url);
          if (res.ok) {
            const buf = await res.arrayBuffer();
            if (buf.byteLength > 1024) return { buf, fromMseBytes: 0 };
          }
        }
      }
    } catch (_err) {}

    // 3. Direct adaptiveFormats URL via authenticated InnerTube `/youtubei/v1/player`.
    for (const override of [
      null,
      { clientName: "ANDROID_MUSIC", clientVersion: "7.12.5" },
      { clientName: "IOS", clientVersion: "20.10.4" },
    ]) {
      try {
        const resp = await callInnerTube({
          endpoint: "/youtubei/v1/player",
          body: { videoId },
          ...(override ? { clientOverride: override } : {}),
        });
        const url = pickDirectAudioFormatUrl(resp);
        if (url) {
          const res = await fetch(url);
          if (res.ok) {
            const buf = await res.arrayBuffer();
            if (buf.byteLength > 1024) return { buf, fromMseBytes: 0 };
          }
        }
      } catch (_err) {}
    }

    // 4. Fallback: passively captured MSE audio SourceBuffer chunks (works even under SABR/UMP).
    const mse = capturedMseChunks.get(videoId);
    if (mse && mse.chunks.length > 0 && mse.bytes > 1024) {
      const combined = new Uint8Array(mse.bytes);
      let off = 0;
      for (const chunk of mse.chunks) {
        combined.set(chunk, off);
        off += chunk.byteLength;
      }
      return { buf: combined.buffer, fromMseBytes: mse.bytes };
    }

    throw new Error("Audio stream not available for waveform/spectrogram yet");
  }

  async function decodeTrackAudio(videoId) {
    const cached = decodedAudioCache.get(videoId);
    const mseNow = capturedMseChunks.get(videoId)?.bytes || 0;
    if (cached && (cached.fromMseBytes === 0 || mseNow <= cached.fromMseBytes)) {
      return cached.buffer;
    }
    const existingPromise = inflightAudioDecode.get(videoId);
    if (existingPromise) return existingPromise;

    const job = (async () => {
      const { buf, fromMseBytes } = await fetchAudioBytesForVideo(videoId);
      const ctx = ensureDecodeCtx();
      const decoded = await ctx.decodeAudioData(buf);
      if (decodedAudioCache.size >= 2 && !decodedAudioCache.has(videoId)) {
        const oldest = decodedAudioCache.keys().next().value;
        if (oldest) decodedAudioCache.delete(oldest);
      }
      decodedAudioCache.set(videoId, { buffer: decoded, fromMseBytes });
      return decoded;
    })();
    inflightAudioDecode.set(videoId, job);
    try {
      return await job;
    } finally {
      inflightAudioDecode.delete(videoId);
    }
  }

  function computeAudioPeaks(audioBuffer, buckets) {
    const channels = Math.max(1, audioBuffer.numberOfChannels);
    const channelData = [];
    for (let c = 0; c < channels; c++) {
      channelData.push(audioBuffer.getChannelData(c));
    }
    const totalFrames = audioBuffer.length;
    if (totalFrames === 0) return new Array(buckets).fill(0);
    const raw = new Float32Array(buckets);
    let top = 0;
    for (let b = 0; b < buckets; b++) {
      const start = Math.floor((b * totalFrames) / buckets);
      const end = Math.min(totalFrames, Math.max(start + 1, Math.floor(((b + 1) * totalFrames) / buckets)));
      let peak = 0;
      // Stride slightly on very dense buckets for instant responsiveness.
      const step = Math.max(1, Math.floor((end - start) / 256));
      for (let i = start; i < end; i += step) {
        let val = 0;
        for (let c = 0; c < channels; c++) {
          const a = Math.abs(channelData[c][i]);
          if (a > val) val = a;
        }
        if (val > peak) peak = val;
      }
      raw[b] = peak;
      if (peak > top) top = peak;
    }
    const norm = top > 1e-6 ? top : 1;
    const out = new Array(buckets);
    for (let b = 0; b < buckets; b++) {
      out[b] = Math.round(Math.max(0, Math.min(1, raw[b] / norm)) * 255);
    }
    return out;
  }

  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function encodeMonoPcmSlice(audioBuffer, fromMs, toMs) {
    const rate = audioBuffer.sampleRate || 44100;
    const total = audioBuffer.length;
    const start = Math.min(total, Math.max(0, Math.round((fromMs / 1000) * rate)));
    const maxSpan = Math.round(60 * rate);
    const end = Math.min(total, Math.min(start + maxSpan, Math.max(start, Math.round((toMs / 1000) * rate))));
    const len = end - start;
    const channels = Math.max(1, audioBuffer.numberOfChannels);
    const left = audioBuffer.getChannelData(0);
    const right = channels > 1 ? audioBuffer.getChannelData(1) : null;
    const pcm = new Int16Array(len);
    for (let i = 0; i < len; i++) {
      const s = right ? (left[start + i] + right[start + i]) * 0.5 : left[start + i];
      const clamped = Math.max(-1, Math.min(1, s));
      pcm[i] = Math.round(clamped * 32767);
    }
    return {
      pcmBase64: bytesToBase64(new Uint8Array(pcm.buffer)),
      sampleRate: rate,
    };
  }

  function stopActiveClip() {
    if (activeClipSource) {
      try {
        activeClipSource.stop();
        activeClipSource.disconnect();
      } catch (_err) {}
      activeClipSource = null;
    }
  }

  function playAudioClip(audioBuffer, fromMs, toMs) {
    stopActiveClip();
    const ctx = ensureDecodeCtx();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    const startSec = Math.max(0, fromMs / 1000);
    const durSec = Math.max(0.02, Math.min(60, (toMs - fromMs) / 1000));
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    const gain = ctx.createGain();
    const volFraction = Math.max(0, Math.min(1, (pendingVolume != null ? pendingVolume : 100) / 100));
    const linearVol = volFraction * volFraction * volFraction;
    const now = ctx.currentTime;
    const fade = Math.min(0.005, durSec * 0.25);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(linearVol, now + fade);
    gain.gain.setValueAtTime(linearVol, now + Math.max(fade, durSec - fade));
    gain.gain.linearRampToValueAtTime(0, now + durSec);
    source.connect(gain);
    gain.connect(ctx.destination);
    source.onended = () => {
      if (activeClipSource === source) activeClipSource = null;
    };
    activeClipSource = source;
    source.start(now, startSec, durSec);
  }

  let lastAdKey = "null";
  let lastAdThumbAt = 0;
  let lastAdThumb = null;
  let adCanvas = null;
  function captureAdFrame(video) {
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
    try {
      if (!adCanvas) adCanvas = document.createElement("canvas");
      const w = 480;
      const h = Math.max(1, Math.round((w * video.videoHeight) / video.videoWidth));
      adCanvas.width = w;
      adCanvas.height = h;
      const ctx = adCanvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, w, h);
      return adCanvas.toDataURL("image/jpeg", 0.78);
    } catch (_err) {
      return null;
    }
  }
  // Smooth ad video: frames stream separately from the ad's details, which
  // change rarely.
  const AD_FRAME_MS = 80;
  // Videos YouTube keeps out of embedded players, such as age-restricted
  // ones, are shown from this signed-in player instead.
  var videoFrames = false;
  let adFrameCanvas = null;
  let lastAdFrameAt = 0;
  function streamAdFrame() {
    const now = Date.now();
    if (now - lastAdFrameAt < AD_FRAME_MS) return;
    const video = findActiveVideo();
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
    try {
      if (!adFrameCanvas) adFrameCanvas = document.createElement("canvas");
      const w = lastAdKey === "null" ? Math.min(960, video.videoWidth) : 640;
      const h = Math.max(1, Math.round((w * video.videoHeight) / video.videoWidth));
      if (adFrameCanvas.width !== w || adFrameCanvas.height !== h) {
        adFrameCanvas.width = w;
        adFrameCanvas.height = h;
      }
      const ctx = adFrameCanvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, w, h);
      lastAdFrameAt = now;
      postToHost({ type: "adFrame", frame: adFrameCanvas.toDataURL("image/jpeg", 0.72) });
    } catch (_err) {}
  }
  setInterval(() => {
    if (lastAdKey !== "null" || videoFrames) streamAdFrame();
  }, AD_FRAME_MS);

  function pollAdState() {
    const store = getStore();
    const playerEl = document.querySelector(
      ".html5-video-player.ad-showing, .html5-video-player.ad-interrupting",
    );
    const adPlaying = Boolean(store?.getState()?.player?.adPlaying) || Boolean(playerEl);
    if (!adPlaying) {
      lastAdThumb = null;
      lastAdThumbAt = 0;
      if (lastAdKey !== "null") {
        lastAdKey = "null";
        postToHost({ type: "adState", ad: null });
      }
      return;
    }
    const video = findActiveVideo();
    const durationMs =
      video && Number.isFinite(video.duration) && video.duration > 0
        ? Math.round(video.duration * 1000)
        : 0;
    const progressMs =
      video && Number.isFinite(video.currentTime) && video.currentTime >= 0
        ? Math.round(video.currentTime * 1000)
        : 0;
    const title =
      document
        .querySelector(".ytp-ad-player-overlay-instream-info .ytp-ad-text, .ytp-title-link, .ytp-title-text")
        ?.textContent?.trim() ||
      "Advertisement";
    const rawAuthor = document
      .querySelector(".ytp-ad-visit-advertiser-button, .ytp-ad-advertiser-site-link")
      ?.textContent?.trim();
    const author =
      rawAuthor && !/^visit advertiser$/i.test(rawAuthor)
        ? rawAuthor
        : "YouTube Music";
    const skipBtn = document.querySelector(
      ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern",
    );
    const skippable = Boolean(
      skipBtn &&
        !skipBtn.disabled &&
        skipBtn.offsetParent !== null &&
        getComputedStyle(skipBtn).visibility !== "hidden" &&
        getComputedStyle(skipBtn).opacity !== "0",
    );
    let skipInSec = null;
    if (!skippable) {
      const preview = document
        .querySelector(".ytp-ad-preview-text, .ytp-preview-ad__text, .ytp-ad-preview-text-modern")
        ?.textContent?.match(/\d+/);
      if (preview) skipInSec = Number(preview[0]);
    }
    const thumbEl = document.querySelector(
      ".ytp-ad-avatar-lockup-card img, .ytp-ad-image img, .ytp-ad-player-overlay-instream-info img",
    );
    let thumbnailUrl =
      thumbEl && typeof thumbEl.src === "string" && thumbEl.src.startsWith("https://")
        ? thumbEl.src
        : null;
    if (!thumbnailUrl) {
      const now = Date.now();
      if (!lastAdThumb || now - lastAdThumbAt > 2000) {
        const frame = captureAdFrame(video);
        if (frame) {
          lastAdThumb = frame;
          lastAdThumbAt = now;
        }
      }
      thumbnailUrl = lastAdThumb;
    }
    const ad = { title, author, durationMs, progressMs, skippable, skipInSec, thumbnailUrl };
    const key = JSON.stringify(ad);
    if (key !== lastAdKey) {
      lastAdKey = key;
      postToHost({ type: "adState", ad });
    }
  }

  // The host can fetch the library as soon as a signed-in session has its API context.
  // The player may stay unready on Home until playback starts.
  let readySent = false;
  let lastSignedIn = null;
  logHost("info", "YTM script initialized on music.youtube.com");

  setInterval(() => {
    try {
      const cfg = window.ytcfg;
      const hasConfig = cfg && typeof cfg.get === "function";
      const hasApiContext = hasConfig && cfg.get("INNERTUBE_CONTEXT")?.client;
      const pageLoaded = document.readyState === "complete";
      const knowsSignIn = hasConfig && typeof cfg.get("LOGGED_IN") === "boolean";
      const signedIn = isSignedIn();
      const sessionReady = signedIn
        ? hasApiContext && (knowsSignIn || pageLoaded)
        : (hasApiContext && knowsSignIn) || pageLoaded;
      if (!readySent && sessionReady) {
        readySent = true;
        lastSignedIn = signedIn;
        postToHost({ type: "ready", signed_in: signedIn });
      } else if (readySent && sessionReady && signedIn !== lastSignedIn) {
        lastSignedIn = signedIn;
        postToHost({ type: "authChanged", signed_in: signedIn });
      }

      if (!storeAttached) {
        const store = getStore();
        if (store) attachStoreObservers(store);
      }
      if (!playerAttached) {
        const playerApi = getPlayerApi();
        if (playerApi && (typeof playerApi.isReady !== "function" || playerApi.isReady())) {
          attachPlayerObservers(playerApi);
        }
      }
      pollAdState();
    } catch (_err) {}
  }, 250);
})();
