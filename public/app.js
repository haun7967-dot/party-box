import { renderQrSvg } from './qrcode.js';
import { GAME_GUIDES } from './gameGuides.js';

const GAMES = [
  { id: 'liar', icon: '🤥', name: '라이어 게임', sub: '3~16인 · 일반/바보 · 기본팩/직접출제' },
  { id: 'spyfall', icon: '🕵️', name: '스파이폴', sub: '3~12인 · 24개 장소 & 직업 · 소거 메모' },
  { id: 'insider', icon: '👁️', name: '인사이더', sub: '4~10인 · 스무고개 + 역산 타이머 색출' },
  { id: 'werewolf', icon: '🐺', name: '원나잇 웨어울프', sub: '3~10인 · 중앙 3장 & 공식 밤 행동 자동' },
  { id: 'avalon', icon: '⚔️', name: '아발론', sub: '5~10인 · 시야 자동 + 5라운드 원정/암살' }
];

const SESSION_KEY = 'partybox_session_v1';
const NAME_KEY = 'partybox_name_v1';
const appEl = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');

let ws = null;
let connected = false;
let state = null;
let homeTab = getRoomCodeFromUrl() ? 'join' : 'create';
let errorMsg = '';
let busy = false;
let pingTimer = null;
let reconnectTimer = null;
let clockTimer = null;
let holdCleanups = [];

// Local UI state
let lobbyConfig = {
  liarMode: 'normal',
  liarWordSource: 'pack', // 'pack' | 'custom'
  liarCategory: '전체',
  liarCustomTopic: '',
  liarCount: 1,
  spyCount: 1,
  avalonPercivalMorgana: true,
  avalonMordred: false,
  avalonOberon: false
};
let crossedLocations = new Set();
let werewolfDraft = { mode: 'player', targetId: '', target1: '', target2: '', centerIdx: 0, center1: 0, center2: 1 };
let avalonDraftTeam = new Set();

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function nativeBridge(payload) {
  if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
    window.ReactNativeWebView.postMessage(JSON.stringify(payload));
    return true;
  }
  return false;
}

function haptic(kind = 'light') {
  if (!nativeBridge({ type: 'haptic', kind })) {
    try { navigator.vibrate?.(kind === 'success' ? [30, 50, 30] : 18); } catch {}
  }
}

function showToast(msg) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  root.innerHTML = `<div class="toast">${esc(msg)}</div>`;
  setTimeout(() => { root.innerHTML = ''; }, 2400);
}

function getRoomCodeFromUrl() {
  const p = new URLSearchParams(window.location.search);
  if (p.get('room')) return p.get('room').trim().toUpperCase();
  const m = window.location.pathname.match(/\/room\/([A-Za-z0-9]+)/i);
  return m ? m[1].toUpperCase() : '';
}

function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
}

function saveSession(s) {
  try {
    if (!s) localStorage.removeItem(SESSION_KEY);
    else localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  } catch {}
}

function sendMsg(payload) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload));
}

function nameOf(id) {
  return state?.players?.find((p) => p.id === id)?.name || '?';
}

function connectSocket(initialPayload) {
  clearTimeout(reconnectTimer);
  clearInterval(pingTimer);
  if (ws) { try { ws.close(); } catch {} ws = null; }

  errorMsg = '';
  busy = true;
  render();

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${proto}//${window.location.host}/ws`);
  ws = socket;

  socket.onopen = () => {
    connected = true;
    socket.send(JSON.stringify(initialPayload));
    pingTimer = setInterval(() => {
      if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'ping' }));
    }, 20000);
  };

  socket.onmessage = (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }

    if (msg.type === 'session') {
      busy = false;
      localStorage.setItem(NAME_KEY, msg.name);
      saveSession({ roomCode: msg.roomCode, playerId: msg.playerId, sessionToken: msg.sessionToken, name: msg.name });
      if (window.location.pathname !== `/room/${msg.roomCode}`) {
        history.replaceState(null, '', `/room/${msg.roomCode}`);
      }
      return;
    }

    if (msg.type === 'game_started') {
      crossedLocations = new Set();
      werewolfDraft = { mode: 'player', targetId: '', target1: '', target2: '', centerIdx: 0, center1: 0, center2: 1 };
      avalonDraftTeam = new Set();
      haptic('success');
      showToast('새 게임이 시작되었습니다!');
      return;
    }

    if (msg.type === 'state') {
      busy = false;
      state = msg;
      render();
      return;
    }

    if (msg.type === 'kicked') {
      saveSession(null);
      state = null;
      errorMsg = msg.message || '방에서 제외되었습니다.';
      try { socket.close(); } catch {}
      render();
      return;
    }

    if (msg.type === 'error') {
      busy = false;
      if (msg.code === 'ROOM_NOT_FOUND') {
        saveSession(null);
        state = null;
        errorMsg = msg.message;
        render();
      } else {
        showToast(msg.message || '오류가 발생했습니다.');
        if (!state) { errorMsg = msg.message; render(); }
      }
    }
  };

  socket.onclose = () => {
    connected = false;
    clearInterval(pingTimer);
    if (state) {
      render();
      const s = loadSession();
      if (s) {
        reconnectTimer = setTimeout(() => {
          connectSocket({ type: 'join_room', roomCode: s.roomCode, name: s.name, sessionToken: s.sessionToken });
        }, 2500);
      }
    } else if (busy) {
      busy = false;
      errorMsg = '서버에 연결할 수 없습니다.';
      render();
    }
  };
}

function clearHoldCleanups() {
  for (const fn of holdCleanups) { try { fn(); } catch {} }
  holdCleanups = [];
}

