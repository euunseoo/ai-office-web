/* AI 비서실 대시보드
 * - Google 로그인(GIS) → 세션 토큰은 sessionStorage 에만 보관
 * - 탭 1: 비서실 지시 (대상 선택 → 1회 질문, 25초 폴링, 화면에 띄우면 ack)
 * - 탭 2: 에이전트 채팅방 (28초마다 피드 동기화, AI 말풍선, 자동 회의)
 * - 받는 사람: 메타 뮤즈(agent-room)·피클(pickle)·큐(cue)·키링(kirin)·부이(vooy)
 */
(function () {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = String(CFG.RELAY_URL || "").trim().replace(/\/+$/, "");
  const CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();

  const SESSION_KEY = "ai_office_session";
  const MODE_KEY = "ai_office_mode";
  const TURNS_KEY = "ai_office_meeting_turns";
  const TARGET_KEY = "ai_office_target";
  const POLL_OFFICE_MS = 25000;
  const POLL_ROOM_MS = 28000;
  const TURN_CHOICES = [4, 6, 8];

  const PERSONA = {
    pickle: { name: "피클", emoji: "🥒", cls: "pickle" },
    "agent-room": { name: "메타 뮤즈", emoji: "🎧", cls: "muse" },
    cue: { name: "큐", emoji: "🎬", cls: "cue" },
    kirin: { name: "키링", emoji: "🔑", cls: "kirin" },
    vooy: { name: "부이", emoji: "⛵", cls: "vooy" },
    web: { name: "나", emoji: "🙂", cls: "me" },
  };

  // 받는 사람으로 고를 수 있는 source (릴레이 /api/muse-chat/send 의 source 값)
  const TARGETS = ["agent-room", "pickle", "cue", "kirin", "vooy"];

  const state = {
    session: null,
    tab: "office",
    officeTarget: "agent-room",
    roomTarget: "agent-room",
    mode: "single",
    turns: 4,
    feed: [],
    clearedAt: null,
    acked: new Set(),
    visibleIds: new Set(),
    pollTimer: null,
    busy: false,
    refreshing: false,
    started: false,
  };

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  class AuthExpired extends Error {}

  // ── 유틸 ────────────────────────────────────────────────
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function stripHeader(text) {
    return String(text || "")
      .replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/, "")
      .trim();
  }

  function personaOf(source) {
    return PERSONA[source] || PERSONA["agent-room"];
  }

  function otherName(source) {
    // 회의 배지·대기 문구에 쓰는 이름. 피클만 "피클AI" 로 부른다.
    return personaOf(source).name + (source === "pickle" ? "AI" : "");
  }

  function fmtTime(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
    } catch (_) {
      return "";
    }
  }

  let toastTimer = null;
  function showToast(message) {
    const toast = $("toast");
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 3800);
  }

  // ── 세션 ────────────────────────────────────────────────
  function loadSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (!saved || !saved.token) return null;
      if (!saved.expires_at || saved.expires_at * 1000 < Date.now()) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return saved;
    } catch (_) {
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function logout(message) {
    sessionStorage.removeItem(SESSION_KEY);
    state.session = null;
    state.feed = [];
    state.acked = new Set();
    stopPolling();
    showView("login");
    if (message) setLoginNote(message);
    try {
      if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    } catch (_) {
      /* noop */
    }
  }

  function setLoginNote(message) {
    $("login-note").textContent = message || "";
  }

  function showView(view) {
    const isApp = view === "app";
    $("app-view").hidden = !isApp;
    $("login-view").hidden = isApp;
    if (!isApp) {
      setLoginNote("");
      initLogin().catch(() => {});
    }
  }

  // ── API ─────────────────────────────────────────────────
  async function api(path, options) {
    const opts = options || {};
    if (!RELAY_URL) throw new Error("RELAY_URL 이 아직 설정되지 않았어요 (config.js).");
    const headers = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.auth !== false) {
      if (!state.session || !state.session.token) throw new AuthExpired("로그인이 필요해요.");
      headers.Authorization = "Bearer " + state.session.token;
    }
    let response;
    try {
      response = await fetch(RELAY_URL + path, {
        method: opts.method || "GET",
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: "no-store",
      });
    } catch (_) {
      throw new Error("서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
    }
    if (response.status === 401) {
      logout("세션이 만료됐어요. 다시 로그인해 주세요.");
      throw new AuthExpired("session expired");
    }
    let data = {};
    try {
      data = await response.json();
    } catch (_) {
      data = {};
    }
    if (!response.ok) {
      const detail = data && data.detail;
      const message = Array.isArray(detail)
        ? "입력값을 확인해 주세요."
        : typeof detail === "string"
          ? detail
          : "요청에 실패했어요 (" + response.status + ")";
      if (response.status === 429) {
        showToast("요청이 너무 잦아요. 잠시 뒤 다시 시도해 주세요.");
      }
      throw new Error(message);
    }
    return data;
  }

  // ── Google 로그인 ───────────────────────────────────────
  let gisPromise = null;
  function loadGis() {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
    if (gisPromise) return gisPromise;
    gisPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Google 로그인 스크립트를 불러오지 못했어요."));
      document.head.appendChild(script);
    });
    return gisPromise;
  }

  function makeNonce() {
    const bytes = new Uint8Array(16);
    if (window.crypto && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function startGoogleRedirectLogin() {
    const redirectUri = window.location.origin + window.location.pathname;
    const nonce = makeNonce();
    try {
      sessionStorage.setItem("ai_office_oauth_nonce", nonce);
    } catch (_) {
      /* noop */
    }
    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "id_token",
      scope: "openid email profile",
      prompt: "select_account",
      nonce,
    });
    window.location.href = "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString();
  }

  function consumeHashToken() {
    const hash = window.location.hash || "";
    if (!hash || hash.length < 2) return null;
    const params = new URLSearchParams(hash.slice(1));
    const idToken = params.get("id_token");
    const error = params.get("error");
    if (!idToken && !error) return null;
    try {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    } catch (_) {
      /* noop */
    }
    return { idToken, error };
  }

  async function initLogin() {
    if (!RELAY_URL) {
      setLoginNote("RELAY_URL 이 아직 설정되지 않았어요. config.js 에 Render 주소를 넣어 주세요.");
      return;
    }
    if (!CLIENT_ID) {
      setLoginNote("GOOGLE_CLIENT_ID 가 아직 설정되지 않았어요. config.js 를 채워 주세요.");
      return;
    }
    const slot = $("gsi-button");
    slot.innerHTML = "";
    const btn = el("button", "primary", "Google 계정으로 로그인");
    btn.type = "button";
    btn.style.width = "260px";
    btn.style.margin = "0 auto";
    btn.addEventListener("click", startGoogleRedirectLogin);
    slot.appendChild(btn);
    setLoginNote("");
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    setLoginNote("확인 중이에요…");
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        body: { id_token: response.credential },
        auth: false,
      });
      saveSession({
        token: data.session_token,
        email: data.email,
        expires_at: data.expires_at,
      });
      enterApp();
    } catch (error) {
      setLoginNote(error.message);
    }
  }

  function enterApp() {
    showView("app");
    $("user-email").textContent = state.session && state.session.email ? state.session.email : "";
    refresh().catch(() => {});
    startPolling();
  }

  // ── 폴링 ────────────────────────────────────────────────
  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    const interval = state.tab === "office" ? POLL_OFFICE_MS : POLL_ROOM_MS;
    state.pollTimer = setInterval(() => {
      refresh().catch((error) => {
        if (!(error instanceof AuthExpired)) console.warn(error);
      });
    }, interval);
  }

  async function refresh() {
    if (!state.session || state.refreshing) return;
    state.refreshing = true;
    try {
      const data = await api("/api/agent-chat/feed?limit=200");
      state.feed = Array.isArray(data.items) ? data.items : [];
      updatePendingPill(typeof data.pending_count === "number" ? data.pending_count : 0);
      state.visibleIds = new Set();
      renderOffice();
      renderRoom();
      await ackVisible();
    } finally {
      state.refreshing = false;
    }
  }

  function updatePendingPill(count) {
    const pill = $("pending-pill");
    const waiting = state.feed.some((item) => item.status === "pending");
    pill.hidden = !(waiting || count > 0);
    $("pending-count").textContent = String(count || 0);
  }

  async function ackVisible() {
    if (!state.visibleIds.size) return;
    const ids = [];
    for (const item of state.feed) {
      if (!state.visibleIds.has(item.id)) continue;
      if (item.acked) continue;
      if (state.acked.has(item.id)) continue;
      ids.push(item.id);
    }
    if (!ids.length) return;
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids } });
      ids.forEach((id) => state.acked.add(id));
    } catch (_) {
      /* 확인 실패는 다음 폴링에서 다시 시도한다 */
    }
  }

  // ── 탭 1: 비서실 지시 ───────────────────────────────────
  function renderOffice() {
    const list = $("office-list");
    list.innerHTML = "";
    const items = state.feed
      .filter((item) => !item.meeting_id)
      .slice()
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

    $("office-empty").hidden = items.length > 0;

    for (const item of items) {
      const persona = personaOf(item.source);
      const card = el("article", "office-item");
      state.visibleIds.add(item.id);

      const head = el("div", "office-head");
      head.appendChild(el("span", "office-target", persona.emoji + " " + persona.name + "에게"));
      head.appendChild(el("span", "office-time", fmtTime(item.created_at)));
      card.appendChild(head);

      card.appendChild(el("div", "office-msg", stripHeader(item.message)));

      if (item.status === "done" && item.reply) {
        card.appendChild(el("div", "office-reply " + persona.cls, item.reply));
        const stateLine = el(
          "div",
          "office-state",
          "답장 " + fmtTime(item.replied_at) + (item.acked ? " · 확인함" : " · 확인 대기")
        );
        card.appendChild(stateLine);
      } else {
        card.appendChild(el("div", "office-state", "답장을 기다리는 중…"));
      }
      list.appendChild(card);
    }
  }

  async function sendOffice() {
    const input = $("office-input");
    const message = input.value.trim();
    if (!message || state.busy) return;
    state.busy = true;
    const button = $("office-send");
    button.disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: { message, source: state.officeTarget, meeting_turns: 1 },
      });
      input.value = "";
      await refresh();
    } catch (error) {
      if (!(error instanceof AuthExpired)) showToast(error.message);
    } finally {
      state.busy = false;
      button.disabled = false;
    }
  }

  // ── 탭 2: 에이전트 채팅방 ────────────────────────────────
  function visibleFeed() {
    const cutoff = state.clearedAt;
    if (!cutoff) return state.feed.slice();
    return state.feed.filter((item) => String(item.created_at || "") > cutoff);
  }

  function addBubble(options) {
    const chat = $("chat");
    const who = options.who; // "me" | "pickle" | "agent-room"
    const persona = personaOf(who);
    const right = who === "web";

    const row = el("div", "msg " + (right ? "right" : "left"));
    const avatar = el("div", "avatar " + persona.cls, persona.emoji);
    avatar.setAttribute("aria-hidden", "true");
    const col = el("div", "msg-col");
    col.appendChild(el("div", "msg-name", persona.name));
    col.appendChild(el("div", "bubble " + persona.cls, options.text));

    const meta = el("div", "meta");
    if (options.turn) meta.appendChild(el("span", "turn-badge", options.turn));
    const time = fmtTime(options.time);
    if (time) meta.appendChild(el("time", "", time));
    col.appendChild(meta);

    row.appendChild(avatar);
    row.appendChild(col);
    chat.appendChild(row);
  }

  function addRelayBadge(text) {
    const chat = $("chat");
    chat.appendChild(el("div", "relay-badge", text));
  }

  function renderRoom() {
    const chat = $("chat");
    chat.innerHTML = "";

    const items = visibleFeed();
    const empty = $("chat-empty");
    empty.hidden = items.length > 0;
    empty.textContent =
      state.clearedAt && state.feed.length
        ? "화면을 정리했어요. ‘되돌리기’를 누르면 다시 볼 수 있어요."
        : "아직 대화가 없어요. 아래에 주제를 적어 회의를 시작해 보세요.";

    const meetingsSeen = new Set();
    let waiting = null;

    for (const item of items) {
      state.visibleIds.add(item.id);
      if (item.meeting_id) {
        if (meetingsSeen.has(item.meeting_id)) continue;
        meetingsSeen.add(item.meeting_id);
        const group = items
          .filter((other) => other.meeting_id === item.meeting_id)
          .sort((a, b) => (a.turn_index || 0) - (b.turn_index || 0));
        const max = group[0].max_turns || group.length;
        for (const turn of group) {
          state.visibleIds.add(turn.id);
          const turnLabel = (turn.turn_index || 1) + "/" + max;
          if ((turn.turn_index || 1) === 1) {
            addBubble({
              who: "web",
              text: stripHeader(turn.message),
              turn: turnLabel,
              time: turn.created_at,
            });
          } else {
            addRelayBadge(
              "🤝 회의 " +
                turnLabel +
                " · " +
                otherName(turn.source) +
                "에게 " +
                (turn.status === "done" ? "답변 도착" : "전달 중")
            );
          }
          if (turn.status === "done" && turn.reply) {
            addBubble({
              who: turn.source,
              text: turn.reply,
              turn: turnLabel,
              time: turn.replied_at,
            });
          } else if (turn.status === "pending") {
            waiting = turn;
          }
        }
        continue;
      }

      addBubble({ who: "web", text: item.message, time: item.created_at });
      if (item.status === "done" && item.reply) {
        addBubble({ who: item.source, text: item.reply, time: item.replied_at });
      } else if (item.status === "pending") {
        waiting = item;
      }
    }

    const status = $("chat-status");
    status.hidden = !waiting;
    if (waiting) {
      $("chat-status-text").textContent = otherName(waiting.source) + "의 다음 답변을 기다려요";
    }

    const undo = $("undo-view");
    undo.disabled = !state.clearedAt;
  }

  async function sendChat() {
    const input = $("chat-input");
    const message = input.value.trim();
    if (!message || state.busy) return;
    state.busy = true;
    const button = $("chat-send");
    button.disabled = true;
    try {
      const meeting = state.mode === "meeting";
      const body = meeting
        ? { message, topic: message, meeting_turns: state.turns }
        : { message, meeting_turns: 1, source: state.roomTarget };
      const result = await api("/api/muse-chat/send", { method: "POST", body });
      input.value = "";
      autoGrow(input);
      if (state.clearedAt) {
        state.clearedAt = null; // 새로 보낸 메시지는 보이도록 정리 상태를 푼다
      }
      if (result && result.meeting_turns >= 2) {
        showToast("자동 회의 " + result.meeting_turns + "턴을 시작했어요");
      }
      await refresh();
      window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
    } catch (error) {
      if (!(error instanceof AuthExpired)) showToast(error.message);
    } finally {
      state.busy = false;
      button.disabled = false;
    }
  }

  // ── 화면 상태(모드/턴/대상) ──────────────────────────────
  function readPrefs() {
    try {
      const mode = sessionStorage.getItem(MODE_KEY);
      state.mode = mode === "meeting" ? "meeting" : "single";
      const turns = parseInt(sessionStorage.getItem(TURNS_KEY) || "", 10);
      state.turns = TURN_CHOICES.indexOf(turns) >= 0 ? turns : 4;
      const target = sessionStorage.getItem(TARGET_KEY);
      if (TARGETS.indexOf(target) >= 0) {
        state.officeTarget = target;
        state.roomTarget = target;
      }
    } catch (_) {
      /* 기본값 유지 */
    }
  }

  function applyMode() {
    document.querySelectorAll("#mode-switch .seg").forEach((button) => {
      const active = button.dataset.mode === state.mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    $("turn-pills").hidden = state.mode !== "meeting";
    $("single-target").hidden = state.mode === "meeting";
    document.querySelectorAll("#turn-pills .pill-btn").forEach((button) => {
      const active = parseInt(button.dataset.turns, 10) === state.turns;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    applyTargets();
    updatePlaceholders();
  }

  function applyTargets() {
    document.querySelectorAll("#office-target .seg").forEach((button) => {
      const active = button.dataset.target === state.officeTarget;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    document.querySelectorAll("#single-target .seg").forEach((button) => {
      const active = button.dataset.target === state.roomTarget;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function updatePlaceholders() {
    const targetName = personaOf(state.mode === "meeting" ? "agent-room" : state.roomTarget).name;
    const chatInput = $("chat-input");
    if (state.mode === "meeting") {
      chatInput.placeholder = "회의 주제를 적어 주세요 (" + state.turns + "턴)";
      $("mode-hint").textContent =
        "자동 회의 " + state.turns + "턴 · 메타 뮤즈 → 피클 → 메타 뮤즈 … 순서로 이어져요.";
    } else {
      chatInput.placeholder = targetName + "에게 한 번만 물어보기";
      $("mode-hint").textContent = "한 번만 묻고 답을 받아요.";
    }
    $("office-input").placeholder = personaOf(state.officeTarget).name + "에게 한 번만 지시하기";
  }

  function setTab(tab) {
    state.tab = tab === "room" ? "room" : "office";
    document.querySelectorAll(".tab").forEach((button) => {
      const active = button.dataset.tab === state.tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    });
    $("tab-office").hidden = state.tab !== "office";
    $("tab-room").hidden = state.tab !== "room";
    startPolling();
    refresh().catch(() => {});
  }

  // ── 이벤트 ──────────────────────────────────────────────
  function bindEvents() {
    $("logout-btn").addEventListener("click", () => logout(""));

    document.querySelectorAll(".tab").forEach((button) => {
      button.addEventListener("click", () => setTab(button.dataset.tab));
    });

    document.querySelectorAll("#office-target .seg").forEach((button) => {
      button.addEventListener("click", () => {
        state.officeTarget = button.dataset.target;
        try {
          sessionStorage.setItem(TARGET_KEY, state.officeTarget);
        } catch (_) {
          /* noop */
        }
        applyTargets();
        updatePlaceholders();
      });
    });

    document.querySelectorAll("#single-target .seg").forEach((button) => {
      button.addEventListener("click", () => {
        state.roomTarget = button.dataset.target;
        try {
          sessionStorage.setItem(TARGET_KEY, state.roomTarget);
        } catch (_) {
          /* noop */
        }
        applyTargets();
        updatePlaceholders();
      });
    });

    document.querySelectorAll("#mode-switch .seg").forEach((button) => {
      button.addEventListener("click", () => {
        state.mode = button.dataset.mode === "meeting" ? "meeting" : "single";
        try {
          sessionStorage.setItem(MODE_KEY, state.mode);
        } catch (_) {
          /* noop */
        }
        applyMode();
      });
    });

    document.querySelectorAll("#turn-pills .pill-btn").forEach((button) => {
      button.addEventListener("click", () => {
        const turns = parseInt(button.dataset.turns, 10);
        if (TURN_CHOICES.indexOf(turns) < 0) return;
        state.turns = turns;
        try {
          sessionStorage.setItem(TURNS_KEY, String(turns));
        } catch (_) {
          /* noop */
        }
        applyMode();
      });
    });

    $("office-send").addEventListener("click", sendOffice);
    $("chat-send").addEventListener("click", sendChat);

    $("clear-view").addEventListener("click", () => {
      state.clearedAt = new Date().toISOString();
      renderRoom();
      showToast("화면만 정리했어요. 기록은 서버에 그대로 있어요.");
    });
    $("undo-view").addEventListener("click", () => {
      state.clearedAt = null;
      renderRoom();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    ["office-input", "chat-input"].forEach((id) => {
      const input = $(id);
      input.addEventListener("input", () => autoGrow(input));
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
        const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
        if (coarse) return; // 모바일에서는 줄바꿈
        event.preventDefault();
        if (id === "office-input") sendOffice();
        else sendChat();
      });
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.session) refresh().catch(() => {});
    });
  }

  function autoGrow(input) {
    if (!input) return;
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 132) + "px";
  }

  // ── 시작 ────────────────────────────────────────────────
  function init() {
    if (state.started) return;
    state.started = true;
    bindEvents();
    readPrefs();
    applyMode();

    if (!RELAY_URL || !CLIENT_ID) {
      setLoginNote(
        !RELAY_URL
          ? "RELAY_URL 이 아직 설정되지 않았어요. config.js 를 채워 주세요."
          : "GOOGLE_CLIENT_ID 가 아직 설정되지 않았어요. config.js 를 채워 주세요."
      );
    }

    const hashResult = consumeHashToken();
    if (hashResult) {
      showView("login");
      if (hashResult.error) {
        setLoginNote("Google 로그인에 실패했어요 (" + hashResult.error + "). 다시 시도해 주세요.");
      } else if (hashResult.idToken) {
        onGoogleCredential({ credential: hashResult.idToken });
      }
      return;
    }

    state.session = loadSession();
    if (state.session) {
      $("app-view").hidden = false;
      $("login-view").hidden = true;
      $("user-email").textContent = state.session.email || "";
      refresh()
        .then(() => startPolling())
        .catch((error) => {
          if (!(error instanceof AuthExpired)) showToast(error.message);
        });
    } else {
      showView("login");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
