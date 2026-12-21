/* Multiview — watch several YouTube videos and Twitch streams at once.
 * Plain JS, no build step. Uses the official YouTube IFrame Player API
 * and the official Twitch embed.
 */
(() => {
  "use strict";

  const STORE_KEY = "multiview:current:v1";
  const SETUPS_KEY = "multiview:setups:v1";
  const COL_OPTIONS = ["auto", "1", "2", "3", "4", "5"];
  const SAMPLE_IDS = ["aqz-KE-bpKQ", "jNQXAC9IVRw", "LXb3EKWsInQ", "M7lc1UVf-VE"];

  // ---------- DOM ----------
  const $ = (s, el = document) => el.querySelector(s);
  const grid = $("#grid");
  const empty = $("#empty");
  const form = $("#add-form");
  const input = $("#url-input");
  const msg = $("#message");
  const colsGroup = $("#cols");
  const tpl = $("#card-tpl");
  const dialog = $("#setups");

  // ---------- state ----------
  /** @type {{uid:string,platform:'youtube'|'twitch',kind:'video'|'channel'|'clip',id:string,start:number,title:string}[]} */
  let items = [];
  let cols = "auto";
  /** uid -> { card, player, ready, error } */
  const views = new Map();
  let apiReady = false;
  const pendingPlayers = [];

  // ---------- URL parsing ----------
  const ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const YT_HOSTS = new Set([
    "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
    "youtube-nocookie.com", "www.youtube-nocookie.com", "youtu.be", "www.youtu.be",
  ]);

  function parseTime(t) {
    if (!t) return 0;
    if (/^\d+$/.test(t)) return parseInt(t, 10);
    const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(t);
    if (!m) return 0;
    return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
  }

  const TW_HOSTS = new Set(["twitch.tv", "www.twitch.tv", "m.twitch.tv", "go.twitch.tv", "clips.twitch.tv", "player.twitch.tv"]);
  const TW_CHANNEL_RE = /^[A-Za-z0-9_]{2,25}$/;
  const TW_VIDEO_RE = /^\d{5,}$/;
  const TW_CLIP_RE = /^[A-Za-z0-9_-]{3,100}$/;
  // twitch.tv/<these> are site pages, not channels
  const TW_RESERVED = new Set(["directory", "search", "settings", "p", "downloads", "jobs", "store", "turbo", "prime",
    "subscriptions", "inventory", "wallet", "drops", "friends", "messages", "following", "login", "signup", "logout", "privacy", "legal", "videos", "clip", "embed", "moderator"]);

  /** Returns {ok:true,platform,kind,id,start} or {ok:false,reason} */
  function parseLink(raw) {
    const text = raw.trim();
    if (!text) return { ok: false, reason: "Empty input." };
    if (ID_RE.test(text)) return { ok: true, platform: "youtube", kind: "video", id: text, start: 0 };

    let url;
    try {
      url = new URL(/^[a-z]+:\/\//i.test(text) ? text : "https://" + text);
    } catch {
      return { ok: false, reason: "That doesn’t look like a web address." };
    }
    const host = url.hostname.toLowerCase();
    if (TW_HOSTS.has(host)) return parseTwitch(url, host);
    if (!YT_HOSTS.has(host)) {
      return { ok: false, reason: `“${host}” isn’t a YouTube or Twitch link. Only those can be embedded.` };
    }
    return parseYouTube(url, host);
  }

  function parseTwitch(url, host) {
    const parts = url.pathname.split("/").filter(Boolean);
    const q = (k) => url.searchParams.get(k);
    const start = parseTime(q("t") || "");
    const ok = (kind, id) => ({ ok: true, platform: "twitch", kind, id, start: kind === "video" ? start : 0 });
    const clip = (slug) => TW_CLIP_RE.test(slug || "") ? ok("clip", slug)
      : { ok: false, reason: "Couldn’t find the clip ID in that Twitch link." };

    if (host === "clips.twitch.tv") return clip(parts[0] === "embed" ? q("clip") : parts[0]);
    if (host === "player.twitch.tv") {
      if (q("video")) { const v = q("video").replace(/^v/, ""); if (TW_VIDEO_RE.test(v)) return ok("video", v); }
      if (q("channel") && TW_CHANNEL_RE.test(q("channel"))) return ok("channel", q("channel").toLowerCase());
      return { ok: false, reason: "Couldn’t find a channel or video in that Twitch player link." };
    }
    if (parts.length === 0) return { ok: false, reason: "That’s the Twitch home page. Paste a channel, video or clip link." };
    if (parts[0] === "videos") {
      return TW_VIDEO_RE.test(parts[1] || "") ? ok("video", parts[1])
        : { ok: false, reason: "Couldn’t find the video number in that Twitch link." };
    }
    if (parts[1] === "clip") return clip(parts[2]);
    if (parts[1] === "v" && TW_VIDEO_RE.test(parts[2] || "")) return ok("video", parts[2]);
    if (parts[0] === "collections") return { ok: false, reason: "Twitch collections aren’t supported. Paste a single video or channel link." };
    if (TW_RESERVED.has(parts[0].toLowerCase())) {
      return { ok: false, reason: "That’s a Twitch site page, not a stream. Paste a channel, video or clip link." };
    }
    if (TW_CHANNEL_RE.test(parts[0])) return ok("channel", parts[0].toLowerCase());
    return { ok: false, reason: "That Twitch link doesn’t point to a channel, video or clip." };
  }

  function parseYouTube(url, host) {
    const ok = (id, start) => ({ ok: true, platform: "youtube", kind: "video", id, start });

    const start = parseTime(url.searchParams.get("t") || url.searchParams.get("start") || (url.hash.match(/t=([^&]+)/) || [])[1]);
    const parts = url.pathname.split("/").filter(Boolean);
    let id = null;

    if (host.endsWith("youtu.be")) {
      id = parts[0];
    } else if (parts[0] === "watch" || parts.length === 0) {
      id = url.searchParams.get("v");
    } else if (["embed", "shorts", "live", "v", "e"].includes(parts[0])) {
      id = parts[1];
    } else if (parts[0] === "playlist") {
      return { ok: false, reason: "Playlists aren’t supported. Open the playlist and paste a link to a single video." };
    } else if (parts[0].startsWith("@") || ["channel", "c", "user"].includes(parts[0])) {
      return { ok: false, reason: "That’s a channel link. Paste a link to a specific video instead." };
    } else if (parts[0] === "results") {
      return { ok: false, reason: "That’s a search page. Open a video and copy its link." };
    }

    if (!id && url.searchParams.get("list")) {
      return { ok: false, reason: "Playlists aren’t supported. Paste a link to a single video." };
    }
    if (!id) return { ok: false, reason: "Couldn’t find a video ID in that YouTube link." };
    if (!ID_RE.test(id)) return { ok: false, reason: "The video ID in that link looks malformed (expected 11 characters)." };
    return ok(id, start);
  }

  const keyOf = (i) => `${i.platform}:${i.kind}:${i.platform === "twitch" ? i.id.toLowerCase() : i.id}`;

  function originalUrl(i) {
    if (i.platform === "twitch") {
      if (i.kind === "channel") return `https://www.twitch.tv/${i.id}`;
      if (i.kind === "video") return `https://www.twitch.tv/videos/${i.id}${i.start ? "?t=" + i.start + "s" : ""}`;
      return `https://clips.twitch.tv/${i.id}`;
    }
    return `https://www.youtube.com/watch?v=${i.id}${i.start ? "&t=" + i.start + "s" : ""}`;
  }

  function fallbackTitle(i) {
    if (i.platform !== "twitch") return "";
    if (i.kind === "channel") return i.id;
    if (i.kind === "video") return `Twitch video ${i.id}`;
    return `Twitch clip: ${i.id}`;
  }

  // ---------- messages ----------
  let msgTimer;
  function showMessage(kind, html, { sticky = false } = {}) {
    clearTimeout(msgTimer);
    msg.className = "message " + kind;
    msg.innerHTML = `<div>${html}</div><button type="button" class="icon-btn close" aria-label="Dismiss">✕</button>`;
    msg.hidden = false;
    $(".close", msg).onclick = () => (msg.hidden = true);
    if (!sticky) msgTimer = setTimeout(() => (msg.hidden = true), kind === "error" ? 9000 : 3500);
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---------- persistence ----------
  function safeGet(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  }
  function safeSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  }
  const snapshot = () => ({
    cols,
    items: items.map(({ platform, kind, id, start, title }) => ({ platform, kind, id, start, title })),
  });
  function persist() { safeSet(STORE_KEY, snapshot()); }

  function validItem(v) {
    if (!v || typeof v.id !== "string") return false;
    if (v.platform === "twitch") {
      return (v.kind === "channel" && TW_CHANNEL_RE.test(v.id)) || (v.kind === "video" && TW_VIDEO_RE.test(v.id))
        || (v.kind === "clip" && TW_CLIP_RE.test(v.id));
    }
    return ID_RE.test(v.id); // YouTube (older saves have no platform field)
  }

  function sanitizeSetup(data) {
    if (!data || !Array.isArray(data.items)) return null;
    const clean = data.items.filter(validItem).map((v) => {
      const tw = v.platform === "twitch";
      return {
        platform: tw ? "twitch" : "youtube",
        kind: tw ? v.kind : "video",
        id: v.id,
        start: Math.max(0, parseInt(v.start, 10) || 0),
        title: typeof v.title === "string" ? v.title.slice(0, 200) : "",
      };
    });
    return { cols: COL_OPTIONS.includes(String(data.cols)) ? String(data.cols) : "auto", items: clean };
  }

  // ---------- YouTube IFrame API ----------
  window.onYouTubeIframeAPIReady = () => {
    apiReady = true;
    while (pendingPlayers.length) createPlayer(pendingPlayers.shift());
  };
  // If the API script fails to load (offline, blocked), tell the user.
  setTimeout(() => {
    if (!apiReady && items.some((i) => i.platform === "youtube")) {
      showMessage("error", "The YouTube player couldn’t load. Check your connection or any content blocker, then reload the page.", { sticky: true });
    }
  }, 10000);

  const ERRORS = {
    2: "This video link has an invalid parameter.",
    5: "This video can’t be played in the embedded HTML5 player.",
    100: "This video wasn’t found. It may have been removed or made private.",
    101: "This video can’t be embedded. The owner may have disabled playback on other sites, or it may be private or removed.",
    150: "This video can’t be embedded. The owner may have disabled playback on other sites, or it may be private or removed.",
    153: "YouTube refused the embed because the page has no origin. Run the site from a local web server (see README) instead of opening the file directly.",
  };

  // ---------- Twitch embed ----------
  let twitchLoad = null;
  function loadTwitch() {
    if (!twitchLoad) {
      twitchLoad = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://player.twitch.tv/js/embed/v1.js";
        s.async = true;
        s.onload = () => (window.Twitch && Twitch.Player ? resolve() : reject());
        s.onerror = reject;
        document.head.appendChild(s);
      });
      twitchLoad.catch(() => { twitchLoad = null; });
    }
    return twitchLoad;
  }

  async function createTwitchPlayer(uid) {
    const view = views.get(uid);
    const item = items.find((i) => i.uid === uid);
    if (!view || !item) return;
    // Twitch only allows embedding on a named host that the embed lists as its "parent".
    const parent = location.hostname;
    if (!parent) {
      showFrameError(uid, "Twitch only plays on a page served from a web address. Run the site from a local web server (see README).");
      return;
    }
    if (!item.title) setTitle(uid, fallbackTitle(item));

    if (item.kind === "clip") {
      // Clips have no JS player API: plain iframe, which Twitch supports for clips.
      const f = document.createElement("iframe");
      f.src = `https://clips.twitch.tv/embed?clip=${encodeURIComponent(item.id)}&parent=${encodeURIComponent(parent)}&autoplay=false`;
      f.allowFullscreen = true;
      f.title = item.title;
      $(".player", view.card).replaceWith(f);
      view.iframe = f;
      return;
    }

    try {
      await loadTwitch();
    } catch {
      showFrameError(uid, "The Twitch player couldn’t load. Check your connection or any content blocker, then reload the page.");
      return;
    }
    if (!views.has(uid)) return; // removed while loading
    const opts = { width: "100%", height: "100%", parent: [parent], autoplay: false, muted: false };
    if (item.kind === "channel") opts.channel = item.id;
    else { opts.video = item.id; if (item.start) opts.time = `${item.start}s`; }
    const player = new Twitch.Player($(".player", view.card), opts);
    view.player = player;
    player.addEventListener(Twitch.Player.READY, () => {
      view.ready = true;
      const f = $(".frame iframe", view.card);
      if (f) f.title = item.title || "Twitch player";
    });
    if (item.kind === "channel") {
      player.addEventListener(Twitch.Player.ONLINE, () => setStatus(uid, "live"));
      player.addEventListener(Twitch.Player.OFFLINE, () => setStatus(uid, "offline"));
    }
  }

  function setStatus(uid, status) {
    const view = views.get(uid);
    if (!view) return;
    const b = $(".badge", view.card);
    b.dataset.status = status;
    b.textContent = status === "live" ? "LIVE" : "Offline";
    b.title = status === "live" ? "Channel is live now" : "Channel is offline";
  }

  // Uniform controls across both players.
  const control = {
    play: (v) => (v.platform === "twitch" ? v.player.play() : v.player.playVideo()),
    pause: (v) => (v.platform === "twitch" ? v.player.pause() : v.player.pauseVideo()),
    mute: (v) => (v.platform === "twitch" ? v.player.setMuted(true) : v.player.mute()),
    unmute: (v) => (v.platform === "twitch" ? v.player.setMuted(false) : v.player.unMute()),
  };

  function createPlayer(uid) {
    const view = views.get(uid);
    const item = items.find((i) => i.uid === uid);
    if (!view || !item) return;
    if (item.platform === "twitch") { createTwitchPlayer(uid); return; }
    const host = $(".player", view.card);
    const vars = { playsinline: 1, rel: 0, modestbranding: 1 };
    if (item.start) vars.start = item.start;
    if (location.origin && location.origin !== "null") vars.origin = location.origin;

    view.player = new YT.Player(host, {
      videoId: item.id,
      width: "100%",
      height: "100%",
      playerVars: vars,
      events: {
        onReady: (e) => {
          view.ready = true;
          const iframe = e.target.getIframe();
          iframe.title = item.title || "YouTube video player";
          const data = e.target.getVideoData && e.target.getVideoData();
          if (data && data.title) setTitle(uid, data.title);
          else if (!item.title) fetchTitle(uid);
        },
        onError: (e) => showFrameError(uid, ERRORS[e.data] || `YouTube reported an error (code ${e.data}).`),
        onStateChange: (e) => {
          // Title is sometimes only available after the video starts.
          if (e.data === 1 && !item.title) {
            const d = e.target.getVideoData();
            if (d && d.title) setTitle(uid, d.title);
          }
        },
      },
    });
  }

  async function fetchTitle(uid) {
    const item = items.find((i) => i.uid === uid);
    if (!item || item.title || item.platform !== "youtube") return;
    try {
      const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent("https://www.youtube.com/watch?v=" + item.id)}`);
      if (!r.ok) return;
      const j = await r.json();
      if (j && j.title) setTitle(uid, j.title);
    } catch { /* title stays as fallback */ }
  }

  function setTitle(uid, title) {
    const item = items.find((i) => i.uid === uid);
    const view = views.get(uid);
    if (!item || !view) return;
    item.title = title;
    const h = $(".title", view.card);
    h.textContent = title;
    h.title = title;
    const iframe = view.player && view.player.getIframe && view.player.getIframe();
    if (iframe) iframe.title = title;
    persist();
  }

  function showFrameError(uid, text) {
    const view = views.get(uid);
    const item = items.find((i) => i.uid === uid);
    if (!view || !item) return;
    view.error = true;
    const box = $(".frame-error", view.card);
    box.innerHTML = `<strong>Can’t play here</strong><span>${esc(text)}</span>
      <span><a href="${esc(originalUrl(item))}" target="_blank" rel="noopener">Open on ${item.platform === "twitch" ? "Twitch" : "YouTube"}</a> · <button type="button" class="btn remove-inline">Remove</button></span>`;
    box.hidden = false;
    $(".remove-inline", box).onclick = () => removeItem(uid);
    if (!item.title) $(".title", view.card).textContent = "Unavailable video";
  }

  // ---------- rendering ----------
  let uidCounter = 0;
  const newUid = () => `v${Date.now().toString(36)}${(uidCounter++).toString(36)}`;

  function buildCard(item) {
    const card = tpl.content.firstElementChild.cloneNode(true);
    card.dataset.uid = item.uid;
    const title = $(".title", card);
    title.textContent = item.title || fallbackTitle(item) || "Loading title…";
    if (item.title) title.title = item.title;
    const badge = $(".badge", card);
    badge.textContent = item.platform === "twitch" ? (item.kind === "clip" ? "Clip" : "Twitch") : "YouTube";
    card.dataset.platform = item.platform;
    const open = $(".open-yt", card);
    open.href = originalUrl(item);
    open.title = `Open on ${item.platform === "twitch" ? "Twitch" : "YouTube"}`;
    open.setAttribute("aria-label", open.title);
    $(".remove", card).onclick = () => removeItem(item.uid);
    $(".move-left", card).onclick = () => moveBy(item.uid, -1);
    $(".move-right", card).onclick = () => moveBy(item.uid, 1);
    $(".handle", card).addEventListener("pointerdown", (e) => startDrag(e, item.uid));
    $(".handle", card).addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); moveBy(item.uid, -1, true); }
      if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); moveBy(item.uid, 1, true); }
    });
    return card;
  }

  /** Sync DOM with state. Cards are never moved in the DOM (that would reload
   *  the iframe and stop playback); visual order uses CSS `order` instead. */
  function render() {
    const live = new Set(items.map((i) => i.uid));
    for (const [uid, view] of views) {
      if (!live.has(uid)) {
        try { view.player && view.player.destroy && view.player.destroy(); } catch {}
        view.card.remove();
        views.delete(uid);
      }
    }
    items.forEach((item, idx) => {
      let view = views.get(item.uid);
      if (!view) {
        const card = buildCard(item);
        grid.appendChild(card);
        view = { card, player: null, ready: false, error: false, platform: item.platform };
        views.set(item.uid, view);
        if (apiReady || item.platform === "twitch") createPlayer(item.uid);
        else pendingPlayers.push(item.uid);
      }
      view.card.style.order = idx;
      $(".move-left", view.card).disabled = idx === 0;
      $(".move-right", view.card).disabled = idx === items.length - 1;
      view.card.setAttribute("aria-label", `Video ${idx + 1} of ${items.length}`);
    });

    empty.hidden = items.length > 0;
    grid.hidden = items.length === 0;
    grid.dataset.cols = cols;
    for (const b of colsGroup.querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.cols === cols));
    for (const id of ["play-all", "pause-all", "mute-all", "unmute-all", "clear-all"]) $("#" + id).disabled = items.length === 0;
    persist();
  }

  // ---------- actions ----------
  function addFromText(text) {
    const tokens = text.split(/[\s,]+/).filter(Boolean);
    if (!tokens.length) { showMessage("error", "Paste a YouTube or Twitch link first."); return; }
    const added = [], problems = [], dupes = [];
    for (const t of tokens) {
      const r = parseLink(t);
      if (!r.ok) { problems.push({ t, reason: r.reason }); continue; }
      const k = keyOf(r);
      if (items.some((i) => keyOf(i) === k) || added.some((a) => keyOf(a) === k)) { dupes.push(t); continue; }
      added.push({ uid: newUid(), platform: r.platform, kind: r.kind, id: r.id, start: r.start, title: "" });
    }
    items.push(...added);
    render();

    if (problems.length || dupes.length) {
      const lines = problems.map((p) => `<li><code>${esc(p.t.length > 60 ? p.t.slice(0, 57) + "…" : p.t)}</code> — ${esc(p.reason)}</li>`);
      if (dupes.length) lines.push(`<li>${dupes.length} link${dupes.length > 1 ? "s were" : " was"} already in your grid and skipped.</li>`);
      const head = added.length ? `Added ${added.length} video${added.length > 1 ? "s" : ""}, but some links couldn’t be used:` : "Couldn’t add that:";
      showMessage("error", `${head}<ul>${lines.join("")}</ul>`);
      // Keep only the bad links in the box so they can be fixed.
      input.value = problems.map((p) => p.t).join(" ");
    } else {
      msg.hidden = true;
      input.value = "";
    }
  }

  function removeItem(uid) {
    const idx = items.findIndex((i) => i.uid === uid);
    if (idx < 0) return;
    items.splice(idx, 1);
    render();
    // keep keyboard focus somewhere sensible
    const next = items[idx] || items[idx - 1];
    if (next) $(".remove", views.get(next.uid).card).focus();
    else input.focus();
  }

  function moveBy(uid, delta, focusHandle = false) {
    const from = items.findIndex((i) => i.uid === uid);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= items.length) return;
    moveTo(from, to);
    const card = views.get(uid).card;
    const btn = focusHandle ? $(".handle", card) : $(delta < 0 ? ".move-left" : ".move-right", card);
    (btn.disabled ? $(".handle", card) : btn).focus();
  }

  function moveTo(from, to) {
    const [it] = items.splice(from, 1);
    items.splice(to, 0, it);
    render();
  }

  function loadSetup(data) {
    const clean = sanitizeSetup(data);
    if (!clean) return false;
    items = clean.items.map((v) => ({ ...v, uid: newUid() }));
    cols = clean.cols;
    render();
    for (const it of items) if (!it.title) fetchTitle(it.uid);
    return true;
  }

  function eachPlayer(fn) {
    for (const v of views.values()) if (v.ready && !v.error && v.player) { try { fn(v); } catch {} }
  }

  // ---------- drag to reorder (pointer events: works with mouse, pen and touch) ----------
  let drag = null;

  function startDrag(e, uid) {
    if (e.button !== 0 || items.length < 2) return;
    e.preventDefault();
    const card = views.get(uid).card;
    drag = { uid, card, target: null, after: false, pointerId: e.pointerId };
    e.target.closest(".handle").setPointerCapture(e.pointerId);
    card.classList.add("dragging");
    document.body.classList.add("is-dragging");
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", cancelDrag);
  }

  function singleColumn() {
    return getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length === 1;
  }

  function clearMarkers() {
    for (const v of views.values()) v.card.classList.remove("drop-before", "drop-after");
  }

  function onDragMove(e) {
    if (!drag) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const card = el && el.closest(".card");
    clearMarkers();
    drag.target = null;
    if (!card || card === drag.card) return;
    const r = card.getBoundingClientRect();
    const after = singleColumn() ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
    card.classList.add(after ? "drop-after" : "drop-before");
    drag.target = card.dataset.uid;
    drag.after = after;
    // Auto-scroll near the viewport edges
    const edge = 60;
    if (e.clientY < edge) window.scrollBy(0, -12);
    else if (e.clientY > innerHeight - edge) window.scrollBy(0, 12);
  }

  function endDrag() {
    if (!drag) return;
    const { uid, target, after } = drag;
    cancelDrag();
    if (!target) return;
    const from = items.findIndex((i) => i.uid === uid);
    let to = items.findIndex((i) => i.uid === target);
    if (after) to += 1;
    if (from < to) to -= 1;
    if (from !== to) moveTo(from, to);
  }

  function cancelDrag() {
    if (!drag) return;
    drag.card.classList.remove("dragging");
    clearMarkers();
    document.body.classList.remove("is-dragging");
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", endDrag);
    window.removeEventListener("pointercancel", cancelDrag);
    drag = null;
  }

  // ---------- saved setups dialog ----------
  const getSetups = () => safeGet(SETUPS_KEY, []);

  function renderSetups() {
    const list = $("#setup-list");
    const setups = getSetups();
    list.innerHTML = "";
    if (!setups.length) {
      list.innerHTML = `<li class="empty-note">No saved setups yet.</li>`;
      return;
    }
    setups.forEach((s, i) => {
      const li = document.createElement("li");
      const n = s.items.length;
      li.innerHTML = `<div class="meta"><div class="name"></div><div class="sub">${n} video${n === 1 ? "" : "s"} · ${s.cols === "auto" ? "auto" : s.cols + "-column"} · ${esc(new Date(s.savedAt).toLocaleString())}</div></div>
        <button type="button" class="btn load">Load</button>
        <button type="button" class="icon-btn del" aria-label="Delete setup" title="Delete">✕</button>`;
      $(".name", li).textContent = s.name;
      $(".load", li).onclick = () => {
        if (items.length && !confirm(`Replace your current ${items.length} video(s) with “${s.name}”?`)) return;
        loadSetup(s);
        dialog.close();
        showMessage("ok", `Loaded “${esc(s.name)}”.`);
      };
      $(".del", li).onclick = () => {
        if (!confirm(`Delete saved setup “${s.name}”?`)) return;
        const all = getSetups(); all.splice(i, 1); safeSet(SETUPS_KEY, all); renderSetups();
      };
      list.appendChild(li);
    });
  }

  $("#save-setup").onclick = () => {
    const nameEl = $("#setup-name");
    const name = nameEl.value.trim() || `Setup ${new Date().toLocaleString()}`;
    if (!items.length) { alert("Add some videos before saving a setup."); return; }
    const all = getSetups();
    const existing = all.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());
    const entry = { name, savedAt: Date.now(), ...snapshot() };
    if (existing >= 0) {
      if (!confirm(`A setup named “${all[existing].name}” exists. Overwrite it?`)) return;
      all[existing] = entry;
    } else all.unshift(entry);
    if (!safeSet(SETUPS_KEY, all)) { alert("Couldn’t save — your browser’s storage may be full or disabled."); return; }
    nameEl.value = "";
    renderSetups();
  };

  $("#export-btn").onclick = () => {
    const data = { app: "multiview", version: 1, exportedAt: new Date().toISOString(), current: snapshot(), setups: getSetups() };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `multiview-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  $("#import-file").onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      let imported = 0;
      if (Array.isArray(data.setups)) {
        const all = getSetups();
        for (const s of data.setups) {
          const clean = sanitizeSetup(s);
          if (clean && typeof s.name === "string") {
            const at = all.findIndex((x) => x.name === s.name);
            const entry = { name: s.name.slice(0, 60), savedAt: s.savedAt || Date.now(), ...clean };
            if (at >= 0) all[at] = entry; else all.push(entry);
            imported++;
          }
        }
        safeSet(SETUPS_KEY, all);
      }
      const cur = data.current || (Array.isArray(data.items) ? data : null);
      if (cur && (!items.length || confirm("Also replace your current grid with the one in this file?"))) loadSetup(cur);
      renderSetups();
      showMessage("ok", `Imported ${imported} saved setup${imported === 1 ? "" : "s"}.`);
    } catch {
      alert("That file couldn’t be read. Choose a .json file exported from Multiview.");
    }
  };

  // ---------- wire up ----------
  form.addEventListener("submit", (e) => { e.preventDefault(); addFromText(input.value); });
  input.addEventListener("paste", () => {
    // Auto-add when a single clean link is pasted into an empty box.
    if (input.value.trim()) return;
    setTimeout(() => { if (parseLink(input.value).ok) addFromText(input.value); }, 0);
  });

  colsGroup.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-cols]");
    if (!b) return;
    cols = b.dataset.cols;
    render();
  });
  colsGroup.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    const i = COL_OPTIONS.indexOf(cols) + (e.key === "ArrowRight" ? 1 : -1);
    if (i < 0 || i >= COL_OPTIONS.length) return;
    cols = COL_OPTIONS[i];
    render();
    colsGroup.querySelector(`[data-cols="${cols}"]`).focus();
  });

  $("#play-all").onclick = () => eachPlayer(control.play);
  $("#pause-all").onclick = () => eachPlayer(control.pause);
  $("#mute-all").onclick = () => eachPlayer(control.mute);
  $("#unmute-all").onclick = () => eachPlayer(control.unmute);
  $("#clear-all").onclick = () => {
    if (!items.length || !confirm(`Remove all ${items.length} video(s) from the grid? Saved setups are kept.`)) return;
    items = [];
    render();
  };
  $("#setups-btn").onclick = () => { renderSetups(); dialog.showModal(); };
  $("#demo-btn").onclick = () => addFromText(SAMPLE_IDS.join(" "));

  // ---------- boot ----------
  if (location.protocol === "file:") {
    showMessage("error", "You opened this page as a local file. YouTube may refuse to play embeds without a web origin — run it from a local server instead (see README: <code>python3 -m http.server</code>).", { sticky: true });
  }

  const saved = sanitizeSetup(safeGet(STORE_KEY, null));
  if (saved) {
    cols = saved.cols;
    items = saved.items.map((v) => ({ ...v, uid: newUid() }));
  }
  // Allow sharing a grid via ?v=id1,id2 (no account needed)
  const qs = new URLSearchParams(location.search).get("v");
  if (qs) {
    for (const id of qs.split(",")) if (ID_RE.test(id) && !items.some((i) => i.id === id)) items.push({ uid: newUid(), platform: "youtube", kind: "video", id, start: 0, title: "" });
  }
  // ...and Twitch channels via ?twitch=name1,name2
  const tq = new URLSearchParams(location.search).get("twitch");
  if (tq) {
    for (const raw of tq.split(",")) {
      const id = raw.toLowerCase();
      if (TW_CHANNEL_RE.test(id) && !items.some((i) => i.platform === "twitch" && i.id === id)) items.push({ uid: newUid(), platform: "twitch", kind: "channel", id, start: 0, title: "" });
    }
  }
  render();
})();