function bindHoldCard(stageId, btnId, hiddenHtml, revealedHtml) {
  const stage = document.getElementById(stageId);
  const btn = document.getElementById(btnId);
  if (!stage || !btn) return;
  let timer = null;
  let open = false;

  const hide = () => {
    clearTimeout(timer);
    timer = null;
    btn.classList.remove('holding');
    if (open) {
      open = false;
      stage.classList.remove('revealed');
      stage.innerHTML = hiddenHtml;
    }
  };

  const reveal = () => {
    open = true;
    stage.classList.add('revealed');
    stage.innerHTML = revealedHtml;
    haptic('light');
  };

  const start = (e) => {
    if (e.type === 'pointerdown' && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
    if (timer || open) return;
    btn.classList.add('holding');
    timer = setTimeout(() => { timer = null; reveal(); }, 160);
  };

  const noCtx = (e) => e.preventDefault();
  for (const el of [btn, stage]) {
    el.addEventListener('pointerdown', start);
    el.addEventListener('pointerup', hide);
    el.addEventListener('pointercancel', hide);
    el.addEventListener('contextmenu', noCtx);
  }
  window.addEventListener('blur', hide);
  holdCleanups.push(() => { clearTimeout(timer); window.removeEventListener('blur', hide); });
}

function startClockLoop() {
  clearInterval(clockTimer);
  const update = () => {
    const el = document.getElementById('live-clock');
    if (!el) return;
    const endsAt = Number(el.dataset.endsAt || 0);
    if (!endsAt) return;
    const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    const m = Math.floor(left / 60);
    const s = left % 60;
    el.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    el.classList.toggle('urgent', left <= 30);
  };
  update();
  clockTimer = setInterval(update, 500);
}

function openGuideModal(gameId) {
  const g = GAME_GUIDES[gameId];
  if (!g) return;
  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-bg>
      <div class="modal-sheet">
        <div class="sec-head" style="margin-bottom:8px;">
          <strong style="font-size:1.08rem; color:var(--gold);">${g.icon} ${esc(g.title)} 규칙</strong>
          <button class="icon-btn" data-close-btn type="button">닫기</button>
        </div>
        <div style="margin-bottom:10px;">
          <span class="pill gold">${esc(g.players)}</span>
        </div>
        <p style="margin:0 0 12px; font-size:0.88rem; color:var(--text);">${esc(g.shortSummary)}</p>

        <div style="font-size:0.8rem; font-weight:800; color:var(--purple-bright); margin-bottom:6px;">📌 진행 순서</div>
        <ol style="margin:0 0 14px; padding-left:18px; font-size:0.84rem; color:var(--text-muted); display:grid; gap:6px;">
          ${g.steps.map((st) => `<li>${esc(st)}</li>`).join('')}
        </ol>

        <div style="font-size:0.8rem; font-weight:800; color:var(--purple-bright); margin-bottom:6px;">💡 핵심 규칙 & 팁</div>
        <div style="display:grid; gap:6px; margin-bottom:14px;">
          ${g.modes.map((m) => `<div style="padding:9px 11px; border-radius:11px; background:rgba(0,0,0,0.3); font-size:0.81rem; color:var(--text-muted);">${esc(m)}</div>`).join('')}
        </div>

        <button class="btn btn-primary btn-sm" data-close-btn type="button">이해했어요!</button>
      </div>
    </div>
  `;
  const close = () => { modalRoot.innerHTML = ''; };
  modalRoot.querySelector('[data-close-bg]')?.addEventListener('click', (e) => { if (e.target.hasAttribute('data-close-bg')) close(); });
  modalRoot.querySelectorAll('[data-close-btn]').forEach((b) => b.addEventListener('click', close));
}

function openInviteModal() {
  const url = `${window.location.origin}/room/${state.roomCode}`;
  const qr = renderQrSvg(url, { darkColor: '#17102a', lightColor: '#fffaf0' });
  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-close-bg>
      <div class="modal-sheet">
        <div class="sec-head">
          <strong style="font-size:1.05rem; color:var(--purple-bright);">🎭 방 초대 (#${esc(state.roomCode)})</strong>
          <button class="icon-btn" data-close-btn type="button">닫기</button>
        </div>
        <p class="helper" style="text-align:center;">
          단톡방에 링크를 공유하거나 옆 사람이 QR을 찍으면 앱 설치 없이 바로 입장합니다!
        </p>
        <div class="qr-box">${qr}</div>
        <div class="btn-row">
          <button class="btn btn-secondary btn-sm" id="btn-copy-url" type="button">🔗 링크 복사</button>
          <button class="btn btn-primary btn-sm" id="btn-share-url" type="button">💬 카톡 공유</button>
        </div>
      </div>
    </div>
  `;
  const close = () => { modalRoot.innerHTML = ''; };
  modalRoot.querySelector('[data-close-bg]')?.addEventListener('click', (e) => { if (e.target.hasAttribute('data-close-bg')) close(); });
  modalRoot.querySelector('[data-close-btn]')?.addEventListener('click', close);

  document.getElementById('btn-copy-url')?.addEventListener('click', async () => {
    if (nativeBridge({ type: 'copy', text: url })) {
      showToast('초대 링크를 복사했습니다!');
      return;
    }
    try { await navigator.clipboard.writeText(url); showToast('초대 링크를 복사했습니다!'); } catch {}
  });
  document.getElementById('btn-share-url')?.addEventListener('click', async () => {
    const shareMsg = `🎭 [PartyBox 파티게임 방 열림 - #${state.roomCode}]\n라이어·스파이폴·인사이더·원나잇·아발론!\n앱 설치 없이 아래 링크 눌러 입장하세요!\n${url}`;
    if (nativeBridge({ type: 'share', message: shareMsg, url })) return;
    if (navigator.share) {
      try { await navigator.share({ title: `PartyBox #${state.roomCode}`, text: shareMsg, url }); } catch {}
    } else {
      try { await navigator.clipboard.writeText(shareMsg); showToast('초대 메시지를 복사했습니다!'); } catch {}
    }
  });
}

/* =========================
   1. HOME SCREEN
   ========================= */
function renderHome() {
  const urlCode = getRoomCodeFromUrl();
  const savedName = localStorage.getItem(NAME_KEY) || '';
  appEl.innerHTML = `
    <div class="hero">
      <div class="hero-badge">🎭</div>
      <h1>PartyBox</h1>
      <p>라이어 게임 · 스파이폴 · 인사이더 · 원나잇 웨어울프 · 아발론<br/>방 1개로 5종 파티 게임을 얼굴 보고 즐기세요!</p>
    </div>

    <div class="segmented">
      <button class="seg-btn ${homeTab === 'create' ? 'active' : ''}" id="tab-create" type="button">🚀 새 방 만들기</button>
      <button class="seg-btn ${homeTab === 'join' ? 'active' : ''}" id="tab-join" type="button">🚪 코드로 입장</button>
    </div>

    <div class="card">
      ${errorMsg ? `<div class="error-box">${esc(errorMsg)}</div>` : ''}
      <form id="home-form">
        ${homeTab === 'join' ? `
          <label class="label" for="inp-code">방 코드</label>
          <input id="inp-code" class="input code-input" maxlength="6" placeholder="예: P7K2" value="${esc(urlCode)}" required />
        ` : ''}
        <label class="label" for="inp-name">내 닉네임</label>
        <input id="inp-name" class="input" maxlength="14" placeholder="예: 민수" value="${esc(savedName)}" autocomplete="off" required />
        <button class="btn btn-primary" type="submit" ${busy ? 'disabled' : ''}>
          ${busy ? '연결 중...' : homeTab === 'create' ? '🚀 파티 방 만들기' : '🚪 방 입장하기'}
        </button>
      </form>
    </div>

    <div class="card">
      <div class="sec-head"><span class="sec-title">📖 수록 게임 5종 안내 (터치해 규칙 보기)</span></div>
      <div class="chips">
        ${GAMES.map((g) => `<button class="chip" data-open-guide="${g.id}" type="button">${g.icon} ${g.name}</button>`).join('')}
      </div>
    </div>
  `;
  document.getElementById('tab-create')?.addEventListener('click', () => { homeTab = 'create'; errorMsg = ''; render(); });
  document.getElementById('tab-join')?.addEventListener('click', () => { homeTab = 'join'; errorMsg = ''; render(); });
  document.getElementById('home-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('inp-name').value.trim();
    if (!name) return;
    if (homeTab === 'create') connectSocket({ type: 'create_room', name });
    else {
      const code = document.getElementById('inp-code').value.trim().toUpperCase();
      if (!code) return;
      connectSocket({ type: 'join_room', roomCode: code, name });
    }
  });
  appEl.querySelectorAll('[data-open-guide]').forEach((b) => {
    b.addEventListener('click', () => openGuideModal(b.dataset.openGuide));
  });
}

function renderTopbar(titleText, guideGameId = null) {
  const me = state.players.find((p) => p.id === state.youId);
  return `
    <header class="topbar">
      <div class="brand">${titleText}</div>
      <div class="top-actions">
        <span class="pill ${connected ? 'live' : 'warn'}">${connected ? '●' : '!'}</span>
        ${guideGameId ? `<button class="icon-btn" id="btn-top-guide" data-guide-id="${guideGameId}" type="button">📖 규칙</button>` : ''}
        ${state.game && me?.isHost ? `<button class="icon-btn" id="btn-to-lobby" type="button">로비</button>` : ''}
        <button class="icon-btn" id="btn-invite" type="button">초대</button>
        ${!state.game ? `<button class="icon-btn" id="btn-leave" type="button">나가기</button>` : ''}
      </div>
    </header>
  `;
}

function bindTopbarEvents() {
  document.getElementById('btn-invite')?.addEventListener('click', openInviteModal);
  document.getElementById('btn-to-lobby')?.addEventListener('click', () => sendMsg({ type: 'back_to_lobby' }));
  document.getElementById('btn-top-guide')?.addEventListener('click', (e) => {
    openGuideModal(e.currentTarget.dataset.guideId);
  });
  document.getElementById('btn-leave')?.addEventListener('click', () => {
    saveSession(null);
    state = null;
    try { ws?.close(); } catch {}
    history.replaceState(null, '', '/');
    render();
  });
}

/* =========================
   2. LOBBY (GAME SELECTOR)
   ========================= */
function renderLobby() {
  const me = state.players.find((p) => p.id === state.youId);
  const isHost = Boolean(me?.isHost);
  const sel = state.selectedGame || 'liar';
  const count = state.players.length;
  const selGuide = GAME_GUIDES[sel];

  let optionsHtml = '';
  if (isHost) {
    if (sel === 'liar') {
      optionsHtml = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🤥 라이어 게임 옵션</span></div>

          <span class="label">게임 모드</span>
          <div class="chips" style="margin-bottom:12px;">
            <button class="chip ${lobbyConfig.liarMode === 'normal' ? 'active' : ''}" data-liar-mode="normal" type="button">일반 모드</button>
            <button class="chip ${lobbyConfig.liarMode === 'fool' ? 'active' : ''}" data-liar-mode="fool" type="button">바보 모드 (제시어 2개)</button>
          </div>

          <span class="label">제시어 출제 방식</span>
          <div class="chips" style="margin-bottom:12px;">
            <button class="chip ${lobbyConfig.liarWordSource === 'pack' ? 'active' : ''}" data-liar-src="pack" type="button">📚 기본 단어 팩</button>
            <button class="chip ${lobbyConfig.liarWordSource === 'custom' ? 'active' : ''}" data-liar-src="custom" type="button">✍️ 참여자 직접 출제</button>
          </div>

          ${lobbyConfig.liarWordSource === 'pack' ? `
            <span class="label">주제 선택</span>
            <div class="chips">
              ${['전체', ...state.liarCategories].map((c) => `
                <button class="chip ${lobbyConfig.liarCategory === c ? 'active' : ''}" data-liar-cat="${c}" type="button">${c}</button>
              `).join('')}
            </div>
          ` : `
            <label class="label" for="inp-custom-topic">직접 출제 주제 (선택 · 예: 우리끼리, 야식, 연예인)</label>
            <input id="inp-custom-topic" class="input" maxlength="20" placeholder="비워두면 '직접 출제'" value="${esc(lobbyConfig.liarCustomTopic)}" style="margin-bottom:6px;" />
            <p class="helper">
              ${lobbyConfig.liarMode === 'fool'
                ? '바보 모드: 참여자들이 각자 제시어를 입력하면, 그중 서로 다른 2개를 랜덤으로 뽑아 시민과 바보 라이어에게 각각 나눠줍니다!'
                : '일반 모드: 참여자들이 각자 제시어를 입력하면, 그중 1개를 랜덤으로 뽑아 시민들에게 나눠줍니다!'
              }
            </p>
          `}
        </div>
      `;
    } else if (sel === 'spyfall') {
      optionsHtml = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🕵️ 스파이폴 옵션</span></div>
          <span class="label">스파이 인원</span>
          <div class="chips">
            <button class="chip ${lobbyConfig.spyCount === 1 ? 'active' : ''}" data-spy-cnt="1" type="button">스파이 1명</button>
            <button class="chip ${lobbyConfig.spyCount === 2 ? 'active' : ''}" data-spy-cnt="2" type="button" ${count < 8 ? 'disabled' : ''}>스파이 2명 (8인+)</button>
          </div>
        </div>
      `;
    } else if (sel === 'werewolf') {
      const deckNames = state.recommendedWerewolfDeck.map((r) => `${state.werewolfRoleMeta[r].emoji}${state.werewolfRoleMeta[r].name}`);
      optionsHtml = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🐺 원나잇 웨어울프 구성 (${count}인 + 중앙 3장)</span></div>
          <div class="chips">${deckNames.map((n) => `<span class="pill">${n}</span>`).join('')}</div>
          <p class="helper">인원수에 맞춰 공식 추천 역할(총 ${count + 3}장)이 자동 배정됩니다.</p>
        </div>
      `;
    } else if (sel === 'avalon') {
      optionsHtml = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">⚔️ 아발론 특수 역할 (5~10인)</span></div>
          <div class="chips">
            <button class="chip ${lobbyConfig.avalonPercivalMorgana ? 'active' : ''}" id="tog-pm" type="button">🛡️ 퍼시벌 + 🔮 모르가나</button>
            <button class="chip ${lobbyConfig.avalonMordred ? 'active' : ''}" id="tog-mordred" type="button">👑 모드레드 (7인+)</button>
            <button class="chip ${lobbyConfig.avalonOberon ? 'active' : ''}" id="tog-oberon" type="button">👻 오베론 (7인+)</button>
          </div>
          <p class="helper">멀린과 암살자는 기본 포함됩니다. (현재 ${count}명)</p>
        </div>
      `;
    }
  }

  appEl.innerHTML = `
    ${renderTopbar(`🎭 방 #${esc(state.roomCode)}`, sel)}

    <div class="card">
      <div class="sec-head">
        <span class="sec-title">참가자 (${count}명)</span>
        <button class="icon-btn" id="btn-invite-inline" type="button">💬 초대 링크/QR</button>
      </div>
      <div class="chips">
        ${state.players.map((p) => `
          <span class="chip ${p.id === state.youId ? 'me' : ''}" style="${p.connected ? '' : 'opacity:0.45;'}">
            ${p.isHost ? '👑 ' : ''}${esc(p.name)}${p.id === state.youId ? ' (나)' : ''}
            ${isHost && !p.isHost ? `<span data-kick="${p.id}" style="margin-left:5px; color:#fca5a5; cursor:pointer;">×</span>` : ''}
          </span>
        `).join('')}
      </div>
    </div>

    <div class="card">
      <div class="sec-head">
        <span class="sec-title">${isHost ? '플레이할 게임 선택' : '방장이 선택한 게임'}</span>
      </div>
      <div class="game-grid">
        ${GAMES.map((g) => `
          <button class="game-tile ${sel === g.id ? 'active' : ''}" type="button" ${isHost ? `data-pick-game="${g.id}"` : 'disabled'}>
            <div class="game-tile-left">
              <span class="game-ico">${g.icon}</span>
              <div>
                <span class="game-name">${g.name}</span>
                <span class="game-sub">${g.sub}</span>
              </div>
            </div>
            ${sel === g.id ? '<span class="pill gold">선택됨</span>' : ''}
          </button>
        `).join('')}
      </div>
    </div>

    ${selGuide ? `
      <div class="card">
        <div class="sec-head">
          <span class="sec-title">📖 ${selGuide.icon} ${esc(selGuide.title)} 설명</span>
          <span class="pill">${esc(selGuide.players)}</span>
        </div>
        <p class="helper" style="font-size:0.84rem; color:var(--text); margin-bottom:10px;">${esc(selGuide.shortSummary)}</p>
        <button class="btn btn-secondary btn-sm" id="btn-open-sel-guide" type="button">📖 자세한 게임 방법 & 역할 보기</button>
      </div>
    ` : ''}

    ${optionsHtml}

    <div style="margin-top:14px;">
      ${isHost
        ? `<button class="btn btn-primary" id="btn-start-game" type="button">🎮 ${GAMES.find((x) => x.id === sel)?.name} 시작하기</button>`
        : `<div class="card" style="text-align:center;"><p class="helper" style="margin:0; font-size:0.88rem;">방장이 게임을 시작할 때까지 잠시 기다려주세요...</p></div>`
      }
    </div>
  `;

  bindTopbarEvents();
  document.getElementById('btn-invite-inline')?.addEventListener('click', openInviteModal);
  document.getElementById('btn-open-sel-guide')?.addEventListener('click', () => openGuideModal(sel));

  appEl.querySelectorAll('[data-kick]').forEach((el) => {
    el.addEventListener('click', (e) => { e.stopPropagation(); sendMsg({ type: 'kick_player', playerId: el.dataset.kick }); });
  });
  appEl.querySelectorAll('[data-pick-game]').forEach((btn) => {
    btn.addEventListener('click', () => sendMsg({ type: 'select_game', gameType: btn.dataset.pickGame }));
  });
  appEl.querySelectorAll('[data-liar-mode]').forEach((b) => {
    b.addEventListener('click', () => { lobbyConfig.liarMode = b.dataset.liarMode; render(); });
  });
  appEl.querySelectorAll('[data-liar-src]').forEach((b) => {
    b.addEventListener('click', () => { lobbyConfig.liarWordSource = b.dataset.liarSrc; render(); });
  });
  appEl.querySelectorAll('[data-liar-cat]').forEach((b) => {
    b.addEventListener('click', () => { lobbyConfig.liarCategory = b.dataset.liarCat; render(); });
  });
  document.getElementById('inp-custom-topic')?.addEventListener('input', (e) => {
    lobbyConfig.liarCustomTopic = e.target.value;
  });
  appEl.querySelectorAll('[data-spy-cnt]').forEach((b) => {
    b.addEventListener('click', () => { lobbyConfig.spyCount = Number(b.dataset.spyCnt); render(); });
  });
  document.getElementById('tog-pm')?.addEventListener('click', () => { lobbyConfig.avalonPercivalMorgana = !lobbyConfig.avalonPercivalMorgana; render(); });
  document.getElementById('tog-mordred')?.addEventListener('click', () => { lobbyConfig.avalonMordred = !lobbyConfig.avalonMordred; render(); });
  document.getElementById('tog-oberon')?.addEventListener('click', () => { lobbyConfig.avalonOberon = !lobbyConfig.avalonOberon; render(); });

  document.getElementById('btn-start-game')?.addEventListener('click', () => {
    let config = {};
    if (sel === 'liar') {
      config = {
        mode: lobbyConfig.liarMode,
        wordSource: lobbyConfig.liarWordSource,
        category: lobbyConfig.liarCategory === '전체' ? null : lobbyConfig.liarCategory,
        customTopic: lobbyConfig.liarCustomTopic,
        liarCount: lobbyConfig.liarCount
      };
    } else if (sel === 'spyfall') {
      config = { spyCount: lobbyConfig.spyCount };
    } else if (sel === 'avalon') {
      config = {
        percivalMorgana: lobbyConfig.avalonPercivalMorgana,
        mordred: lobbyConfig.avalonMordred,
        oberon: lobbyConfig.avalonOberon
      };
    }
    sendMsg({ type: 'start_game', gameType: sel, config });
  });
}

/* =========================
   3. LIAR GAME VIEW
   ========================= */
function renderLiar(g) {
  const me = state.players.find((p) => p.id === state.youId);
  const isHost = Boolean(me?.isHost);

  // Custom Word Submission Phase
  if (g.phase === 'submit_words') {
    const needDistinct = g.mode === 'fool' ? 2 : 1;
    const canHostStart = g.distinctWordCount >= needDistinct;

    appEl.innerHTML = `
      ${renderTopbar(`✍️ 제시어 출제 · ${esc(g.category)}`, 'liar')}

      <div class="card">
        <div class="sec-head">
          <span class="sec-title">${g.mode === 'fool' ? '🤡 바보 모드 직접 출제' : '🤥 일반 모드 직접 출제'}</span>
          <span class="pill gold">주제: ${esc(g.category)}</span>
        </div>
        <p class="helper" style="font-size:0.84rem; color:var(--text); margin-bottom:12px;">
          ${g.mode === 'fool'
            ? '각자 제시어를 비밀로 입력하세요! 모인 제시어 중 <strong>서로 다른 2개</strong>를 뽑아 시민과 바보 라이어에게 각각 나눠줍니다.'
            : '각자 제시어를 비밀로 입력하세요! 모인 제시어 중 <strong>1개</strong>를 무작위로 뽑아 게임을 시작합니다.'
          }
        </p>

        <form id="custom-word-form">
          <label class="label" for="inp-secret-word">내 비밀 제시어 입력 (1인당 최대 3개)</label>
          <div class="btn-row">
            <input id="inp-secret-word" class="input" style="margin:0; flex:2;" maxlength="24" placeholder="예: 민트초코" autocomplete="off" ${g.mySubmittedWords.length >= 3 ? 'disabled' : ''} />
            <button class="btn btn-primary" style="flex:1;" type="submit" ${g.mySubmittedWords.length >= 3 ? 'disabled' : ''}>제출</button>
          </div>
        </form>

        ${g.mySubmittedWords.length ? `
          <div style="margin-top:10px;">
            <span class="label">내가 제출한 단어 (다른 사람에게는 비공개)</span>
            <div class="chips">
              ${g.mySubmittedWords.map((w) => `<span class="pill live">✓ ${esc(w)}</span>`).join('')}
            </div>
          </div>
        ` : ''}
      </div>

      <div class="card">
        <div class="sec-head">
          <span class="sec-title">제출 현황 (${g.submittedPlayerIds.length}/${state.players.length}명)</span>
          <span class="pill ${canHostStart ? 'live' : 'warn'}">서로 다른 단어 ${g.distinctWordCount}개</span>
        </div>
        <div class="chips" style="margin-bottom:12px;">
          ${state.players.map((p) => {
            const done = g.submittedPlayerIds.includes(p.id);
            return `<span class="chip ${done ? 'done' : ''}">${done ? '✓ ' : '⏳ '}${esc(p.name)}</span>`;
          }).join('')}
        </div>
        <p class="helper" style="margin-bottom:10px;">
          전원이 1개 이상 제출하면 자동으로 제시어가 추첨되어 게임이 시작됩니다!
          ${g.mode === 'fool' && g.distinctWordCount < 2 ? '<br/><strong style="color:#fca5a5;">바보 모드는 서로 다른 단어가 최소 2개 필요합니다.</strong>' : ''}
        </p>
        ${isHost ? `
          <button class="btn btn-gold" id="btn-start-custom-now" type="button" ${canHostStart ? '' : 'disabled'}>
            🎲 모인 제시어(${g.distinctWordCount}개)로 바로 추첨 시작
          </button>
        ` : ''}
      </div>
    `;
    bindTopbarEvents();
    document.getElementById('custom-word-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('inp-secret-word');
      const word = inp.value.trim();
      if (!word) return;
      haptic('light');
      sendMsg({ type: 'game_action', action: 'submit_custom_word', word });
      inp.value = '';
    });
    document.getElementById('btn-start-custom-now')?.addEventListener('click', () => {
      sendMsg({ type: 'game_action', action: 'start_with_custom_words' });
    });
    return;
  }

  if (g.phase === 'reveal' && g.reveal) {
    const r = g.reveal;
    const isMeLiar = r.liarIds.includes(state.youId);
    appEl.innerHTML = `
      ${renderTopbar('🤥 라이어 게임 결과', 'liar')}
      <div class="reveal-banner">
        <h2>${r.caughtLiar ? '🎉 라이어 지목 성공!' : '🤥 라이어 생존!'}</h2>
        <p>라이어: <strong>${r.liarIds.map(nameOf).join(', ')}</strong></p>
        <p style="margin-top:4px;">시민 제시어: <strong style="color:var(--gold);">${esc(r.citizenWord)}</strong>${r.foolWord ? ` / 라이어 제시어: <strong style="color:#fca5a5;">${esc(r.foolWord)}</strong>` : ''}</p>
      </div>

      ${isMeLiar ? `
        <div class="card">
          <span class="label">🎯 라이어 역전 찬스! 정답 제시어를 외치거나 입력해보세요</span>
          <div class="btn-row">
            <input id="inp-liar-guess" class="input" style="margin:0; flex:2;" placeholder="제시어 입력" value="${esc(r.liarGuess)}" />
            <button class="btn btn-gold" id="btn-liar-guess" style="flex:1;" type="button">제출</button>
          </div>
        </div>
      ` : r.liarGuess ? `<div class="card"><div class="info-row"><span>라이어의 최종 추측</span><strong style="color:var(--gold);">${esc(r.liarGuess)}</strong></div></div>` : ''}

      <div class="card">
        <div class="sec-head"><span class="sec-title">투표 결과</span></div>
        ${state.players.map((p) => `
          <div class="info-row">
            <span>${esc(p.name)} ${r.liarIds.includes(p.id) ? '<span class="pill warn">라이어</span>' : ''}</span>
            <strong>${r.voteCounts[p.id] || 0}표</strong>
          </div>
        `).join('')}
      </div>

      ${isHost ? `<div style="margin-top:12px;" class="btn-row">
        <button class="btn btn-primary" id="btn-replay" type="button">🔄 라이어 한 판 더</button>
        <button class="btn btn-secondary" id="btn-back-lobby2" type="button">다른 게임 고르기</button>
      </div>` : ''}
    `;
    bindTopbarEvents();
    document.getElementById('btn-liar-guess')?.addEventListener('click', () => {
      sendMsg({ type: 'game_action', action: 'liar_guess', guess: document.getElementById('inp-liar-guess').value });
    });
    document.getElementById('btn-replay')?.addEventListener('click', () => {
      sendMsg({
        type: 'start_game',
        gameType: 'liar',
        config: {
          mode: g.mode,
          wordSource: g.wordSource,
          customTopic: g.wordSource === 'custom' ? g.category : ''
        }
      });
    });
    document.getElementById('btn-back-lobby2')?.addEventListener('click', () => sendMsg({ type: 'back_to_lobby' }));
    return;
  }

  const hiddenHtml = `<div style="font-size:2rem; margin-bottom:8px;">🔒</div><div class="secret-role">내 제시어 카드</div><div class="secret-hint">주변 몰래 아래 버튼을 꾹 눌러 확인하세요.</div>`;
  const revealedHtml = `
    <span class="pill gold" style="margin-bottom:6px;">주제: ${esc(g.category)}</span>
    <div class="secret-role">${esc(g.myCard.roleLabel)}</div>
    ${g.myCard.word ? `<div class="secret-word">${esc(g.myCard.word)}</div>` : ''}
    <div class="secret-hint">${esc(g.myCard.hint)}</div>
  `;

  appEl.innerHTML = `
    ${renderTopbar(`🤥 라이어 · ${esc(g.category)}`, 'liar')}
    <div class="timer-bar">
      <div>
        <div style="font-size:0.75rem; color:var(--text-muted);">첫 설명자: <strong style="color:var(--text);">${esc(nameOf(g.firstSpeakerId))}</strong></div>
        <div style="font-size:0.74rem; color:var(--purple-bright);">${g.mode === 'fool' ? '바보 모드' : '일반 모드'}${g.wordSource === 'custom' ? ' (직접 출제)' : ''} · 투표 ${g.votedCount}/${state.players.length}</div>
      </div>
      <div id="live-clock" class="timer-clock" data-ends-at="${g.timerEndsAt}">03:00</div>
    </div>

    <div class="card">
      <div id="sec-stage" class="secret-stage">${hiddenHtml}</div>
      <button id="sec-hold" class="hold-btn" type="button"><div class="fill"></div><span>👆 꾹 눌러서 내 제시어 확인</span></button>
    </div>

    <div class="card">
      <div class="sec-head">
        <span class="sec-title">라이어 지목 투표 (${g.votedCount}/${state.players.length})</span>
        ${g.myVote ? '<span class="pill live">투표 완료</span>' : ''}
      </div>
      <div class="vote-grid">
        ${state.players.map((p) => `
          <button class="vote-btn ${g.myVote === p.id ? 'selected' : ''}" data-vote="${p.id}" type="button">
            <span>${esc(p.name)}</span>
            <span>${g.myVote === p.id ? '✓' : ''}</span>
          </button>
        `).join('')}
      </div>
      ${isHost ? `<button class="btn btn-gold" id="btn-liar-reveal" style="margin-top:12px;" type="button">🏆 투표 마감 · 정체 공개</button>` : ''}
    </div>
  `;
  bindTopbarEvents();
  bindHoldCard('sec-stage', 'sec-hold', hiddenHtml, revealedHtml);
  startClockLoop();
  appEl.querySelectorAll('[data-vote]').forEach((b) => {
    b.addEventListener('click', () => { haptic('light'); sendMsg({ type: 'game_action', action: 'cast_vote', targetId: b.dataset.vote }); });
  });
  document.getElementById('btn-liar-reveal')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'reveal' }));
}

/* =========================
   4. SPYFALL VIEW
   ========================= */
function renderSpyfall(g) {
  const me = state.players.find((p) => p.id === state.youId);
  const isHost = Boolean(me?.isHost);

  if (g.phase === 'reveal' && g.reveal) {
    const r = g.reveal;
    appEl.innerHTML = `
      ${renderTopbar('🕵️ 스파이폴 결과', 'spyfall')}
      <div class="reveal-banner">
        <h2>장소: ${esc(r.location)}</h2>
        <p>스파이: <strong>${r.spyIds.map(nameOf).join(', ')}</strong></p>
        ${r.spyGuessLocation ? `<p style="margin-top:4px;">스파이 선언: <strong>${esc(r.spyGuessLocation)}</strong> → ${r.spyWonByGuess ? '🎯 스파이 승리!' : '❌ 오답! 시민 승리!'}</p>` : ''}
      </div>
      <div class="card">
        <div class="sec-head"><span class="sec-title">플레이어별 직업 & 득표</span></div>
        ${state.players.map((p) => `
          <div class="info-row">
            <span><strong>${esc(p.name)}</strong> (${esc(r.rolesByPlayer[p.id])})</span>
            <span>${r.spyIds.includes(p.id) ? '<span class="pill warn">스파이</span>' : `${r.voteCounts[p.id] || 0}표`}</span>
          </div>
        `).join('')}
      </div>
      ${isHost ? `<div style="margin-top:12px;" class="btn-row">
        <button class="btn btn-primary" id="btn-replay" type="button">🔄 스파이폴 한 판 더</button>
        <button class="btn btn-secondary" id="btn-back-lobby2" type="button">다른 게임</button>
      </div>` : ''}
    `;
    bindTopbarEvents();
    document.getElementById('btn-replay')?.addEventListener('click', () => sendMsg({ type: 'start_game', gameType: 'spyfall' }));
    document.getElementById('btn-back-lobby2')?.addEventListener('click', () => sendMsg({ type: 'back_to_lobby' }));
    return;
  }

  const hiddenHtml = `<div style="font-size:2rem; margin-bottom:8px;">🔒</div><div class="secret-role">내 장소 · 직업 카드</div><div class="secret-hint">꾹 눌러서 확인하세요. 손을 떼면 즉시 가려집니다.</div>`;
  const revealedHtml = g.myCard.isSpy
    ? `<div class="secret-word" style="color:var(--red);">🕵️ 스파이</div><div class="secret-hint">${esc(g.myCard.hint)}</div>`
    : `<span class="pill gold">장소</span><div class="secret-word">${esc(g.myCard.location)}</div><div class="secret-role">직업: ${esc(g.myCard.role)}</div><div class="secret-hint">${esc(g.myCard.hint)}</div>`;

  appEl.innerHTML = `
    ${renderTopbar('🕵️ 스파이폴', 'spyfall')}
    <div class="timer-bar">
      <div>
        <div style="font-size:0.75rem; color:var(--text-muted);">첫 질문자: <strong style="color:var(--text);">${esc(nameOf(g.firstQuestionerId))}</strong></div>
        <div style="font-size:0.74rem; color:var(--purple-bright);">지목 투표 ${g.votedCount}/${state.players.length}</div>
      </div>
      <div id="live-clock" class="timer-clock" data-ends-at="${g.timerEndsAt}">08:00</div>
    </div>

    <div class="card">
      <div id="sec-stage" class="secret-stage">${hiddenHtml}</div>
      <button id="sec-hold" class="hold-btn" type="button"><div class="fill"></div><span>👆 꾹 눌러서 내 장소·직업 확인</span></button>
    </div>

    <div class="card">
      <div class="sec-head">
        <span class="sec-title">🗺️ 장소 체크리스트 (터치해 소거)</span>
        ${g.myCard.isSpy ? '<span class="pill warn">스파이 전용 선언 가능</span>' : ''}
      </div>
      <div class="loc-grid">
        ${g.allLocations.map((loc) => `
          <button class="loc-btn ${crossedLocations.has(loc) ? 'crossed' : ''}" data-loc="${esc(loc)}" type="button">${esc(loc)}</button>
        `).join('')}
      </div>
      ${g.myCard.isSpy ? `
        <div style="margin-top:10px;" class="btn-row">
          <select id="sel-spy-loc" class="input" style="margin:0; flex:2;">
            ${g.allLocations.map((loc) => `<option value="${esc(loc)}">${esc(loc)}</option>`).join('')}
          </select>
          <button class="btn btn-danger" id="btn-spy-declare" style="flex:1.2;" type="button">🎯 장소 선언</button>
        </div>
      ` : ''}
    </div>

    <div class="card">
      <div class="sec-head"><span class="sec-title">스파이 지목 투표</span></div>
      <div class="vote-grid">
        ${state.players.map((p) => `
          <button class="vote-btn ${g.myVote === p.id ? 'selected' : ''}" data-vote="${p.id}" type="button">
            <span>${esc(p.name)}</span><span>${g.myVote === p.id ? '✓' : ''}</span>
          </button>
        `).join('')}
      </div>
      ${isHost ? `<button class="btn btn-gold" id="btn-spy-reveal" style="margin-top:12px;" type="button">🏆 정체 & 장소 공개</button>` : ''}
    </div>
  `;
  bindTopbarEvents();
  bindHoldCard('sec-stage', 'sec-hold', hiddenHtml, revealedHtml);
  startClockLoop();
  appEl.querySelectorAll('[data-loc]').forEach((b) => {
    b.addEventListener('click', () => {
      const loc = b.dataset.loc;
      if (crossedLocations.has(loc)) crossedLocations.delete(loc);
      else crossedLocations.add(loc);
      b.classList.toggle('crossed', crossedLocations.has(loc));
    });
  });
  document.getElementById('btn-spy-declare')?.addEventListener('click', () => {
    const loc = document.getElementById('sel-spy-loc').value;
    sendMsg({ type: 'game_action', action: 'spy_declare', location: loc });
  });
  appEl.querySelectorAll('[data-vote]').forEach((b) => {
    b.addEventListener('click', () => { haptic('light'); sendMsg({ type: 'game_action', action: 'cast_vote', targetId: b.dataset.vote }); });
  });
  document.getElementById('btn-spy-reveal')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'reveal' }));
}

/* =========================
   5. INSIDER VIEW
   ========================= */
function renderInsider(g) {
  const me = state.players.find((p) => p.id === state.youId);
  const canControl = Boolean(me?.isHost || state.youId === g.masterId);

  if (g.phase === 'reveal' && g.reveal) {
    const r = g.reveal;
    appEl.innerHTML = `
      ${renderTopbar('👁️ 인사이더 결과', 'insider')}
      <div class="reveal-banner">
        <h2>${esc(r.winnerText)}</h2>
        <p>정답 단어: <strong style="color:var(--gold);">${esc(r.word)}</strong></p>
        <p style="margin-top:4px;">👑 마스터: <strong>${esc(nameOf(r.masterId))}</strong> · 👁️ 인사이더: <strong style="color:var(--red);">${esc(nameOf(r.insiderId))}</strong></p>
      </div>
      <div class="card">
        <div class="sec-head"><span class="sec-title">인사이더 투표 결과</span></div>
        ${state.players.filter((p) => p.id !== r.masterId).map((p) => `
          <div class="info-row">
            <span>${esc(p.name)} ${p.id === r.insiderId ? '<span class="pill warn">인사이더</span>' : ''}</span>
            <strong>${r.voteCounts[p.id] || 0}표</strong>
          </div>
        `).join('')}
      </div>
      ${me?.isHost ? `<div style="margin-top:12px;" class="btn-row">
        <button class="btn btn-primary" id="btn-replay" type="button">🔄 인사이더 한 판 더</button>
        <button class="btn btn-secondary" id="btn-back-lobby2" type="button">다른 게임</button>
      </div>` : ''}
    `;
    bindTopbarEvents();
    document.getElementById('btn-replay')?.addEventListener('click', () => sendMsg({ type: 'start_game', gameType: 'insider' }));
    document.getElementById('btn-back-lobby2')?.addEventListener('click', () => sendMsg({ type: 'back_to_lobby' }));
    return;
  }

  const hiddenHtml = `<div style="font-size:2rem; margin-bottom:8px;">🔒</div><div class="secret-role">내 역할 · 제시어 카드</div><div class="secret-hint">마스터와 인사이더에게만 정답이 표시됩니다.</div>`;
  const revealedHtml = `
    <div class="secret-role">${esc(g.myCard.roleLabel)}</div>
    ${g.myCard.word ? `<div class="secret-word">${esc(g.myCard.word)}</div>` : '<div style="margin:8px 0; color:var(--text-muted); font-weight:800;">정답 모름 (스무고개로 추리!)</div>'}
    <div class="secret-hint">${esc(g.myCard.hint)}</div>
  `;

  appEl.innerHTML = `
    ${renderTopbar('👁️ 인사이더', 'insider')}
    <div class="timer-bar">
      <div>
        <div style="font-size:0.78rem; color:var(--gold); font-weight:800;">👑 마스터(출제자): ${esc(nameOf(g.masterId))}</div>
        <div style="font-size:0.74rem; color:var(--text-muted);">${g.phase === 'quiz' ? '1단계: 스무고개 정답 맞히기' : '2단계: 인사이더 색출 토론 (모래시계 역산!)'}</div>
      </div>
      <div id="live-clock" class="timer-clock" data-ends-at="${g.timerEndsAt}">05:00</div>
    </div>

    <div class="card">
      <div id="sec-stage" class="secret-stage">${hiddenHtml}</div>
      <button id="sec-hold" class="hold-btn" type="button"><div class="fill"></div><span>👆 꾹 눌러서 내 역할 확인</span></button>
    </div>

    ${g.phase === 'quiz' ? `
      <div class="card" style="text-align:center;">
        <p class="helper" style="margin-bottom:10px;">마스터에게 "예 / 아니오"로 질문해 정답을 맞히세요!</p>
        ${canControl ? `
          <div class="btn-row">
            <button class="btn btn-green" id="btn-solved" type="button">🎉 정답 맞힘! (2단계)</button>
            <button class="btn btn-danger" id="btn-timeout" type="button">⏰ 시간 초과</button>
          </div>
        ` : '<span class="pill">마스터가 정답 확인을 누르면 2단계로 넘어갑니다</span>'}
      </div>
    ` : `
      <div class="card">
        <div class="sec-head">
          <span class="sec-title">👁️ 인사이더 지목 투표 (${g.votedCount}/${state.players.length})</span>
        </div>
        <div class="vote-grid">
          ${state.players.filter((p) => p.id !== g.masterId).map((p) => `
            <button class="vote-btn ${g.myVote === p.id ? 'selected' : ''}" data-vote="${p.id}" type="button">
              <span>${esc(p.name)}</span><span>${g.myVote === p.id ? '✓' : ''}</span>
            </button>
          `).join('')}
        </div>
        ${canControl ? `<button class="btn btn-gold" id="btn-ins-reveal" style="margin-top:12px;" type="button">🏆 정체 공개하기</button>` : ''}
      </div>
    `}
  `;
  bindTopbarEvents();
  bindHoldCard('sec-stage', 'sec-hold', hiddenHtml, revealedHtml);
  startClockLoop();
  document.getElementById('btn-solved')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'word_solved' }));
  document.getElementById('btn-timeout')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'quiz_timeout' }));
  appEl.querySelectorAll('[data-vote]').forEach((b) => {
    b.addEventListener('click', () => { haptic('light'); sendMsg({ type: 'game_action', action: 'cast_vote', targetId: b.dataset.vote }); });
  });
  document.getElementById('btn-ins-reveal')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'reveal' }));
}

/* =========================
   6. ONE NIGHT WEREWOLF VIEW
   ========================= */
function renderWerewolf(g) {
  const me = state.players.find((p) => p.id === state.youId);
  const isHost = Boolean(me?.isHost);
  const others = state.players.filter((p) => p.id !== state.youId);
  const roleMeta = g.roleMeta;
  const rId = g.myInitialRole.id;

  if (g.phase === 'reveal' && g.reveal) {
    const r = g.reveal;
    appEl.innerHTML = `
      ${renderTopbar('🐺 원나잇 웨어울프 결과', 'werewolf')}
      <div class="reveal-banner">
        <h2>${esc(r.winnerText)}</h2>
        <p>처형 대상: <strong>${r.executedIds.length ? r.executedIds.map(nameOf).join(', ') : '없음 (전원 1표 이하)'}</strong></p>
      </div>
      <div class="card">
        <div class="sec-head"><span class="sec-title">초기 역할 → 최종 역할</span></div>
        ${state.players.map((p) => {
          const initR = roleMeta[r.initialRoles[p.id]];
          const curR = roleMeta[r.currentRoles[p.id]];
          const changed = initR.id !== curR.id;
          return `
            <div class="info-row">
              <span><strong>${esc(p.name)}</strong> ${r.executedIds.includes(p.id) ? '💀' : ''}</span>
              <span>${initR.emoji}${initR.name}${changed ? ` → <strong style="color:var(--gold);">${curR.emoji}${curR.name}</strong>` : ''} (${r.voteCounts[p.id] || 0}표)</span>
            </div>
          `;
        }).join('')}
        <div style="margin-top:10px; font-size:0.82rem; color:var(--text-muted);">
          중앙 3장: ${r.centerCards.map((c, i) => `<strong>${i + 1}번 ${roleMeta[c].emoji}${roleMeta[c].name}</strong>`).join(' · ')}
        </div>
      </div>
      ${r.nightLog.length ? `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🌙 밤 동안 일어난 일</span></div>
          ${r.nightLog.map((line) => `<div class="helper" style="margin-bottom:4px;">• ${esc(line)}</div>`).join('')}
        </div>
      ` : ''}
      ${isHost ? `<div style="margin-top:12px;" class="btn-row">
        <button class="btn btn-primary" id="btn-replay" type="button">🔄 원나잇 한 판 더</button>
        <button class="btn btn-secondary" id="btn-back-lobby2" type="button">다른 게임</button>
      </div>` : ''}
    `;
    bindTopbarEvents();
    document.getElementById('btn-replay')?.addEventListener('click', () => sendMsg({ type: 'start_game', gameType: 'werewolf' }));
    document.getElementById('btn-back-lobby2')?.addEventListener('click', () => sendMsg({ type: 'back_to_lobby' }));
    return;
  }

  if (g.phase === 'night_action') {
    let actionUi = '';
    if (g.submittedNight) {
      actionUi = `<div class="card" style="text-align:center;"><span class="pill live">✓ 밤 행동 제출 완료 (${g.submittedCount}/${state.players.length})</span><p class="helper" style="margin-top:8px;">다른 플레이어가 끝날 때까지 기다려주세요...</p></div>`;
    } else if (g.isLoneWolf) {
      actionUi = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🐺 단독 늑대 행동: 중앙 카드 1장 확인</span></div>
          <div class="chips" style="margin-bottom:10px;">
            ${[0, 1, 2].map((i) => `<button class="chip ${werewolfDraft.centerIdx === i ? 'active' : ''}" data-ww-c="${i}" type="button">중앙 ${i + 1}번</button>`).join('')}
          </div>
          <button class="btn btn-primary" id="btn-ww-submit" type="button">🌙 확인 제출</button>
        </div>
      `;
    } else if (rId === 'seer') {
      actionUi = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🔮 예언자 행동 선택</span></div>
          <div class="segmented">
            <button class="seg-btn ${werewolfDraft.mode === 'player' ? 'active' : ''}" id="ww-seer-p" type="button">플레이어 1명 보기</button>
            <button class="seg-btn ${werewolfDraft.mode === 'center' ? 'active' : ''}" id="ww-seer-c" type="button">중앙 2장 보기</button>
          </div>
          ${werewolfDraft.mode === 'player'
            ? `<div class="chips" style="margin-bottom:10px;">${others.map((p) => `<button class="chip ${werewolfDraft.targetId === p.id ? 'active' : ''}" data-ww-t="${p.id}" type="button">${esc(p.name)}</button>`).join('')}</div>`
            : `<div class="chips" style="margin-bottom:10px;">${[0, 1, 2].map((i) => `<button class="chip ${(werewolfDraft.center1 === i || werewolfDraft.center2 === i) ? 'active' : ''}" data-ww-sc="${i}" type="button">중앙 ${i + 1}번</button>`).join('')}</div>`
          }
          <button class="btn btn-primary" id="btn-ww-submit" type="button">🔮 예언 제출</button>
        </div>
      `;
    } else if (rId === 'robber') {
      actionUi = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🦝 강도 행동: 카드 교환할 상대 선택</span></div>
          <div class="chips" style="margin-bottom:10px;">
            ${others.map((p) => `<button class="chip ${werewolfDraft.targetId === p.id ? 'active' : ''}" data-ww-t="${p.id}" type="button">${esc(p.name)}</button>`).join('')}
          </div>
          <button class="btn btn-primary" id="btn-ww-submit" type="button">🦝 교환 제출</button>
        </div>
      `;
    } else if (rId === 'troublemaker') {
      actionUi = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🤡 말썽쟁이: 서로 바꿀 2명 선택</span></div>
          <div class="chips" style="margin-bottom:10px;">
            ${others.map((p) => `<button class="chip ${(werewolfDraft.target1 === p.id || werewolfDraft.target2 === p.id) ? 'active' : ''}" data-ww-tm="${p.id}" type="button">${esc(p.name)}</button>`).join('')}
          </div>
          <button class="btn btn-primary" id="btn-ww-submit" type="button">🤡 2명 교환 제출</button>
        </div>
      `;
    } else if (rId === 'drunk') {
      actionUi = `
        <div class="card">
          <div class="sec-head"><span class="sec-title">🍺 주정뱅이: 바꿀 중앙 카드 선택</span></div>
          <div class="chips" style="margin-bottom:10px;">
            ${[0, 1, 2].map((i) => `<button class="chip ${werewolfDraft.centerIdx === i ? 'active' : ''}" data-ww-c="${i}" type="button">중앙 ${i + 1}번</button>`).join('')}
          </div>
          <button class="btn btn-primary" id="btn-ww-submit" type="button">🍺 교환 제출</button>
        </div>
      `;
    } else {
      actionUi = `
        <div class="card" style="text-align:center;">
          <p class="helper" style="margin-bottom:10px;">지금 바로 선택할 밤 행동은 없습니다. 블러핑을 위해 아래 완료 버튼을 눌러주세요!</p>
          <button class="btn btn-primary" id="btn-ww-submit" type="button">🌙 밤 확인 완료 (${g.submittedCount}/${state.players.length})</button>
        </div>
      `;
    }

    const hiddenHtml = `<div style="font-size:2rem; margin-bottom:8px;">🌙</div><div class="secret-role">내 초기 역할 확인</div><div class="secret-hint">꾹 눌러서 확인하세요!</div>`;
    const revealedHtml = `<div style="font-size:2.4rem;">${g.myInitialRole.emoji}</div><div class="secret-word">${esc(g.myInitialRole.name)}</div><div class="secret-hint">${esc(g.myInitialRole.desc)}</div>`;

    appEl.innerHTML = `
      ${renderTopbar('🌙 원나잇 · 밤 행동', 'werewolf')}
      <div class="card">
        <div id="sec-stage" class="secret-stage">${hiddenHtml}</div>
        <button id="sec-hold" class="hold-btn" type="button"><div class="fill"></div><span>👆 꾹 눌러서 내 초기 역할 확인</span></button>
      </div>
      ${actionUi}
      ${isHost ? `<button class="btn btn-secondary" id="btn-force-night" style="margin-top:10px;" type="button">방장: 밤 즉시 마감 (${g.submittedCount}/${state.players.length})</button>` : ''}
    `;
    bindTopbarEvents();
    bindHoldCard('sec-stage', 'sec-hold', hiddenHtml, revealedHtml);

    appEl.querySelectorAll('[data-ww-c]').forEach((b) => b.addEventListener('click', () => { werewolfDraft.centerIdx = Number(b.dataset.wwC); render(); }));
    appEl.querySelectorAll('[data-ww-t]').forEach((b) => b.addEventListener('click', () => { werewolfDraft.targetId = b.dataset.wwT; render(); }));
    document.getElementById('ww-seer-p')?.addEventListener('click', () => { werewolfDraft.mode = 'player'; render(); });
    document.getElementById('ww-seer-c')?.addEventListener('click', () => { werewolfDraft.mode = 'center'; render(); });
    appEl.querySelectorAll('[data-ww-sc]').forEach((b) => b.addEventListener('click', () => {
      const idx = Number(b.dataset.wwSc);
      if (idx !== werewolfDraft.center1) { werewolfDraft.center2 = werewolfDraft.center1; werewolfDraft.center1 = idx; }
      render();
    }));
    appEl.querySelectorAll('[data-ww-tm]').forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.wwTm;
      if (werewolfDraft.target1 === id) werewolfDraft.target1 = '';
      else if (werewolfDraft.target2 === id) werewolfDraft.target2 = '';
      else if (!werewolfDraft.target1) werewolfDraft.target1 = id;
      else werewolfDraft.target2 = id;
      render();
    }));
    document.getElementById('btn-ww-submit')?.addEventListener('click', () => {
      haptic('light');
      sendMsg({ type: 'game_action', action: 'submit_night', payload: { ...werewolfDraft } });
    });
    document.getElementById('btn-force-night')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'force_resolve_night' }));
    return;
  }

  if (g.phase === 'night_result') {
    const hiddenHtml = `<div style="font-size:2rem; margin-bottom:8px;">✨</div><div class="secret-role">밤 행동 결과 도착!</div><div class="secret-hint">꾹 눌러서 내 밤 결과를 확인하세요.</div>`;
    const revealedHtml = `<div style="font-size:2rem; margin-bottom:8px;">${g.myInitialRole.emoji}</div><div class="secret-role">${esc(g.myInitialRole.name)}</div><div class="secret-hint" style="color:var(--gold); font-size:0.94rem; font-weight:800;">${esc(g.myNightResult)}</div>`;

    appEl.innerHTML = `
      ${renderTopbar('✨ 원나잇 · 밤 결과 확인', 'werewolf')}
      <div class="card">
        <div id="sec-stage" class="secret-stage">${hiddenHtml}</div>
        <button id="sec-hold" class="hold-btn" type="button"><div class="fill"></div><span>👆 꾹 눌러서 밤 결과 확인</span></button>
      </div>
      <div class="card" style="text-align:center;">
        <button class="btn btn-gold" id="btn-ready-day" type="button" ${g.readyForDay ? 'disabled' : ''}>
          ${g.readyForDay ? `✓ 준비 완료 (${g.readyCount}/${state.players.length})` : `☀️ 확인 완료 · 아침 시작 (${g.readyCount}/${state.players.length})`}
        </button>
        ${isHost ? `<button class="btn btn-secondary" id="btn-start-day" style="margin-top:8px;" type="button">방장: 즉시 아침 토론 시작</button>` : ''}
      </div>
    `;
    bindTopbarEvents();
    bindHoldCard('sec-stage', 'sec-hold', hiddenHtml, revealedHtml);
    document.getElementById('btn-ready-day')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'ready_day' }));
    document.getElementById('btn-start-day')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'start_day' }));
    return;
  }

  const hiddenHtml = `<div style="font-size:1.8rem; margin-bottom:6px;">🔒</div><div class="secret-role">내 밤 정보 다시 보기</div><div class="secret-hint">꾹 눌러서 내 초기 역할 & 밤 결과를 재확인하세요.</div>`;
  const revealedHtml = `<div class="secret-role">${g.myInitialRole.emoji} 초기: ${esc(g.myInitialRole.name)}</div><div class="secret-hint" style="color:var(--gold); font-weight:800;">${esc(g.myNightResult)}</div>`;

  appEl.innerHTML = `
    ${renderTopbar('☀️ 원나잇 · 아침 토론', 'werewolf')}
    <div class="timer-bar">
      <div>
        <div style="font-size:0.8rem; font-weight:800;">누가 늑대인간일까?</div>
        <div style="font-size:0.74rem; color:var(--text-muted);">처형 투표 ${g.votedCount}/${state.players.length}</div>
      </div>
      <div id="live-clock" class="timer-clock" data-ends-at="${g.timerEndsAt}">05:00</div>
    </div>

    <div class="card">
      <div id="sec-stage" class="secret-stage" style="height:175px;">${hiddenHtml}</div>
      <button id="sec-hold" class="hold-btn" type="button"><div class="fill"></div><span>👆 꾹 눌러 내 밤 정보 다시 보기</span></button>
    </div>

    <div class="card">
      <div class="sec-head"><span class="sec-title">⚖️ 처형 대상 투표 (본인 제외)</span></div>
      <div class="vote-grid">
        ${others.map((p) => `
          <button class="vote-btn ${g.myVote === p.id ? 'selected' : ''}" data-vote="${p.id}" type="button">
            <span>${esc(p.name)}</span><span>${g.myVote === p.id ? '✓' : ''}</span>
          </button>
        `).join('')}
      </div>
      ${isHost ? `<button class="btn btn-gold" id="btn-ww-reveal" style="margin-top:12px;" type="button">🏆 투표 마감 · 처형 & 결과 공개</button>` : ''}
    </div>
  `;
  bindTopbarEvents();
  bindHoldCard('sec-stage', 'sec-hold', hiddenHtml, revealedHtml);
  startClockLoop();
  appEl.querySelectorAll('[data-vote]').forEach((b) => b.addEventListener('click', () => { haptic('light'); sendMsg({ type: 'game_action', action: 'cast_vote', targetId: b.dataset.vote }); }));
  document.getElementById('btn-ww-reveal')?.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'reveal' }));
}

/* =========================
   7. AVALON VIEW
   ========================= */
function renderAvalon(g) {
  const me = state.players.find((p) => p.id === state.youId);
  const isHost = Boolean(me?.isHost);
  const isLeader = state.youId === g.leaderId;
  const reqSize = g.questSizes[g.round] || 2;

  if (g.phase === 'reveal' && g.reveal) {
    const r = g.reveal;
    appEl.innerHTML = `
      ${renderTopbar('⚔️ 아발론 최종 결과', 'avalon')}
      <div class="reveal-banner">
        <h2>${r.winner === 'good' ? '🛡️ 선 진영 승리!' : '😈 악의 세력 승리!'}</h2>
        <p>${esc(r.winnerReason)}</p>
      </div>
      <div class="card">
        <div class="sec-head"><span class="sec-title">전체 정체 공개</span></div>
        ${state.players.map((p) => {
          const role = g.roleMeta[r.rolesByPlayer[p.id]];
          return `
            <div class="info-row">
              <span><strong>${esc(p.name)}</strong> ${r.assassinatedId === p.id ? '🗡️(암살)' : ''}</span>
              <span class="pill ${role.team === 'good' ? 'blue' : 'warn'}">${role.emoji} ${role.name}</span>
            </div>
          `;
        }).join('')}
      </div>
      ${isHost ? `<div style="margin-top:12px;" class="btn-row">
        <button class="btn btn-primary" id="btn-replay" type="button">🔄 아발론 한 판 더</button>
        <button class="btn btn-secondary" id="btn-back-lobby2" type="button">다른 게임</button>
      </div>` : ''}
    `;
    bindTopbarEvents();
    document.getElementById('btn-replay')?.addEventListener('click', () => sendMsg({ type: 'start_game', gameType: 'avalon' }));
    document.getElementById('btn-back-lobby2')?.addEventListener('click', () => sendMsg({ type: 'back_to_lobby' }));
    return;
  }

  const hiddenHtml = `<div style="font-size:1.9rem; margin-bottom:6px;">🛡️</div><div class="secret-role">내 역할 & 시야 확인</div><div class="secret-hint">꾹 눌러서 내 정체와 밤 시야 정보를 확인하세요.</div>`;
  const revealedHtml = `
    <span class="pill ${g.myRole.team === 'good' ? 'blue' : 'warn'}" style="margin-bottom:4px;">${g.myRole.team === 'good' ? '선 진영' : '악의 세력'}</span>
    <div class="secret-word" style="font-size:1.55rem;">${g.myRole.emoji} ${esc(g.myRole.name)}</div>
    <div style="font-size:0.84rem; color:var(--gold); font-weight:800; margin-top:4px;">${esc(g.myVision.title)}: ${g.myVision.names.length ? esc(g.myVision.names.join(', ')) : '없음'}</div>
    <div class="secret-hint">${esc(g.myVision.note)}</div>
  `;

  let phaseHtml = '';
  if (g.phase === 'team_select') {
    if (isLeader || isHost) {
      phaseHtml = `
        <div class="card">
          <div class="sec-head">
            <span class="sec-title">👑 원정대원 ${reqSize}명 선택 (${avalonDraftTeam.size}/${reqSize})</span>
          </div>
          <div class="vote-grid" style="margin-bottom:12px;">
            ${state.players.map((p) => `
              <button class="vote-btn ${avalonDraftTeam.has(p.id) ? 'selected' : ''}" data-av-pick="${p.id}" type="button">
                <span>${esc(p.name)}</span><span>${avalonDraftTeam.has(p.id) ? '⚔️' : ''}</span>
              </button>
            `).join('')}
          </div>
          <button class="btn btn-primary" id="btn-av-propose" type="button" ${avalonDraftTeam.size === reqSize ? '' : 'disabled'}>
            ⚔️ 이 ${reqSize}명으로 원정대 제안하기
          </button>
        </div>
      `;
    } else {
      phaseHtml = `<div class="card" style="text-align:center;"><strong>👑 원정 대장: ${esc(nameOf(g.leaderId))}</strong><p class="helper">대장이 ${reqSize}명의 원정대원을 고르는 중입니다...</p></div>`;
    }
  } else if (g.phase === 'team_vote') {
    phaseHtml = `
      <div class="card">
        <div class="sec-head">
          <span class="sec-title">🗳️ 원정대 찬반 투표 (${g.teamVotedCount}/${state.players.length})</span>
        </div>
        <p class="helper" style="margin-bottom:10px;">제안된 원정대: <strong style="color:var(--gold);">${g.proposedTeam.map(nameOf).join(', ')}</strong></p>
        <div class="btn-row">
          <button class="btn btn-green" id="btn-av-approve" type="button" ${g.myTeamVote === 'approve' ? 'style="outline:2px solid #fff;"' : ''}>👍 찬성</button>
          <button class="btn btn-danger" id="btn-av-reject" type="button" ${g.myTeamVote === 'reject' ? 'style="outline:2px solid #fff;"' : ''}>👎 반대</button>
        </div>
        ${g.myTeamVote ? `<p class="helper" style="text-align:center; margin-top:8px;">내 투표: ${g.myTeamVote === 'approve' ? '👍 찬성' : '👎 반대'} (전원 완료 시 자동 진행)</p>` : ''}
      </div>
    `;
  } else if (g.phase === 'quest_vote') {
    phaseHtml = `
      <div class="card" style="text-align:center;">
        <div class="sec-head"><span class="sec-title">⚔️ 원정 수행 중 (${g.questVotedCount}/${g.proposedTeam.length})</span></div>
        <p class="helper" style="margin-bottom:12px;">출발 원정대: <strong style="color:var(--gold);">${g.proposedTeam.map(nameOf).join(', ')}</strong></p>
        ${g.isOnQuest ? (
          g.myQuestVote
            ? `<span class="pill live">✓ 원정 카드 제출 완료! 다른 대원을 기다리는 중...</span>`
            : `<div class="btn-row">
                <button class="btn btn-green" id="btn-av-success" type="button">⚔️ 원정 성공</button>
                ${g.myRole.team === 'evil' ? `<button class="btn btn-danger" id="btn-av-fail" type="button">🔥 원정 실패</button>` : ''}
              </div>`
        ) : '<span class="pill">원정대원들이 비밀 투표를 진행 중입니다...</span>'}
      </div>
    `;
  } else if (g.phase === 'assassinate') {
    phaseHtml = `
      <div class="card">
        <div class="sec-head"><span class="sec-title">🗡️ 멀린 암살 단계!</span></div>
        <p class="helper" style="margin-bottom:10px;">선 진영이 원정 3승 달성! 암살자가 멀린을 찾아내면 악의 세력이 역전 승리합니다.</p>
        ${g.isAssassin || isHost ? `
          <div class="vote-grid">
            ${state.players.map((p) => `<button class="vote-btn" data-av-kill="${p.id}" type="button"><span>🗡️ ${esc(p.name)}</span></button>`).join('')}
          </div>
        ` : '<span class="pill warn">암살자가 멀린을 지목하는 중입니다...</span>'}
      </div>
    `;
  }

  appEl.innerHTML = `
    ${renderTopbar(`⚔️ 아발론 · ${g.round + 1}라운드`, 'avalon')}

    <div class="card" style="padding:12px 14px;">
      <div class="sec-head" style="margin-bottom:4px;">
        <span class="sec-title">원정 현황 (👑 대장: ${esc(nameOf(g.leaderId))})</span>
        <span class="pill ${g.rejectTrack >= 3 ? 'warn' : ''}">부결 ${g.rejectTrack}/5</span>
      </div>
      <div class="quest-track">
        ${g.questSizes.map((sz, i) => {
          const qr = g.questResults[i];
          const cls = qr ? (qr.passed ? 'pass' : 'fail') : i === g.round ? 'current' : '';
          return `<div class="quest-node ${cls}">
            <small>R${i + 1}${i === 3 && g.twoFailsR4 ? ' (2실패)' : ''}</small>
            <strong>${qr ? (qr.passed ? '🛡️' : `🔥${qr.failCount}`) : `${sz}명`}</strong>
          </div>`;
        }).join('')}
      </div>
      ${g.lastTeamVoteResult ? `
        <div class="helper" style="font-size:0.74rem;">
          직전 투표 (${g.lastTeamVoteResult.passed ? '가결' : '부결'}): ${Object.entries(g.lastTeamVoteResult.votes).map(([id, v]) => `${nameOf(id)} ${v === 'approve' ? '👍' : '👎'}`).join(' · ')}
        </div>
      ` : ''}
    </div>

    <div class="card">
      <div id="sec-stage" class="secret-stage" style="height:200px;">${hiddenHtml}</div>
      <button id="sec-hold" class="hold-btn" type="button"><div class="fill"></div><span>👆 꾹 눌러 내 역할 · 시야 확인</span></button>
    </div>

    ${phaseHtml}
  `;
  bindTopbarEvents();
  bindHoldCard('sec-stage', 'sec-hold', hiddenHtml, revealedHtml);

  appEl.querySelectorAll('[data-av-pick]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = b.dataset.avPick;
      if (avalonDraftTeam.has(id)) avalonDraftTeam.delete(id);
      else if (avalonDraftTeam.size < reqSize) avalonDraftTeam.add(id);
      render();
    });
  });
  document.getElementById('btn-av-propose')?.addEventListener('click', () => {
    const team = [...avalonDraftTeam];
    avalonDraftTeam = new Set();
    sendMsg({ type: 'game_action', action: 'propose_team', team });
  });
  document.getElementById('btn-av-approve')?.addEventListener('click', () => { haptic('light'); sendMsg({ type: 'game_action', action: 'team_vote', vote: 'approve' }); });
  document.getElementById('btn-av-reject')?.addEventListener('click', () => { haptic('light'); sendMsg({ type: 'game_action', action: 'team_vote', vote: 'reject' }); });
  document.getElementById('btn-av-success')?.addEventListener('click', () => { haptic('light'); sendMsg({ type: 'game_action', action: 'quest_vote', vote: 'success' }); });
  document.getElementById('btn-av-fail')?.addEventListener('click', () => { haptic('light'); sendMsg({ type: 'game_action', action: 'quest_vote', vote: 'fail' }); });
  appEl.querySelectorAll('[data-av-kill]').forEach((b) => {
    b.addEventListener('click', () => sendMsg({ type: 'game_action', action: 'assassinate', targetId: b.dataset.avKill }));
  });
}

function render() {
  clearHoldCleanups();
  clearInterval(clockTimer);
  if (!state) return renderHome();
  if (!state.game) return renderLobby();
  const g = state.game;
  if (g.type === 'liar') return renderLiar(g);
  if (g.type === 'spyfall') return renderSpyfall(g);
  if (g.type === 'insider') return renderInsider(g);
  if (g.type === 'werewolf') return renderWerewolf(g);
  if (g.type === 'avalon') return renderAvalon(g);
}

const urlCode = getRoomCodeFromUrl();
const saved = loadSession();
if (saved && (!urlCode || saved.roomCode === urlCode)) {
  connectSocket({ type: 'join_room', roomCode: saved.roomCode, name: saved.name, sessionToken: saved.sessionToken });
} else {
  render();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state && (!ws || ws.readyState !== 1)) {
    const s = loadSession();
    if (s) connectSocket({ type: 'join_room', roomCode: s.roomCode, name: s.name, sessionToken: s.sessionToken });
  }
});
