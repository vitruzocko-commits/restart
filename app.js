'use strict';
/* =========================================================
   RESTART – interaktivní výukový web
   Digitální technologie, 9. třída ZŠ
   Iterace 1: kostra, ukládání, XP/levely, odznaky, kvízový engine

   ROZHRANÍ ENGINŮ (pro další iterace):
   ENGINES.<typ>.render(container, data, ctx)
     ctx.mistake()  -> zaznamená chybu, ubere baterku; vrací false, když baterky došly
     ctx.useHint()  -> strhne XP za nápovědu; vrací true/false
     ctx.finish({ correct, total }) -> ukončí misi (XP a uložení řeší jádro)
   ========================================================= */


// ===== 1. STATE – ukládání postupu ==========================

const STORAGE_KEY = 'restart_save';
const SAVE_VERSION = 1;

function defaultState() {
  return {
    version: SAVE_VERSION,
    player: null,            // { name, avatar }
    xp: 0,
    missions: {},            // '1-1': { done, best, total, attempts }
    badges: [],
    settings: { theme: 'dark' }
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const saved = JSON.parse(raw);
    // Sloučení s výchozím stavem: když v nové verzi přibudou položky, starý save se nerozbije
    const merged = Object.assign(defaultState(), saved);
    merged.settings = Object.assign(defaultState().settings, saved.settings || {});
    merged.version = SAVE_VERSION;
    return merged;
  } catch (e) {
    console.warn('Uložený postup nelze načíst:', e);
    return defaultState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('Postup nelze uložit:', e);
  }
}

function resetState() {
  try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* nic */ }
  state = defaultState();
}

let state = loadState();


// ===== Pomocné funkce ========================================

const $ = (sel, root = document) => root.querySelector(sel);

function esc(text) {
  return String(text).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function toast(message, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = message;
  $('#toasts').appendChild(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 400);
  }, 3200);
}


// ===== 3. GAME – XP, levely, odznaky, odemykání ==============

const LEVELS = [
  { xp: 0,   name: 'Stážista' },
  { xp: 100, name: 'Technik' },
  { xp: 250, name: 'Správce sítě' },
  { xp: 450, name: 'Sysadmin' },
  { xp: 700, name: 'Kyberstrážce' }
];

const XP_RULES = { correct: 10, missionDone: 20, perfect: 15, hintCost: 20 };
const MAX_BATTERIES = 3;

function getLevel(xp = state.xp) {
  let index = 0;
  LEVELS.forEach((lvl, i) => { if (xp >= lvl.xp) index = i; });
  const current = LEVELS[index];
  const next = LEVELS[index + 1] || null;
  const progress = next ? (xp - current.xp) / (next.xp - current.xp) : 1;
  return { index, name: current.name, next, progress };
}

function addXP(amount) {
  const before = getLevel().index;
  state.xp = Math.max(0, state.xp + amount);
  saveState();
  updateTopbar();
  const after = getLevel();
  if (after.index > before) toast(`⬆️ Nový level: ${after.name}!`, 'gold');
}

function awardBadge(id) {
  if (state.badges.includes(id)) return;
  const badge = BADGES.find(b => b.id === id);
  if (!badge) return;
  state.badges.push(id);
  saveState();
  toast(`${badge.icon} Odznak získán: ${badge.name}`, 'gold');
}

function allMissions() {
  return SECTORS.flatMap(s => s.missions);
}

function findMission(id) {
  for (const sector of SECTORS) {
    const mission = sector.missions.find(m => m.id === id);
    if (mission) return { sector, mission };
  }
  return null;
}

function isMissionDone(id) {
  return !!(state.missions[id] && state.missions[id].done);
}

function isSectorDone(sector) {
  return sector.missions.every(m => isMissionDone(m.id));
}

function isSectorUnlocked(sector) {
  if (!sector.requires) return true;
  return sector.requires.every(reqId => {
    const req = SECTORS.find(s => s.id === reqId);
    return req && isSectorDone(req);
  });
}

function sectorProgress(sector) {
  const done = sector.missions.filter(m => isMissionDone(m.id)).length;
  return Math.round((done / sector.missions.length) * 100);
}

function systemProgress() {
  const all = allMissions();
  const done = all.filter(m => isMissionDone(m.id)).length;
  return all.length ? Math.round((done / all.length) * 100) : 0;
}

function missionReady(mission) {
  return !!(ENGINES[mission.type] && mission.data);
}

function recordMission(id, result) {
  const rec = state.missions[id] || { done: false, best: 0, total: result.total, attempts: 0 };
  rec.done = true;
  rec.attempts += 1;
  rec.total = result.total;
  rec.best = Math.max(rec.best, result.correct);
  state.missions[id] = rec;
  saveState();
}


// ===== 2. CORE – router a obrazovky ==========================

const app = $('#app');
let run = null;   // právě hraná mise

function go(route) {
  if (location.hash === '#' + route) router();
  else location.hash = route;
}

function applyTheme() {
  document.documentElement.dataset.theme = state.settings.theme;
}

function router() {
  const route = decodeURIComponent(location.hash.slice(1)) || 'mapa';
  if (!route.startsWith('mise-')) run = null;

  if (!state.player && route !== 'ucitel') {
    renderOnboarding();
  } else if (route === 'mapa') {
    renderMap();
  } else if (route.startsWith('sektor-')) {
    renderSector(Number(route.slice(7)));
  } else if (route.startsWith('mise-')) {
    renderMission(route.slice(5));
  } else if (route === 'profil') {
    renderProfile();
  } else if (route === 'certifikat') {
    renderCertificate();
  } else if (route === 'ucitel') {
    renderTeacher();
  } else {
    renderMap();
  }

  updateTopbar();
  window.scrollTo(0, 0);
}

function updateTopbar() {
  $('#topbar').hidden = !state.player;
  if (!state.player) return;
  const lvl = getLevel();
  const pct = Math.round(lvl.progress * 100);
  $('#level-name').textContent = lvl.name;
  $('#xp-text').textContent = `${state.xp} XP`;
  $('#xp-bar').style.width = pct + '%';
  $('#xp-bar-wrap').setAttribute('aria-valuenow', pct);
  $('#avatar-btn').textContent = state.player.avatar;
  renderBatteries();
}

function renderBatteries() {
  const el = $('#batteries');
  if (!run) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  let html = '';
  for (let i = 0; i < MAX_BATTERIES; i++) {
    const full = i < run.batteries;
    html += `<span class="battery ${full ? '' : 'empty'}" aria-hidden="true">${full ? '🔋' : '🪫'}</span>`;
  }
  html += `<span class="sr-only">Zbývající baterky: ${run.batteries} z ${MAX_BATTERIES}</span>`;
  el.innerHTML = html;
}

// ---------- Úvodní obrazovka ----------
const AVATARS = ['🧑‍💻', '🤖', '👾', '🦊', '🐱', '🐼', '🦉', '🐸', '🐙', '🦄'];

function renderOnboarding() {
  let chosen = AVATARS[0];
  app.innerHTML = `
    <section class="screen">
      <div class="terminal">
        <p class="mono">&gt; SYSTÉM ŠKOLY: <span class="bad">KRITICKÁ CHYBA</span></p>
        <p class="mono">&gt; Detekován záškodník: <b>GLITCH</b> 👾</p>
        <p class="mono">&gt; Hledám nového technika<span class="cursor">_</span></p>
      </div>
      <h1>Vítej v týmu IT podpory!</h1>
      <p class="lead">GLITCH rozbil počítače, ucpal síť a ukradl hesla. Obnov sektor po sektoru celý systém a nakonec ho poraz. Jen ty to zvládneš. (No… vlastně ses přihlásil jenom ty.)</p>
      <form id="onb-form" class="card form" novalidate>
        <label for="nick">Tvoje přezdívka</label>
        <input id="nick" type="text" maxlength="20" autocomplete="off" placeholder="např. ByteNinja">
        <p class="small muted" style="margin:0">Stačí přezdívka, skutečné jméno tu nepotřebuješ.</p>
        <fieldset>
          <legend>Vyber si avatara</legend>
          <div class="avatar-grid">
            ${AVATARS.map((a, i) => `
              <button type="button" class="avatar-opt ${i === 0 ? 'selected' : ''}" data-a="${a}"
                      aria-pressed="${i === 0}" aria-label="Avatar ${i + 1}">${a}</button>`).join('')}
          </div>
        </fieldset>
        <p class="form-error bad" hidden></p>
                <button class="btn" type="submit">Nastoupit do služby ▶</button>
      </form>
      <p class="small muted" style="margin-top:16px">Jste učitel? <a href="#ucitel">Zobrazit výsledky třídy →</a></p>
    </section>`;

  app.querySelectorAll('.avatar-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      app.querySelectorAll('.avatar-opt').forEach(b => {
        b.classList.remove('selected');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('selected');
      btn.setAttribute('aria-pressed', 'true');
      chosen = btn.dataset.a;
    });
  });

  $('#onb-form').addEventListener('submit', e => {
    e.preventDefault();
    const name = $('#nick').value.trim();
    if (!name) {
      const err = $('.form-error');
      err.textContent = 'Zadej přezdívku, ať víme, komu připsat XP.';
      err.hidden = false;
      $('#nick').focus();
      return;
    }
    state.player = { name, avatar: chosen };
    state.startedAt = Date.now();
    saveState();
    toast(`Vítej, ${name}! Začni Sektorem 1.`);
    go('mapa');
  });
}

// ---------- Mapa ----------
function renderMap() {
  const p = systemProgress();
  app.innerHTML = `
    <section class="screen">
      <div class="map-head">
        <p class="eyebrow">Hlavní mapa</p>
        <h1 style="margin:0">Systém obnoven na ${p} %</h1>
        <div class="bar big" role="progressbar" aria-label="Celkový postup"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}">
          <div class="bar-fill" style="width:${p}%"></div>
        </div>
      </div>
      <div class="glitch-box">
        <button class="glitch-face" id="glitch-face" aria-label="GLITCH">👾</button>
        <p class="bubble">${esc(pick(p === 100 ? GLITCH.defeated : GLITCH.map))}</p>
      </div>
      <div class="sector-grid">
        ${SECTORS.map(sectorCard).join('')}
      </div>
      ${p === 100 ? certificateBannerHtml() : ''}
    </section>`;

  // Easter egg: 5× klikni na GLITCHe
  let clicks = 0;
  const face = $('#glitch-face');
  face.addEventListener('click', () => {
    clicks++;
    face.classList.remove('shake');
    void face.offsetWidth;          // restart animace
    face.classList.add('shake');
    if (clicks === 5) {
      awardBadge('bugs');
      $('.bubble').textContent = 'Au! Přestaň do mě šťouchat! Tohle si zapamatuju… 😤';
    }
  });
}

function sectorCard(s) {
  const unlocked = isSectorUnlocked(s);
  const done = isSectorDone(s);
  const pr = sectorProgress(s);
  const lockText = s.requires && s.requires.length > 1
    ? 'Obnov všechny sektory'
    : `Obnov Sektor ${s.requires ? s.requires[0] : ''}`;

  const inner = `
    <span class="sector-icon" aria-hidden="true">${s.icon}</span>
    <span class="sector-num mono">${esc(s.label)}</span>
    <span class="sector-title">${esc(s.title)}</span>
    <span class="sector-sub">${esc(s.subtitle)}</span>
    ${unlocked
      ? `<span class="bar thin"><span class="bar-fill" style="width:${pr}%"></span></span>
         <span class="sector-state">${done ? '✅ Obnoveno' : pr + ' %'}</span>`
      : `<span class="sector-state">🔒 ${lockText}</span>`}`;

  const classes = `sector-card ${done ? 'done' : ''} ${s.boss ? 'boss' : ''}`;
  return unlocked
    ? `<a class="${classes}" href="#sektor-${s.id}">${inner}</a>`
    : `<div class="${classes} locked" aria-disabled="true">${inner}</div>`;
}

// ---------- Sektor ----------
function renderSector(id) {
  const s = SECTORS.find(x => x.id === id);
  if (!s || !isSectorUnlocked(s)) return go('mapa');

  app.innerHTML = `
    <section class="screen">
      <a href="#mapa" class="back">← Mapa</a>
      <div class="sector-hero">
        <span class="sector-icon big" aria-hidden="true">${s.icon}</span>
        <div>
          <p class="eyebrow">${esc(s.label)}</p>
          <h1>${esc(s.title)}</h1>
          <p class="lead">${esc(s.intro)}</p>
        </div>
      </div>
      <details class="card goals">
        <summary>🎯 Co se tady naučíš</summary>
        <ul>${s.goals.map(g => `<li>${esc(g)}</li>`).join('')}</ul>
        <p class="rvp">RVP: ${esc(s.rvp)}</p>
      </details>
      <h2>Mise</h2>
      <div class="mission-list">${s.missions.map(missionRow).join('')}</div>
    </section>`;
}

function missionRow(m) {
  const rec = state.missions[m.id];
  const ready = missionReady(m);
  let status;
  if (!ready) status = '<span class="tag">🔧 Ve výstavbě</span>';
  else if (rec && rec.done) status = `<span class="tag ok">✅ ${rec.best}/${rec.total}</span>`;
  else status = '<span class="tag accent">▶ Hrát</span>';

  const inner = `
    <span class="mission-icon" aria-hidden="true">${TYPE_INFO[m.type].icon}</span>
    <span class="mission-text">
      <span class="mission-title">${esc(m.title)}</span>
      <span class="mission-type">${TYPE_INFO[m.type].name}</span>
    </span>
    ${status}`;

  return ready
    ? `<a class="mission-row" href="#mise-${m.id}">${inner}</a>`
    : `<div class="mission-row disabled" aria-disabled="true">${inner}</div>`;
}

// ---------- Mise: briefing → info karty → úkol → výsledek ----------
function renderMission(id) {
  const found = findMission(id);
  if (!found || !isSectorUnlocked(found.sector) || !missionReady(found.mission)) return go('mapa');
  run = {
    id,
    sector: found.sector,
    mission: found.mission,
    batteries: MAX_BATTERIES,
    mistakes: 0,
    over: false
  };
  renderBatteries();
  showBriefing();
}

function showBriefing() {
  const m = run.mission;
  const hasCards = m.cards && m.cards.length;
  app.innerHTML = `
    <section class="screen">
      <a href="#sektor-${run.sector.id}" class="back">← ${esc(run.sector.title)}</a>
      <p class="eyebrow">Mise ${esc(m.id)}</p>
      <h1>${esc(m.title)}</h1>
      <div class="chat">
        <div class="msg"><span class="who">🧔 Šéf IT</span><p>${esc(m.briefing)}</p></div>
        <div class="msg glitch"><span class="who">👾 GLITCH</span><p>${esc(m.taunt)}</p></div>
      </div>
      <div class="card rules small">🔋 Máš ${MAX_BATTERIES} baterky. Každá chyba jednu vybije. Když dojdou, misi opakuješ.</div>
      <button class="btn" id="go-btn">${hasCards ? 'Načíst info ▶' : 'Začít misi ▶'}</button>
    </section>`;
  $('#go-btn').addEventListener('click', () => hasCards ? showCard(0) : startTask());
}

function showCard(i) {
  const cards = run.mission.cards;
  const c = cards[i];
  const last = i === cards.length - 1;
  // Pozn.: text karet pochází z našich dat (DATA), proto smí obsahovat <b>
  app.innerHTML = `
    <section class="screen">
      <p class="eyebrow">Info karta ${i + 1} / ${cards.length}</p>
      <article class="card info-card">
        <div class="info-icon" aria-hidden="true">${c.icon}</div>
        <h2 style="margin-top:0.3em">${esc(c.title)}</h2>
        ${c.text.map(t => `<p>${t}</p>`).join('')}
      </article>
      <div class="dots" aria-hidden="true">
        ${cards.map((_, j) => `<span class="${j === i ? 'on' : ''}"></span>`).join('')}
      </div>
      <div class="nav-row">
        ${i > 0 ? '<button class="btn-ghost" id="prev-btn">← Zpět</button>' : '<span></span>'}
        <button class="btn" id="next-btn">${last ? 'Jdu na úkol ▶' : 'Další ▶'}</button>
      </div>
    </section>`;
  if (i > 0) $('#prev-btn').addEventListener('click', () => showCard(i - 1));
  $('#next-btn').addEventListener('click', () => last ? startTask() : showCard(i + 1));
}

function startTask() {
  run.batteries = MAX_BATTERIES;
  run.mistakes = 0;
 run.over = false;
 run.startedAt = Date.now();
  run.hints = 0;
  renderBatteries();

  app.innerHTML = `
    <section class="screen">
      <p class="eyebrow">Mise ${esc(run.mission.id)} · ${esc(run.mission.title)}</p>
      <div id="task"></div>
    </section>`;

  const r = run;   // zapamatujeme si tuto konkrétní hru
  const ctx = {
    mistake() {
      if (r !== run || r.over) return false;
      r.mistakes++;
      r.batteries--;
      renderBatteries();
      if (r.batteries <= 0) {
        r.over = true;
        setTimeout(() => { if (r === run) showFail(); }, 1800);
        return false;
      }
      if (Math.random() < 0.5) toast(`👾 ${pick(GLITCH.mistake)}`, 'glitch');
      return true;
    },
    useHint() {
      if (state.xp < XP_RULES.hintCost) {
        toast('Na nápovědu nemáš dost XP.');
        return false;
      }
       addXP(-XP_RULES.hintCost);
      r.hints = (r.hints || 0) + 1;
      return true;
    },
    finish(result) {
      if (r !== run || r.over) return;
      r.over = true;
      finishMission(result);
    }
  };

  ENGINES[run.mission.type].render($('#task'), run.mission.data, ctx);
}

function showFail() {
  app.innerHTML = `
    <section class="screen result">
      <div class="stars" aria-hidden="true">🪫</div>
      <h1>Baterky došly!</h1>
      <div class="msg glitch"><span class="who">👾 GLITCH</span><p>${esc(pick(GLITCH.fail))}</p></div>
      <p class="muted">Nevadí – z každé chyby ses něco naučil. Zkus to znovu, info karty už přeskočíme.</p>
      <div class="btn-row">
        <button class="btn" id="retry-btn">🔄 Zkusit znovu</button>
        <a class="btn-ghost" href="#sektor-${run.sector.id}">Zpět do sektoru</a>
      </div>
    </section>`;
  $('#retry-btn').addEventListener('click', startTask);
}

function finishMission(result) {
  const { id, sector } = run;
  const prev = state.missions[id];
  const firstTime = !(prev && prev.done);
  const prevBest = prev ? prev.best : 0;
  const perfect = run.mistakes === 0 && !run.hints;
  const unlockedBefore = SECTORS.filter(isSectorUnlocked).map(s => s.id);
  const sectorDoneBefore = isSectorDone(sector);

  // XP: napoprvé plné, při opakování jen za zlepšení (aby nešlo „farmit“)
  const gained = firstTime
    ? result.correct * XP_RULES.correct + XP_RULES.missionDone + (perfect ? XP_RULES.perfect : 0)
    : Math.max(0, result.correct - prevBest) * XP_RULES.correct;

 recordMission(id, result);
  // Čistý herní čas: max. 30 min za jeden pokus, aby se nepočítalo okno nechané otevřené
  state.playMs = (state.playMs || 0) + Math.min(Date.now() - (run.startedAt || Date.now()), 30 * 60 * 1000);
  if (systemProgress() === 100 && !state.finishedAt) state.finishedAt = Date.now();
  saveState();
  if (gained > 0) addXP(gained);

  awardBadge('start');
  if (perfect) awardBadge('perfekt');
  if (perfect && run.mission.perfectBadge) awardBadge(run.mission.perfectBadge);
  if (!sectorDoneBefore && isSectorDone(sector)) {
    toast(`🎉 ${sector.title}: sektor obnoven!`);
    if (sector.badge) awardBadge(sector.badge);
  }
  SECTORS
    .filter(s => isSectorUnlocked(s) && !unlockedBefore.includes(s.id))
    .forEach(s => toast(`🔓 Odemčeno: ${s.title}`, 'gold'));

  const pct = Math.round((result.correct / result.total) * 100);
  const stars = pct >= 90 ? '⭐⭐⭐' : pct >= 60 ? '⭐⭐' : '⭐';

  app.innerHTML = `
    <section class="screen result">
      <p class="eyebrow">Mise ${esc(id)} splněna</p>
      <div class="stars" aria-label="Hodnocení: ${stars.length / 2} z 3 hvězd">${stars}</div>
      <p class="score">${result.correct}/${result.total}</p>
      <p class="muted" style="margin-top:0">správně napoprvé</p>
      <div class="stats">
        <div class="stat"><b>+${gained}</b><span>XP</span></div>
        <div class="stat"><b>${run.mistakes}</b><span>chyb</span></div>
        <div class="stat"><b>${pct} %</b><span>úspěšnost</span></div>
      </div>
      ${firstTime ? '' : '<p class="small muted">Při opakování dostáváš XP jen za zlepšení oproti nejlepšímu výsledku.</p>'}
      <div class="msg glitch"><span class="who">👾 GLITCH</span><p>${esc(pick(GLITCH.win))}</p></div>
      <div class="btn-row">
        <a class="btn" href="#sektor-${sector.id}">Pokračovat ▶</a>
        <button class="btn-ghost" id="again-btn">🔄 Hrát znovu</button>
      </div>
    </section>`;
  $('#again-btn').addEventListener('click', () => renderMission(id));
}

// ---------- Profil ----------
function renderProfile() {
  const lvl = getLevel();
  const all = allMissions();
  const done = all.filter(m => isMissionDone(m.id)).length;
  let best = 0, total = 0;
  Object.values(state.missions).forEach(r => {
    if (r.done) { best += r.best; total += r.total; }
  });
  const accuracy = total ? Math.round((best / total) * 100) : 0;

  app.innerHTML = `
    <section class="screen">
      <a href="#mapa" class="back">← Mapa</a>
      <div class="profile-head">
        <div class="profile-avatar" aria-hidden="true">${state.player.avatar}</div>
        <div>
          <p class="eyebrow">Technik IT podpory</p>
          <h1 style="margin:0.1em 0">${esc(state.player.name)}</h1>
          <p class="muted" style="margin:0">
            ${lvl.name} · ${state.xp} XP
            ${lvl.next ? ` · do dalšího levelu chybí ${lvl.next.xp - state.xp} XP` : ' · maximální level!'}
          </p>
        </div>
      </div>

      <div class="stats">
        <div class="stat"><b>${done}/${all.length}</b><span>splněné mise</span></div>
        <div class="stat"><b>${accuracy} %</b><span>úspěšnost</span></div>
        <div class="stat"><b>${state.badges.length}/${BADGES.length}</b><span>odznaky</span></div>
        <div class="stat"><b>${systemProgress()} %</b><span>systém obnoven</span></div>
      </div>

      <h2>Postup v sektorech</h2>
      <div class="card sector-stats">
        ${SECTORS.map(s => `
          <div class="sector-stat">
            <span>${s.icon} ${esc(s.title)}</span>
            <span class="bar"><span class="bar-fill" style="width:${sectorProgress(s)}%"></span></span>
            <span class="mono small">${sectorProgress(s)} %</span>
          </div>`).join('')}
      </div>

      <h2>Odznaky</h2>
      <div class="badge-grid">
        ${BADGES.map(b => {
          const has = state.badges.includes(b.id);
          const desc = has || !b.secret ? b.desc : '???';
          return `
            <div class="badge-card ${has ? '' : 'locked'}">
              <div class="b-icon" aria-hidden="true">${b.icon}</div>
              <span class="b-name">${esc(b.name)}</span>
              <span class="b-desc">${esc(desc)}</span>
            </div>`;
        }).join('')}
      </div>

            <h2>Výsledky pro učitele</h2>
      ${resultsCardHtml()}

      <h2>Nastavení</h2>
      <div class="btn-row" style="margin-top:0">
        <button class="btn-ghost" id="theme-btn">
          ${state.settings.theme === 'dark' ? '☀️ Světlý režim' : '🌙 Tmavý režim'}
        </button>
        <button class="btn-ghost danger" id="reset-btn">🗑️ Smazat postup</button>
      </div>
    </section>`;
  bindResultsCard();
  $('#theme-btn').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    saveState();
    applyTheme();
    renderProfile();
  });

  $('#reset-btn').addEventListener('click', () => {
    if (confirm('Opravdu smazat celý postup? Tohle nejde vrátit.')) {
      resetState();
      applyTheme();
      go('mapa');
    }
  });
}


// ===== 4. ENGINES – herní mechaniky ==========================

const ENGINES = {};

// ---------- Engine: KVÍZ ----------
// data = { questions: [ { q, hint?, explain, options: [ { t, ok?: true, why? } ] } ], shuffle?: false }
ENGINES.quiz = {
  render(container, data, ctx) {
    const questions = data.shuffle === false ? data.questions : shuffle(data.questions);
    let i = 0;
    let correct = 0;

    function show() {
      const q = questions[i];
        const opts = data.keepOrder ? q.options : shuffle(q.options);
      let firstTry = true;
      let hintUsed = false;

      container.innerHTML = `
        <div class="quiz">
          <div class="quiz-head">
            <span class="pill">Otázka ${i + 1} / ${questions.length}</span>
            ${q.hint ? `<button class="btn-ghost small-btn" data-role="hint">💡 Nápověda (−${XP_RULES.hintCost} XP)</button>` : ''}
          </div>
          <div class="bar thin"><div class="bar-fill" style="width:${(i / questions.length) * 100}%"></div></div>
          <h2 class="quiz-q">${esc(q.q)}</h2>
          <p class="hint" hidden></p>
          <div class="options" role="group" aria-label="Možnosti odpovědi">
            ${opts.map((o, k) => `<button class="option" data-k="${k}">${esc(o.t)}</button>`).join('')}
          </div>
          <div class="feedback" aria-live="polite"></div>
        </div>`;

      const fb = container.querySelector('.feedback');
      const buttons = [...container.querySelectorAll('.option')];
      const hintBtn = container.querySelector('[data-role="hint"]');

      if (hintBtn) {
        hintBtn.addEventListener('click', () => {
          if (hintUsed || !ctx.useHint()) return;
          hintUsed = true;
          firstTry = false;
          hintBtn.disabled = true;
          const h = container.querySelector('.hint');
          h.textContent = '💡 ' + q.hint;
          h.hidden = false;
        });
      }

      buttons.forEach(btn => {
        btn.addEventListener('click', () => {
          const o = opts[Number(btn.dataset.k)];

          if (o.ok) {
            btn.classList.add('correct');
            buttons.forEach(b => { b.disabled = true; });
            if (hintBtn) hintBtn.disabled = true;
            if (firstTry) correct++;
            const last = i === questions.length - 1;
            fb.innerHTML = `
              <div class="fb ok"><strong>${firstTry ? pick(PRAISE) : 'Tentokrát správně!'}</strong>${esc(q.explain)}</div>
              <div class="btn-row"><button class="btn" data-role="next">${last ? 'Dokončit misi ▶' : 'Další otázka ▶'}</button></div>`;
            const next = fb.querySelector('[data-role="next"]');
            next.focus();
            next.addEventListener('click', () => {
              if (last) ctx.finish({ correct, total: questions.length });
              else { i++; show(); }
            });
          } else {
            firstTry = false;
            btn.classList.add('wrong');
            btn.disabled = true;
            fb.innerHTML = `
              <div class="fb bad"><strong>Tohle není ono.</strong>${esc(o.why || 'Zkus to znovu.')}
                <br><span class="small muted">Vyber jinou odpověď.</span></div>`;
            const alive = ctx.mistake();
            if (!alive) buttons.forEach(b => { b.disabled = true; });
          }
        });
      });
    }

    show();
  }
};

// ---------- Engine: DRAG & DROP DO ZÓN ----------
// data = { rounds: [ {
//   title, instruction, explain,
//   layout?: '"a a b" "c c b"'   (rozložení zón jako na desce, volitelné)
//   zones: [ { id, icon, label } ],
//   items: [ { id, icon, label, zone, why } ]   // why = vysvětlení při špatném umístění
// } ] }
ENGINES.dragdrop = {
  render(container, data, ctx) {
    const rounds = data.rounds;
    const total = rounds.reduce((sum, rd) => sum + rd.items.length, 0);
    let r = 0;
    let correct = 0;

    function showRound() {
      const rd = rounds[r];
      const items = shuffle(rd.items);
      const missed = new Set();      // položky, u kterých už byla chyba
      let placed = 0;
      let selected = null;           // vybraná položka v režimu „klepni a klepni“
      let alive = true;
      let drag = null;
      let suppressClick = false;

      const board = !!rd.layout;
      container.innerHTML = `
        <div class="dd">
          <div class="quiz-head">
            <span class="pill">Část ${r + 1} / ${rounds.length}</span>
            <span class="pill" data-role="count">0 / ${items.length}</span>
          </div>
          <h2 class="quiz-q">${esc(rd.title)}</h2>
          <p class="muted" style="margin-top:0">${esc(rd.instruction)}
            <br><span class="small">Přetáhni myší nebo prstem – nebo klepni na položku a pak na místo.</span></p>
          <div class="dd-pool" data-role="pool" role="group" aria-label="Položky k umístění">
            ${items.map(it => `
              <button class="dd-item" data-id="${it.id}" aria-pressed="false">
                <span aria-hidden="true">${it.icon}</span> ${esc(it.label)}
              </button>`).join('')}
          </div>
          <div class="dd-zones ${board ? 'board' : ''}" ${board ? `style='--areas:${rd.layout}'` : ''}>
            ${rd.zones.map(z => `
              <button class="dd-zone" data-zone="${z.id}" style="--area:${z.id}">
                <span class="dd-zone-label"><span aria-hidden="true">${z.icon}</span> ${esc(z.label)}</span>
                <span class="dd-zone-items"></span>
              </button>`).join('')}
          </div>
          <div class="feedback" aria-live="polite"></div>
        </div>`;

      const pool = container.querySelector('[data-role="pool"]');
      const zonesWrap = container.querySelector('.dd-zones');
      const fb = container.querySelector('.feedback');
      const countEl = container.querySelector('[data-role="count"]');
      const itemById = id => rd.items.find(i => i.id === id);

      function select(btn) {
        if (selected) {
          selected.classList.remove('selected');
          selected.setAttribute('aria-pressed', 'false');
        }
        if (btn && btn !== selected) {
          selected = btn;
          btn.classList.add('selected');
          btn.setAttribute('aria-pressed', 'true');
          zonesWrap.classList.add('awaiting');
        } else {
          selected = null;
          zonesWrap.classList.remove('awaiting');
        }
      }

      function flash(el, kind) {
        el.classList.remove('flash-ok', 'flash-bad', 'shake');
        void el.offsetWidth;                       // restart animace
        el.classList.add(kind);
      }

      function place(btn, zoneEl) {
        if (!alive || !btn || !zoneEl) return;
        const item = itemById(btn.dataset.id);
        select(null);

        if (item.zone === zoneEl.dataset.zone) {
          btn.remove();
          const chip = document.createElement('span');
          chip.className = 'dd-placed';
          chip.textContent = `${item.icon} ${item.label}`;
          zoneEl.querySelector('.dd-zone-items').appendChild(chip);
          flash(zoneEl, 'flash-ok');
          if (!missed.has(item.id)) correct++;
          placed++;
          countEl.textContent = `${placed} / ${items.length}`;
          fb.innerHTML = `<div class="fb ok"><strong>${pick(PRAISE)}</strong>${esc(item.label)} je na správném místě.</div>`;
          if (placed === items.length) roundDone();
        } else {
          missed.add(item.id);
          flash(zoneEl, 'flash-bad');
          flash(btn, 'shake');
          fb.innerHTML = `<div class="fb bad"><strong>Sem to nepatří.</strong>${esc(item.why)}</div>`;
          alive = ctx.mistake();
          if (!alive) container.querySelectorAll('button').forEach(b => { b.disabled = true; });
        }
      }

      function roundDone() {
        pool.hidden = true;
        const last = r === rounds.length - 1;
        fb.innerHTML = `
          <div class="fb ok"><strong>${last ? 'Hotovo!' : 'Část splněna!'}</strong>${esc(rd.explain)}</div>
          <div class="btn-row"><button class="btn" data-role="next">${last ? 'Dokončit misi ▶' : 'Další část ▶'}</button></div>`;
        const next = fb.querySelector('[data-role="next"]');
        next.focus();
        next.addEventListener('click', () => {
          if (last) ctx.finish({ correct, total });
          else { r++; showRound(); }
        });
      }

      // --- Zóny: klepnutí umístí vybranou položku ---
      container.querySelectorAll('.dd-zone').forEach(zone => {
        zone.addEventListener('click', () => {
          if (!alive) return;
          if (selected) place(selected, zone);
          else fb.innerHTML = '<div class="fb"><strong>Nejdřív vyber položku.</strong>Klepni na některou položku nahoře a pak sem.</div>';
        });
      });

      // --- Položky: tažení (Pointer Events = myš i dotyk) + klepnutí ---
      pool.querySelectorAll('.dd-item').forEach(btn => {
        btn.addEventListener('pointerdown', e => {
          if (!alive || e.button !== 0) return;
          drag = { btn, x: e.clientX, y: e.clientY, ghost: null, over: null };
          btn.setPointerCapture(e.pointerId);
        });

        btn.addEventListener('pointermove', e => {
          if (!drag || drag.btn !== btn) return;
          if (!drag.ghost) {
            // Tažení začne až po posunu o pár pixelů – jinak je to obyčejné klepnutí
            if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
            drag.ghost = btn.cloneNode(true);
            drag.ghost.classList.add('dd-ghost');
            drag.ghost.classList.remove('selected');
            document.body.appendChild(drag.ghost);
            btn.classList.add('dragging');
            select(null);
          }
          drag.ghost.style.left = e.clientX + 'px';
          drag.ghost.style.top = e.clientY + 'px';

          const under = document.elementFromPoint(e.clientX, e.clientY);
          const zone = under ? under.closest('.dd-zone') : null;
          if (drag.over && drag.over !== zone) drag.over.classList.remove('over');
          if (zone && container.contains(zone)) {
            zone.classList.add('over');
            drag.over = zone;
          } else {
            drag.over = null;
          }
        });

        const endDrag = e => {
          if (!drag || drag.btn !== btn) return;
          const d = drag;
          drag = null;
          if (!d.ghost) return;                    // nebylo to tažení, ale klepnutí
          d.ghost.remove();
          btn.classList.remove('dragging');
          if (d.over) d.over.classList.remove('over');
          suppressClick = true;                    // po tažení nechceme „klik“ = výběr
          setTimeout(() => { suppressClick = false; }, 50);
          if (e.type === 'pointerup' && d.over) place(btn, d.over);
        };
        btn.addEventListener('pointerup', endDrag);
        btn.addEventListener('pointercancel', endDrag);

        btn.addEventListener('click', () => {
          if (suppressClick || !alive) return;
          select(btn);
        });
      });
    }

    showRound();
  }
};
// ---------- Engine: SÍŤOVÝ SIMULÁTOR ----------
// data = {
//   nodes: [ { id, icon, label, name, x, y, labelTop? } ],   (souřadnice v ploše 600 × 360)
//   edges: [ ['a', 'b'], ... ],
//   steps: [
//     { type: 'pick', prompt, answer, why?: { id: text }, whyDefault?, explain },
//     { type: 'route', prompt, from, to, broken?: [ids], brokenWhy?, avoid?: { id: text }, explain },
//     { type: 'reassemble', prompt, pieces: [texty], paths: [[ids], ...], explain }
//   ]
// }
ENGINES.network = {
  render(container, data, ctx) {
    const NS = 'http://www.w3.org/2000/svg';
    const steps = data.steps;
    const nodeById = id => data.nodes.find(n => n.id === id);
    const nameOf = id => nodeById(id).name;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Seznam sousedů: kdo je s kým propojený
    const adj = {};
    data.nodes.forEach(n => { adj[n.id] = new Set(); });
    data.edges.forEach(([a, b]) => { adj[a].add(b); adj[b].add(a); });

    let s = 0;
    let correct = 0;
    let alive = true;
    let stepMistake = false;
    let handler = null;          // co se stane po kliknutí na uzel v aktuálním kroku

    const nodeSvg = n => `
      <g class="net-node" data-id="${n.id}" tabindex="0" role="button"
         aria-label="${esc(n.name)}" transform="translate(${n.x} ${n.y})">
        <circle r="30"></circle>
        <text class="net-emoji" y="10" text-anchor="middle">${n.icon}</text>
        <text class="net-label" y="${n.labelTop ? -42 : 52}" text-anchor="middle">${esc(n.label)}</text>
        <text class="net-mark" x="24" y="-20" text-anchor="middle"></text>
      </g>`;

    container.innerHTML = `
      <div class="net">
        <div class="quiz-head"><span class="pill" data-role="step"></span></div>
        <div class="bar thin"><div class="bar-fill" data-role="progress"></div></div>
        <h2 class="quiz-q" data-role="prompt"></h2>
        <div class="net-board">
          <svg class="net-svg" viewBox="0 0 600 360" role="group" aria-label="Schéma sítě">
            <g>
              ${data.edges.map(([a, b]) => {
                const A = nodeById(a), B = nodeById(b);
                return `<line class="net-edge" data-edge="${a}|${b}" x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}"></line>`;
              }).join('')}
            </g>
            <g>${data.nodes.map(nodeSvg).join('')}</g>
            <g class="net-packets-layer" data-role="packets"></g>
          </svg>
        </div>
        <div data-role="extra"></div>
        <div class="feedback" aria-live="polite"></div>
      </div>`;

    const svg = container.querySelector('svg');
    const packetsLayer = container.querySelector('[data-role="packets"]');
    const extra = container.querySelector('[data-role="extra"]');
    const fb = container.querySelector('.feedback');
    const nodeEl = id => container.querySelector(`.net-node[data-id="${id}"]`);
    const edgeEl = (a, b) =>
      container.querySelector(`[data-edge="${a}|${b}"]`) || container.querySelector(`[data-edge="${b}|${a}"]`);

    // --- Kliknutí a klávesnice na uzlech ---
    svg.addEventListener('click', e => {
      const g = e.target.closest('.net-node');
      if (g && handler && alive) handler(g.dataset.id);
    });
    svg.addEventListener('keydown', e => {
      const g = e.target.closest('.net-node');
      if (g && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        if (handler && alive) handler(g.dataset.id);
      }
    });

    // --- Pomocné funkce ---
    function info(msg) {
      fb.innerHTML = `<div class="fb info">${esc(msg)}</div>`;
    }

    function miss(msg) {
      stepMistake = true;
      fb.innerHTML = `<div class="fb bad"><strong>Tohle není ono.</strong>${esc(msg)}</div>`;
      alive = ctx.mistake();
      if (!alive) {
        handler = null;
        extra.querySelectorAll('button').forEach(b => { b.disabled = true; });
      }
    }

    function flashNode(id) {
      const el = nodeEl(id);
      el.classList.remove('flash-bad');
      void el.getBoundingClientRect();     // restart animace
      el.classList.add('flash-bad');
    }

    function resetVisuals() {
      container.querySelectorAll('.net-node').forEach(n => {
        n.classList.remove('in-path', 'current', 'ok', 'broken', 'flash-bad');
        n.querySelector('.net-mark').textContent = '';
      });
      container.querySelectorAll('.net-edge').forEach(e => e.classList.remove('active'));
      packetsLayer.innerHTML = '';
      extra.innerHTML = '';
    }

    function pathLength(path) {
      let len = 0;
      for (let i = 0; i < path.length - 1; i++) {
        const a = nodeById(path[i]), b = nodeById(path[i + 1]);
        len += Math.hypot(b.x - a.x, b.y - a.y);
      }
      return len;
    }

    // Animace paketu po cestě (vrací Promise, který se splní po doletu)
    function animateAlong(path, { delay = 0, speed = 240, label = '', numbered = false } = {}) {
      return new Promise(resolve => {
        if (reduced) { resolve(); return; }
        const pts = path.map(nodeById);
        const segs = [];
        for (let i = 0; i < pts.length - 1; i++) {
          segs.push(Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y));
        }
        const total = segs.reduce((a, b) => a + b, 0);
        const duration = (total / speed) * 1000;

        const g = document.createElementNS(NS, 'g');
        g.setAttribute('class', 'net-packet' + (numbered ? ' numbered' : ''));
        g.innerHTML = `<circle r="11"></circle>${label ? `<text y="4" text-anchor="middle">${esc(label)}</text>` : ''}`;
        g.style.opacity = '0';
        packetsLayer.appendChild(g);

        let start = null;
        function frame(t) {
          if (!container.isConnected) { resolve(); return; }
          if (start === null) start = t + delay;
          const elapsed = t - start;
          if (elapsed < 0) { requestAnimationFrame(frame); return; }
          g.style.opacity = '1';

          let d = Math.min(elapsed / duration, 1) * total;
          let i = 0;
          while (i < segs.length - 1 && d > segs[i]) { d -= segs[i]; i++; }
          const a = pts[i], b = pts[i + 1];
          const f = segs[i] ? Math.min(d / segs[i], 1) : 1;
          g.setAttribute('transform', `translate(${a.x + (b.x - a.x) * f} ${a.y + (b.y - a.y) * f})`);

          if (elapsed >= duration) { g.remove(); resolve(); return; }
          requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      });
    }

    function stepDone(st) {
      handler = null;
      if (!stepMistake) correct++;
      const last = s === steps.length - 1;
      fb.innerHTML = `
        <div class="fb ok"><strong>${stepMistake ? 'Zvládnuto!' : pick(PRAISE)}</strong>${esc(st.explain)}</div>
        <div class="btn-row"><button class="btn" data-role="next">${last ? 'Dokončit misi ▶' : 'Další úkol ▶'}</button></div>`;
      const next = fb.querySelector('[data-role="next"]');
      next.focus();
      next.addEventListener('click', () => {
        if (last) ctx.finish({ correct, total: steps.length });
        else { s++; showStep(); }
      });
    }

    // --- Typ kroku: NAJDI ZAŘÍZENÍ ---
    function setupPick(st) {
      const tried = new Set();
      handler = id => {
        if (id === st.answer) {
          nodeEl(id).classList.add('ok');
          stepDone(st);
        } else {
          flashNode(id);
          if (tried.has(id)) { info('Tohle už jsi zkoušel. Vyber jiné zařízení.'); return; }
          tried.add(id);
          miss((st.why && st.why[id]) || st.whyDefault || 'Tohle zařízení to nedělá. Zkus jiné.');
        }
      };
    }

    // --- Typ kroku: PROVEĎ PAKET ---
    function setupRoute(st) {
      const broken = st.broken || [];
      let path = [st.from];

      extra.innerHTML = `
        <div class="btn-row" style="margin-top:0">
          <button class="btn-ghost small-btn" data-role="undo">↩ Krok zpět</button>
          <button class="btn-ghost small-btn" data-role="restart">⟲ Začít znovu</button>
        </div>`;
      const undoBtn = extra.querySelector('[data-role="undo"]');
      const restartBtn = extra.querySelector('[data-role="restart"]');

      function draw() {
        container.querySelectorAll('.net-node').forEach(n => n.classList.remove('in-path', 'current'));
        container.querySelectorAll('.net-edge').forEach(e => e.classList.remove('active'));
        path.forEach(id => nodeEl(id).classList.add('in-path'));
        nodeEl(path[path.length - 1]).classList.add('current');
        for (let i = 0; i < path.length - 1; i++) edgeEl(path[i], path[i + 1]).classList.add('active');
        undoBtn.disabled = path.length < 2;
      }

      undoBtn.addEventListener('click', () => {
        if (path.length > 1) { path.pop(); draw(); info(`Paket je zpět u: ${nameOf(path[path.length - 1])}.`); }
      });
      restartBtn.addEventListener('click', () => {
        path = [st.from]; draw(); info(`Začni znovu u: ${nameOf(st.from)}.`);
      });

      handler = id => {
        const cur = path[path.length - 1];
        if (id === cur) return;
        if (path.includes(id)) {
          info('Tímhle zařízením už paket prošel. Chceš-li se vrátit, použij „Krok zpět“.');
          return;
        }
        if (!adj[cur].has(id)) {
          info(`Mezi „${nameOf(cur)}“ a „${nameOf(id)}“ nevede přímé spojení. Vyber zařízení propojené čarou.`);
          return;
        }
        if (broken.includes(id)) {
          flashNode(id);
          miss(st.brokenWhy || 'Tohle zařízení je mimo provoz – paket přes něj neprojde.');
          return;
        }
        path.push(id);
        draw();
        if (st.avoid && st.avoid[id]) { info(st.avoid[id]); return; }
        if (id === st.to) {
          handler = null;
          undoBtn.disabled = true;
          restartBtn.disabled = true;
          info('Paket je na cestě… 📦');
          animateAlong(path, { speed: 320 }).then(() => {
            if (container.isConnected) stepDone(st);
          });
        } else {
          info(`Paket je u: ${nameOf(id)}. Kam dál?`);
        }
      };

      draw();
      info(`Paket je u: ${nameOf(st.from)}. Klikni na další zařízení po cestě.`);
    }

    // --- Typ kroku: POSKLÁDEJ PAKETY ---
    function setupReassemble(st) {
      const n = st.pieces.length;
      let order = shuffle([...Array(n).keys()]);           // pořadí, v jakém pakety dorazí
      if (order.every((v, i) => v === i)) order.reverse(); // nikdy ne hned správně
      info('Pakety letí sítí… 📦📦📦');

      const arrivals = order.map((pi, k) => {
        const path = st.paths[pi % st.paths.length];
        const duration = (pathLength(path) / 240) * 1000;
        const arriveAt = 2800 + k * 450;
        return animateAlong(path, {
          delay: Math.max(0, arriveAt - duration),
          speed: 240,
          label: String(pi + 1),
          numbered: true
        });
      });

      Promise.all(arrivals).then(() => {
        if (!container.isConnected || !alive) return;
        let nextExpected = 0;
        extra.innerHTML = `
          <p class="small muted" style="margin:0">Pakety dorazily v tomhle pořadí. Klepej na ně podle pořadových čísel:</p>
          <div class="net-packets">
            ${order.map(pi => `
              <button class="dd-item" data-p="${pi}">📦 č. ${pi + 1} <span class="mono">„${esc(st.pieces[pi])}“</span></button>`).join('')}
          </div>
          <div class="net-message mono" data-role="msg" aria-live="polite"></div>`;
        info('Všechny pakety dorazily. Poskládej zprávu!');
        const msgEl = extra.querySelector('[data-role="msg"]');

        extra.querySelectorAll('[data-p]').forEach(btn => {
          btn.addEventListener('click', () => {
            if (!alive) return;
            const pi = Number(btn.dataset.p);
            if (pi === nextExpected) {
              btn.disabled = true;
              btn.style.opacity = '0.35';
              msgEl.textContent += st.pieces[pi];
              nextExpected++;
              if (nextExpected === n) stepDone(st);
              else info(`Správně! Teď hledej paket č. ${nextExpected + 1}.`);
            } else {
              miss(`Teď je na řadě paket č. ${nextExpected + 1}. Pakety se skládají podle pořadových čísel v hlavičce.`);
            }
          });
        });
      });
    }

    // --- Zobrazení kroku ---
    function showStep() {
      const st = steps[s];
      resetVisuals();
      stepMistake = false;
      handler = null;
      container.querySelector('[data-role="step"]').textContent = `Úkol ${s + 1} / ${steps.length}`;
      container.querySelector('[data-role="progress"]').style.width = (s / steps.length) * 100 + '%';
      container.querySelector('[data-role="prompt"]').textContent = st.prompt;
      fb.innerHTML = '';

      (st.broken || []).forEach(id => {
        nodeEl(id).classList.add('broken');
        nodeEl(id).querySelector('.net-mark').textContent = '❌';
      });

      if (st.type === 'pick') setupPick(st);
      else if (st.type === 'route') setupRoute(st);
      else if (st.type === 'reassemble') setupReassemble(st);
    }

    showStep();
  }
};
// ---------- Pomocné funkce pro hesla ----------
const COMMON_PASSWORDS = [
  '123456', '12345', '123456789', '12345678', '1234567890', '111111', '000000',
  'password', 'password1', 'p@ssw0rd', 'heslo', 'heslo123', 'qwerty', 'qwertz', 'qwertz123',
  'abc123', 'admin', 'iloveyou', 'welcome', 'monkey', 'dragon', 'football',
  'letmein', 'minecraft', 'asdfgh', 'kocicka', 'pejsek', 'ahoj', 'ahoj123'
];
const GUESSES_PER_SECOND = 1e10;   // výkonný útočník: 10 miliard pokusů za sekundu
const YEAR = 31557600;             // počet sekund v roce
const WORD_PLUS_NUMBER = /^[A-Za-zÀ-ž]+[0-9]{1,4}[!.?#]?$/;

// Odhad počtu pokusů, které útočník potřebuje (zjednodušený model pro výuku)
function pwGuesses(pw) {
  if (!pw) return 0;
  if (COMMON_PASSWORDS.includes(pw.toLowerCase())) return 1000;

  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 33;
  let guesses = Math.pow(pool, pw.length);

  // Heslová fráze: útočník zkouší kombinace slov ze slovníku (~10 000 slov)
  const words = pw.split(/[-_ .]+/).filter(Boolean);
  const isPhrase = words.length >= 3 &&
    /^[a-záčďéěíňóřšťúůýž]+([-_ .][a-záčďéěíňóřšťúůýž]+)+$/i.test(pw);
  if (isPhrase) guesses = Math.min(guesses, Math.pow(10000, words.length));

  // Vzory, které útočníci zkoušejí jako první
  if (WORD_PLUS_NUMBER.test(pw)) guesses = Math.min(guesses, 1e9);
  if (/^[0-9]+$/.test(pw)) guesses = Math.min(guesses, Math.pow(10, pw.length));
  if (/(.)\1{2,}/.test(pw)) guesses /= 1e3;
  if (/(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|qwer|wert|asdf|yxcv)/i.test(pw)) guesses /= 1e4;

  return Math.max(guesses, 1);
}

function pwSeconds(pw) {
  return pwGuesses(pw) / GUESSES_PER_SECOND;
}

function czPlural(n, one, few, many) {
  if (n === 1) return one;
  if (n >= 2 && n <= 4) return few;
  return many;
}

function fmtCrackTime(sec) {
  if (sec < 1) return 'okamžitě';
  const units = [
    [60,    'sekunda', 'sekundy', 'sekund', 1],
    [3600,  'minuta',  'minuty',  'minut',  60],
    [86400, 'hodina',  'hodiny',  'hodin',  3600],
    [YEAR,  'den',     'dny',     'dní',    86400]
  ];
  for (const [limit, one, few, many, div] of units) {
    if (sec < limit) {
      const n = Math.max(1, Math.round(sec / div));
      return `${n} ${czPlural(n, one, few, many)}`;
    }
  }
  const years = sec / YEAR;
  if (years < 1000) {
    const n = Math.max(1, Math.round(years));
    return `${n} ${czPlural(n, 'rok', 'roky', 'let')}`;
  }
  if (years < 1e6) {
    const n = Math.round(years / 1000);
    return `${n} ${czPlural(n, 'tisíc', 'tisíce', 'tisíc')} let`;
  }
  if (years < 1e9) {
    const n = Math.round(years / 1e6);
    return `${n} ${czPlural(n, 'milion', 'miliony', 'milionů')} let`;
  }
  return 'víc než miliarda let';
}

function pwLevel(sec) {
  if (sec < 3600)        return { name: 'Velmi slabé',       cls: 'bad',   pct: 10 };
  if (sec < YEAR)        return { name: 'Slabé',             cls: 'warn',  pct: 35 };
  if (sec < YEAR * 1000) return { name: 'Dobré',             cls: 'okish', pct: 65 };
  if (sec < YEAR * 1e6)  return { name: 'Silné',             cls: 'ok',    pct: 85 };
  return                        { name: 'Nepřelomitelné 💪', cls: 'ok',    pct: 100 };
}

// ---------- Engine: TESTER HESLA ----------
// data = { badge?, badgeSeconds?, steps: [
//   { type: 'compare', a, b, better: 'a' | 'b', whyWrong, explain },
//   { type: 'build', prompt, start?, goalSeconds, goalText, minWords?, explain }
// ] }
ENGINES.password = {
  render(container, data, ctx) {
    const steps = data.steps;
    let s = 0;
    let correct = 0;
    let alive = true;

    function shell(body) {
      container.innerHTML = `
        <div class="pw">
          <div class="quiz-head"><span class="pill">Úkol ${s + 1} / ${steps.length}</span></div>
          <div class="bar thin"><div class="bar-fill" style="width:${(s / steps.length) * 100}%"></div></div>
          ${body}
          <div class="feedback" aria-live="polite"></div>
        </div>`;
      return container.querySelector('.feedback');
    }

    function done(fb, firstTry, explain) {
      if (firstTry) correct++;
      const last = s === steps.length - 1;
      fb.innerHTML = `
        <div class="fb ok"><strong>${firstTry ? pick(PRAISE) : 'Zvládnuto!'}</strong>${esc(explain)}</div>
        <div class="btn-row"><button class="btn" data-role="next">${last ? 'Dokončit misi ▶' : 'Další úkol ▶'}</button></div>`;
      const next = fb.querySelector('[data-role="next"]');
      next.focus();
      next.addEventListener('click', () => {
        if (last) ctx.finish({ correct, total: steps.length });
        else { s++; show(); }
      });
    }

    // --- Které heslo je silnější? ---
    function showCompare(st) {
      const pair = shuffle([{ key: 'a', pw: st.a }, { key: 'b', pw: st.b }]);
      const fb = shell(`
        <h2 class="quiz-q">Které heslo je silnější?</h2>
        <div class="pw-compare">
          ${pair.map(p => `
            <button class="pw-card" data-key="${p.key}">
              <span class="pw-word">${esc(p.pw)}</span>
              <span class="pw-time" hidden></span>
            </button>`).join('')}
        </div>`);

      let firstTry = true;
      const cards = [...container.querySelectorAll('.pw-card')];
      const reveal = card => {
        const t = card.querySelector('.pw-time');
        t.textContent = `⏱️ Prolomení: ${fmtCrackTime(pwSeconds(st[card.dataset.key]))}`;
        t.hidden = false;
      };

      cards.forEach(card => {
        card.addEventListener('click', () => {
          if (!alive) return;
          reveal(card);
          if (card.dataset.key === st.better) {
            card.classList.add('correct');
            cards.forEach(c => { c.disabled = true; reveal(c); });
            done(fb, firstTry, st.explain);
          } else {
            firstTry = false;
            card.classList.add('wrong');
            card.disabled = true;
            fb.innerHTML = `<div class="fb bad"><strong>Tohle je slabší.</strong>${esc(st.whyWrong)}</div>`;
            alive = ctx.mistake();
            if (!alive) cards.forEach(c => { c.disabled = true; });
          }
        });
      });
    }

    // --- Živý tester: vytvoř heslo, které splní cíl ---
    function showBuild(st) {
      const fb = shell(`
        <h2 class="quiz-q">${esc(st.prompt)}</h2>
        <label for="pw-in" class="small muted">Heslo</label>
        <input id="pw-in" class="pw-input" type="text" maxlength="64"
               autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(st.start || '')}">
        <div class="pw-meter"><div class="pw-meter-fill"></div></div>
        <div class="pw-result">
          <span>Síla: <b data-role="level">–</b></span>
          <span>Prolomení: <b data-role="time">–</b></span>
        </div>
        <div class="pw-goal" data-role="goal"></div>
        <p class="small muted" style="margin:0">Splnit musíš jen cíl – body níže jsou rady.</p>
        <ul class="pw-checks" data-role="checks"></ul>
        <p class="small muted">🔒 Heslo se nikam neukládá ani neodesílá. Přesto sem nepiš své skutečné heslo!</p>
        <button class="btn" data-role="done" disabled>Hotovo ✔</button>`);

      const input = container.querySelector('#pw-in');
      const fill = container.querySelector('.pw-meter-fill');
      const levelEl = container.querySelector('[data-role="level"]');
      const timeEl = container.querySelector('[data-role="time"]');
      const goalEl = container.querySelector('[data-role="goal"]');
      const checksEl = container.querySelector('[data-role="checks"]');
      const doneBtn = container.querySelector('[data-role="done"]');

      function update() {
        const pw = input.value;
        const sec = pwSeconds(pw);
        const lvl = pw ? pwLevel(sec) : null;
        fill.style.width = (lvl ? lvl.pct : 0) + '%';
        fill.className = 'pw-meter-fill ' + (lvl ? lvl.cls : '');
        levelEl.textContent = lvl ? lvl.name : '–';
        timeEl.textContent = pw ? fmtCrackTime(sec) : '–';

        const words = pw.split(/[-_ .]+/).filter(w => w.length >= 2).length;
        const checks = [
          [pw.length >= 12, 'Aspoň 12 znaků'],
          [/[a-z]/.test(pw) && /[A-Z]/.test(pw), 'Malá i velká písmena'],
          [/[0-9]/.test(pw) || /[^a-zA-Z0-9]/.test(pw), 'Číslice nebo speciální znak'],
          [pw.length > 0 && !COMMON_PASSWORDS.includes(pw.toLowerCase()), 'Není mezi nejčastějšími hesly'],
          [pw.length > 0 && !WORD_PLUS_NUMBER.test(pw), 'Není to jen „slovo + číslo“']
        ];
        if (st.minWords) {
          checks.unshift([words >= st.minWords, `Aspoň ${st.minWords} slov oddělených pomlčkou (${words}/${st.minWords})`]);
        }
        checksEl.innerHTML = checks
          .map(([ok, t]) => `<li class="${ok ? 'yes' : 'no'}">${ok ? '✓' : '○'} ${esc(t)}</li>`)
          .join('');

        const met = sec >= st.goalSeconds && (!st.minWords || words >= st.minWords);
        goalEl.classList.toggle('met', met);
        goalEl.textContent = `${met ? '✅' : '🎯'} Cíl: ${st.goalText}`;
        doneBtn.disabled = !met;

        if (data.badge && data.badgeSeconds && sec >= data.badgeSeconds) awardBadge(data.badge);
      }

      input.addEventListener('input', update);
      doneBtn.addEventListener('click', () => {
        input.disabled = true;
        doneBtn.hidden = true;
        done(fb, true, st.explain);
      });
      update();
      input.focus();
    }

    function show() {
      const st = steps[s];
      if (st.type === 'compare') showCompare(st);
      else showBuild(st);
    }

    show();
  }
};

// ---------- Engine: HOTSPOT (najdi problém) ----------
// data = { kind: 'email' | 'phone', task, title?, badge?, explain, parts: [
//   { id, area?: 'head' | 'body' | 'foot', label?, text, sub?, style?, plain?,
//     spot?: { name, why, fix?: { q, options: [ { t, ok?, why? } ] } },
//     safe?: 'vysvětlení, proč tu problém není' } ] }
// Skóre: počet rizik minus počet chyb.
ENGINES.hotspot = {
  render(container, data, ctx) {
    const spots = data.parts.filter(p => p.spot);
    const total = spots.length;
    const found = new Set();
    const smooth = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    let mistakes = 0;
    let pending = null;     // riziko, ke kterému se právě volí opatření
    let alive = true;

    const partHtml = p => {
      const inner = `
        ${p.label ? `<span class="hs-label">${esc(p.label)}</span>` : ''}
        <span class="hs-text">${esc(p.text)}</span>
        ${p.sub ? `<span class="hs-sub">${esc(p.sub)}</span>` : ''}`;
      return p.plain
        ? `<div class="hs-plain hs-${p.style || 'text'}">${inner}</div>`
        : `<button class="hs-part hs-${p.style || 'text'}" data-id="${p.id}">${inner}<span class="hs-check" aria-hidden="true">✓</span></button>`;
    };
    const area = a => data.parts.filter(p => (p.area || 'body') === a).map(partHtml).join('');

    const scene = data.kind === 'phone'
      ? `<div class="hs-scene hs-phone">
           <div class="hs-statusbar"><span>9:41</span><span>📶 🔋</span></div>
           <div class="hs-phone-title">${esc(data.title || '')}</div>
           <div class="hs-rows">${area('body')}</div>
         </div>`
      : `<div class="hs-scene hs-email">
           <div class="hs-email-head">${area('head')}</div>
           <div class="hs-email-body">${area('body')}</div>
           <div class="hs-email-foot">${area('foot')}</div>
         </div>`;

    container.innerHTML = `
      <div class="hs">
        <div class="quiz-head">
          <span class="pill" data-role="count">Odhaleno 0 / ${total}</span>
          <button class="btn-ghost small-btn" data-role="hint">💡 Ukaž mi jedno (−${XP_RULES.hintCost} XP)</button>
        </div>
        <div class="bar thin"><div class="bar-fill" data-role="progress"></div></div>
        <h2 class="quiz-q">${esc(data.task)}</h2>
        ${scene}
        <div class="feedback" aria-live="polite"></div>
        <div class="card hs-found" data-role="found" hidden>
          <strong>Odhalená rizika</strong>
          <ol></ol>
        </div>
      </div>`;

    const fb = container.querySelector('.feedback');
    const hintBtn = container.querySelector('[data-role="hint"]');
    const countEl = container.querySelector('[data-role="count"]');
    const progressEl = container.querySelector('[data-role="progress"]');
    const foundBox = container.querySelector('[data-role="found"]');

    function info(msg) {
      fb.innerHTML = `<div class="fb info">${esc(msg)}</div>`;
    }

    function flash(el, cls) {
      el.classList.remove(cls);
      void el.offsetWidth;
      el.classList.add(cls);
    }

    function disableAll() {
      container.querySelectorAll('button').forEach(b => { b.disabled = true; });
    }

    function mistake() {
      mistakes++;
      alive = ctx.mistake();
      if (!alive) disableAll();
    }

    function markFound(p, btn, fixText) {
      found.add(p.id);
      btn.classList.add('hs-found-part');
      countEl.textContent = `Odhaleno ${found.size} / ${total}`;
      progressEl.style.width = (found.size / total) * 100 + '%';

      const li = document.createElement('li');
      li.innerHTML = `<b>${esc(p.spot.name)}</b> – ${esc(fixText ? 'opatření: ' + fixText : p.spot.why)}`;
      foundBox.querySelector('ol').appendChild(li);
      foundBox.hidden = false;

      if (found.size === total) { allFound(); return; }
      fb.innerHTML = `<div class="fb ok"><strong>${pick(PRAISE)} 🚩 ${esc(p.spot.name)}</strong>${esc(fixText ? 'Opatření: ' + fixText + '.' : p.spot.why)}</div>`;
    }

    function askFix(p, btn) {
      pending = p;
      btn.classList.add('hs-pending');
      const opts = shuffle(p.spot.fix.options);
      fb.innerHTML = `
        <div class="fb info"><strong>🚩 Riziko: ${esc(p.spot.name)}</strong>${esc(p.spot.why)}</div>
        <p style="margin:12px 0 8px;font-weight:700">${esc(p.spot.fix.q)}</p>
        <div class="options">
          ${opts.map((o, k) => `<button class="option" data-k="${k}">${esc(o.t)}</button>`).join('')}
        </div>
        <div data-role="fixfb"></div>`;
      const fixfb = fb.querySelector('[data-role="fixfb"]');

      fb.querySelectorAll('.option').forEach(ob => {
        ob.addEventListener('click', () => {
          if (!alive) return;
          const o = opts[Number(ob.dataset.k)];
          if (o.ok) {
            pending = null;
            btn.classList.remove('hs-pending');
            markFound(p, btn, o.t);
          } else {
            ob.classList.add('wrong');
            ob.disabled = true;
            fixfb.innerHTML = `<div class="fb bad" style="margin-top:10px"><strong>To riziko nevyřeší.</strong>${esc(o.why || 'Zkus jiné opatření.')}</div>`;
            mistake();
          }
        });
      });
      fb.scrollIntoView({ behavior: smooth, block: 'nearest' });
    }

    function allFound() {
      if (data.badge) awardBadge(data.badge);
      hintBtn.disabled = true;
      fb.innerHTML = `
        <div class="fb ok"><strong>Všechno odhaleno! 🎉</strong>${esc(data.explain)}</div>
        <div class="btn-row"><button class="btn" data-role="next">Dokončit misi ▶</button></div>`;
      const next = fb.querySelector('[data-role="next"]');
      next.focus();
      next.addEventListener('click', () => ctx.finish({ correct: Math.max(0, total - mistakes), total }));
    }

    container.querySelectorAll('.hs-part').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!alive) return;
        const p = data.parts.find(x => x.id === btn.dataset.id);
        if (pending) {
          info('Nejdřív vyber opatření k riziku, které jsi právě našel.');
          fb.scrollIntoView({ behavior: smooth, block: 'nearest' });
          return;
        }
        if (found.has(p.id)) { info('Tohle už máš odhalené. Hledej dál!'); return; }

        if (!p.spot) {
          flash(btn, 'hs-wrong');
          fb.innerHTML = `<div class="fb bad"><strong>Tady problém není.</strong>${esc(p.safe || 'Tohle je v pořádku. Hledej jinde.')}</div>`;
          mistake();
          fb.scrollIntoView({ behavior: smooth, block: 'nearest' });
          return;
        }
        if (p.spot.fix) askFix(p, btn);
        else {
          markFound(p, btn);
          fb.scrollIntoView({ behavior: smooth, block: 'nearest' });
        }
      });
    });

    hintBtn.addEventListener('click', () => {
      if (!alive || pending) return;
      const left = spots.filter(p => !found.has(p.id));
      if (!left.length || !ctx.useHint()) return;
      mistakes++;   // ukázané riziko se nepočítá do skóre (ale baterku nebere)
      const el = container.querySelector(`.hs-part[data-id="${pick(left).id}"]`);
      flash(el, 'hs-hint');
      el.scrollIntoView({ behavior: smooth, block: 'center' });
    });
  }
};
// ---------- Engine: VĚTVENÝ DIALOG ----------
// data = {
//   cast: { id: { name, icon } },          (hráč 'me' se doplní automaticky)
//   start: 'n1', badge?, explain,
//   nodes: {
//     n1: { lines: [ { who, text } ], prompt?, choices: [
//       { t, grade: 'strong' | 'weak' | 'bad', why, reply?: [ { who, text } ], next? } ] },
//     end: { lines: [ ... ], end: true }
//   }
// }
// strong = posune rozhovor na uzel „next“
// weak   = bez trestu, postava zareaguje a vybíráš znovu
// bad    = zavádějící argument: stojí baterku, postava zareaguje a vybíráš znovu
const GRADE_INFO = {
  strong: { tag: '💪 Silný argument',      cls: 'ok' },
  weak:   { tag: '🤔 Slabý argument',      cls: 'warn' },
  bad:    { tag: '🚫 Zavádějící argument', cls: 'bad' }
};

ENGINES.dialog = {
  render(container, data, ctx) {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const cast = Object.assign({}, data.cast, {
      me: { name: state.player.name, icon: state.player.avatar }
    });
    let decisions = 0;
    let correct = 0;
    let alive = true;
    const seen = new Set();       // uzly, ve kterých už hráč volil
    const firstTry = {};          // uzel → zda zatím nebyla chyba
    const tried = {};             // uzel → indexy vyzkoušených odpovědí
    const orderCache = {};        // uzel → zamíchané pořadí odpovědí

    container.innerHTML = `
      <div class="dlg">
        <div class="quiz-head"><span class="pill" data-role="score">Silné argumenty: 0 / 0</span></div>
        <div class="dlg-log" data-role="log" aria-live="polite"></div>
        <div class="dlg-choices" data-role="choices"></div>
      </div>`;

    const log = container.querySelector('[data-role="log"]');
    const choicesEl = container.querySelector('[data-role="choices"]');
    const scoreEl = container.querySelector('[data-role="score"]');

    const wait = ms => new Promise(resolve => setTimeout(resolve, reduced ? 0 : ms));
    const updateScore = () => { scoreEl.textContent = `Silné argumenty: ${correct} / ${decisions}`; };

    function bubble(line, extraHtml = '') {
      const who = cast[line.who] || { name: '?', icon: '💬' };
      const div = document.createElement('div');
      div.className = 'dlg-msg' + (line.who === 'me' ? ' me' : '') + (line.who === 'glitch' ? ' glitch' : '');
      div.innerHTML = `
        <span class="dlg-avatar" aria-hidden="true">${who.icon}</span>
        <div class="dlg-bubble">
          <span class="dlg-name">${esc(who.name)}</span>
          <p>${esc(line.text)}</p>
          ${extraHtml}
        </div>`;
      log.appendChild(div);
      div.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
      return div;
    }

    // Postavy „píšou“ zprávy postupně
    async function say(lines) {
      for (const line of lines || []) {
        if (!container.isConnected) return;
        const typing = document.createElement('div');
        typing.className = 'dlg-typing';
        typing.textContent = '•••';
        log.appendChild(typing);
        await wait(550);
        typing.remove();
        if (!container.isConnected) return;
        bubble(line);
        await wait(250);
      }
    }

    async function goTo(id) {
      const node = data.nodes[id];
      await say(node.lines);
      if (!container.isConnected || !alive) return;
      if (node.end) finishDialog();
      else showChoices(id, node);
    }

    function showChoices(id, node) {
      if (!seen.has(id)) {
        seen.add(id);
        decisions++;
        firstTry[id] = true;
        tried[id] = new Set();
        orderCache[id] = shuffle(node.choices.map((_, i) => i));
        updateScore();
      }
      choicesEl.innerHTML = `
        <p class="small muted" style="margin:0">${esc(node.prompt || 'Co odpovíš?')}</p>
        ${orderCache[id].map(i => `
          <button class="option" data-i="${i}" ${tried[id].has(i) ? 'disabled' : ''}>${esc(node.choices[i].t)}</button>`).join('')}`;
      choicesEl.querySelectorAll('[data-i]').forEach(btn => {
        btn.addEventListener('click', () => choose(id, node, Number(btn.dataset.i)));
      });
      choicesEl.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
    }

    async function choose(id, node, i) {
      if (!alive) return;
      const c = node.choices[i];
      const g = GRADE_INFO[c.grade];
      choicesEl.innerHTML = '';
      bubble({ who: 'me', text: c.t },
        `<span class="dlg-grade ${g.cls}">${g.tag}</span>${c.why ? `<span class="dlg-why">${esc(c.why)}</span>` : ''}`);

      if (c.grade === 'strong') {
        if (firstTry[id]) { correct++; updateScore(); }
        await say(c.reply);
        if (container.isConnected) goTo(c.next);
        return;
      }

      firstTry[id] = false;
      tried[id].add(i);
      if (c.grade === 'bad') alive = ctx.mistake();
      await say(c.reply);
      if (!alive || !container.isConnected) return;
      showChoices(id, node);
    }

    function finishDialog() {
      const perfect = correct === decisions;
      if (perfect && data.badge) awardBadge(data.badge);
      choicesEl.innerHTML = `
        <div class="fb ok"><strong>Rozhovor dokončen!${perfect ? ' Samé silné argumenty 💪' : ''}</strong>${esc(data.explain)}</div>
        <div class="btn-row"><button class="btn" data-role="next">Dokončit misi ▶</button></div>`;
      const next = choicesEl.querySelector('[data-role="next"]');
      next.focus();
      next.addEventListener('click', () => ctx.finish({ correct, total: decisions }));
    }

    goTo(data.start);
  }
};
// ===== 5. RESULTS – kód výsledků a učitelský pohled ==========

const RESULT_SALT = 'restart-9trida-2026';
const RESULT_RE = /RESTART-([A-Za-z0-9_-]+)-([0-9A-Fa-f]{8})(?![A-Za-z0-9_-])/g;
const TEACHER_KEY = 'restart_teacher';

// Jednoduchý kontrolní součet (FNV-1a). Není to šifra – jen odhalí ruční úpravu kódu.
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

// Base64 s podporou češtiny: obyčejné btoa('Novák') by spadlo, proto nejdřív UTF-8
function toBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64) {
  let s = b64.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function makeResultCode(name, cls) {
  const m = {};
  Object.entries(state.missions).forEach(([id, r]) => {
    if (r.done) m[id] = [r.best, r.total];
  });
  const payload = {
    v: 1,
    n: name,
    t: cls,
    x: state.xp,
    b: state.badges,
    m,
    d: new Date().toISOString().slice(0, 10)
  };
  const json = JSON.stringify(payload);
  return `RESTART-${toBase64Url(json)}-${fnv1a(RESULT_SALT + json)}`;
}

// Data z kódu jsou cizí vstup – vše převedeme na bezpečné typy a délky
function cleanResult(p) {
  const str = (v, max) => String(v ?? '').slice(0, max);
  const missions = {};
  if (p.m && typeof p.m === 'object') {
    Object.entries(p.m).forEach(([id, arr]) => {
      if (Array.isArray(arr)) missions[str(id, 5)] = [Number(arr[0]) || 0, Number(arr[1]) || 0];
    });
  }
  return {
    name: str(p.n, 40),
    cls: str(p.t, 10),
    xp: Number(p.x) || 0,
    badges: Array.isArray(p.b) ? p.b.length : 0,
    missions,
    date: str(p.d, 10)
  };
}

function parseResultCodes(text) {
  const out = [];
  for (const match of text.matchAll(RESULT_RE)) {
    try {
      const json = fromBase64Url(match[1]);
      const result = cleanResult(JSON.parse(json));
      result.valid = fnv1a(RESULT_SALT + json) === match[2].toUpperCase();
      out.push(result);
    } catch (e) {
      out.push({ broken: true });
    }
  }
  return out;
}

function sectorStats(result, sector) {
  let best = 0, total = 0, done = 0;
  sector.missions.forEach(mi => {
    const r = result.missions[mi.id];
    if (r) { best += r[0]; total += r[1]; done++; }
  });
  return { done, count: sector.missions.length, pct: total ? Math.round((best / total) * 100) : null };
}

function buildTeacherRows(results) {
  // Když žák poslal víc kódů, necháme ten s nejvyšším XP (nejnovější postup)
  const byStudent = new Map();
  results.filter(r => !r.broken).forEach(r => {
    const key = (r.name + '|' + r.cls).toLowerCase();
    const prev = byStudent.get(key);
    if (!prev || r.xp >= prev.xp) byStudent.set(key, r);
  });

  return [...byStudent.values()]
    .map(r => {
      const sectors = SECTORS.map(s => sectorStats(r, s));
      let weak = '–';
      let min = 101;
      sectors.forEach((st, i) => {
        if (st.pct !== null && st.pct < min) { min = st.pct; weak = SECTORS[i].title; }
      });
      if (min === 100) weak = '–';
      return Object.assign({}, r, { sectors, weak });
    })
    .sort((a, b) => a.cls.localeCompare(b.cls, 'cs') || a.name.localeCompare(b.name, 'cs'));
}

// ---------- Karta v profilu žáka ----------
function resultsCardHtml() {
  const rep = state.report || {};
  return `
    <div class="card form" style="max-width:none">
      <p style="margin:0">Vygeneruj kód se svými výsledky a pošli ho učiteli (třeba do Teams nebo Classroomu).</p>
      <div class="report-grid">
        <div>
          <label for="rep-name">Jméno a příjmení</label>
          <input id="rep-name" type="text" maxlength="40" autocomplete="off" value="${esc(rep.name || '')}">
        </div>
        <div>
          <label for="rep-cls">Třída</label>
          <input id="rep-cls" type="text" maxlength="10" autocomplete="off" placeholder="např. 9.A" value="${esc(rep.cls || '')}">
        </div>
      </div>
      <p class="form-error bad" data-role="rep-err" hidden></p>
      <div><button class="btn" id="rep-btn">📤 Vygenerovat kód výsledků</button></div>
      <div data-role="rep-out" hidden style="display:grid;gap:8px">
        <label for="rep-code">Tvůj kód</label>
        <textarea id="rep-code" class="codes-input" rows="3" readonly></textarea>
        <div><button class="btn-ghost" id="copy-btn">📋 Kopírovat</button></div>
        <p class="small muted" style="margin:0">Kód obsahuje tvoje jméno, třídu a výsledky. Pošli ho jen učiteli.</p>
      </div>
    </div>`;
}

function bindResultsCard() {
  $('#rep-btn').addEventListener('click', () => {
    const name = $('#rep-name').value.trim();
    const cls = $('#rep-cls').value.trim();
    const err = $('[data-role="rep-err"]');
    if (!name || !cls) {
      err.textContent = 'Vyplň jméno i třídu, ať učitel ví, čí výsledky to jsou.';
      err.hidden = false;
      return;
    }
    err.hidden = true;
    state.report = { name, cls };
    saveState();
    $('#rep-code').value = makeResultCode(name, cls);
    $('[data-role="rep-out"]').hidden = false;
    $('#rep-code').scrollIntoView({ block: 'nearest' });
  });

  $('#copy-btn').addEventListener('click', async () => {
    const ta = $('#rep-code');
    try {
      await navigator.clipboard.writeText(ta.value);
    } catch (e) {
      ta.select();                       // záložní způsob pro starší prohlížeče
      document.execCommand('copy');
    }
    toast('📋 Kód zkopírován! Teď ho pošli učiteli.');
  });
}

// ---------- Učitelský pohled ----------
function renderTeacher() {
  let saved = '';
  try { saved = localStorage.getItem(TEACHER_KEY) || ''; } catch (e) { /* nic */ }

  app.innerHTML = `
    <section class="screen">
      <a href="#mapa" class="back">← Zpět</a>
      <p class="eyebrow">Pro učitele</p>
      <h1>Výsledky třídy</h1>
      <p class="lead">Vložte kódy, které vám žáci poslali. Můžete vložit i celou zkopírovanou konverzaci z Teams – aplikace si kódy najde sama.</p>
      <div class="card form" style="max-width:none">
        <label for="codes">Kódy výsledků</label>
        <textarea id="codes" class="codes-input" rows="6" placeholder="RESTART-…">${esc(saved)}</textarea>
        <div class="btn-row" style="margin-top:4px">
          <button class="btn" id="load-btn">📊 Zobrazit výsledky</button>
          <button class="btn-ghost" id="csv-btn" disabled>⬇️ Export do CSV</button>
          <button class="btn-ghost danger" id="clear-btn">Vymazat</button>
        </div>
      </div>
      <div id="teacher-out"></div>
    </section>`;

  let rows = [];

  function show() {
    const text = $('#codes').value;
    try { localStorage.setItem(TEACHER_KEY, text); } catch (e) { /* nic */ }
    const results = parseResultCodes(text);
    const broken = results.filter(r => r.broken).length;
    rows = buildTeacherRows(results);
    $('#csv-btn').disabled = rows.length === 0;

    const out = $('#teacher-out');
    if (!results.length) {
      out.innerHTML = '<div class="card" style="margin-top:16px">V textu jsem nenašel žádný kód začínající „RESTART-“.</div>';
      return;
    }

    const tampered = rows.filter(r => !r.valid).length;
    const avg = SECTORS.map((s, i) => {
      const vals = rows.map(r => r.sectors[i].pct).filter(v => v !== null);
      return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    });
    const cell = pct => pct === null ? '<td>–</td>' : `<td class="${pct < 60 ? 'low' : ''}">${pct} %</td>`;

    out.innerHTML = `
      <div class="stats">
        <div class="stat"><b>${rows.length}</b><span>žáků</span></div>
        <div class="stat"><b>${rows.filter(r => r.sectors[SECTORS.length - 1].done).length}</b><span>dokončilo finále</span></div>
        <div class="stat"><b>${tampered}</b><span>upravených kódů ⚠️</span></div>
        <div class="stat"><b>${broken}</b><span>nečitelných kódů</span></div>
      </div>
      <div class="table-wrap">
        <table class="results-table">
          <thead>
            <tr>
              <th>Žák</th><th>Třída</th><th>Level</th><th>XP</th>
              ${SECTORS.map(s => `<th>${s.icon} ${esc(s.boss ? 'Finále' : 'S' + s.id)}</th>`).join('')}
              <th>Odznaky</th><th>Slabé místo</th><th>Datum</th><th>Kontrola</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(r => `
              <tr class="${r.valid ? '' : 'tampered'}">
                <td>${esc(r.name)}</td>
                <td>${esc(r.cls)}</td>
                <td>${esc(getLevel(r.xp).name)}</td>
                <td>${r.xp}</td>
                ${r.sectors.map(st => cell(st.pct)).join('')}
                <td>${r.badges}</td>
                <td>${esc(r.weak)}</td>
                <td>${esc(r.date)}</td>
                <td>${r.valid ? '✅' : '⚠️ upraven'}</td>
              </tr>`).join('')}
            <tr class="avg">
              <td>Průměr třídy</td><td></td><td></td><td></td>
              ${avg.map(cell).join('')}
              <td></td><td></td><td></td><td></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="small muted">Procenta = úspěšnost v dokončených misích sektoru (správně napoprvé). Červeně jsou hodnoty pod 60 %. „⚠️ upraven“ znamená, že kód někdo ručně změnil.</p>`;
  }

  function downloadCsv() {
    const safe = v => {
      const s = String(v ?? '');
      return /^[=+\-@]/.test(s) ? "'" + s : s;     // ochrana proti vzorcům v Excelu
    };
    const head = ['Jméno', 'Třída', 'Level', 'XP', ...SECTORS.map(s => s.title + ' (%)'), 'Odznaky', 'Slabé místo', 'Datum', 'Kód ověřen'];
    const lines = rows.map(r => [
      r.name, r.cls, getLevel(r.xp).name, r.xp,
      ...r.sectors.map(st => st.pct === null ? '' : st.pct),
      r.badges, r.weak, r.date, r.valid ? 'ano' : 'NE'
    ]);
    const csv = '\uFEFF' + [head, ...lines]
      .map(row => row.map(v => `"${safe(v).replace(/"/g, '""')}"`).join(';'))
      .join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `restart-vysledky-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  $('#load-btn').addEventListener('click', show);
  $('#csv-btn').addEventListener('click', downloadCsv);
  $('#clear-btn').addEventListener('click', () => {
    $('#codes').value = '';
    $('#teacher-out').innerHTML = '';
    $('#csv-btn').disabled = true;
    try { localStorage.removeItem(TEACHER_KEY); } catch (e) { /* nic */ }
  });

  if (saved) show();
}
// ===== 5b. CERTIFIKÁT ========================================

const RVP_OUTCOMES = [
  {
    code: 'INF-INF-004-ZV9-012',
    text: 'Vybírá pro své potřeby hardware, software a způsob připojení digitálních zařízení do sítě na základě porozumění jejich vlastnostem.',
    sectors: [1, 2]
  },
  {
    code: 'INF-INF-004-ZV9-013',
    text: 'Navrhne základní způsoby zabezpečení zařízení a systémů, se kterými pracuje, na základě posouzení rizik ztráty, poškození či zneužití dat.',
    sectors: [3]
  },
  {
    code: 'INF-INF-004-ZV9-014',
    text: 'Diskutuje o fungování digitálních technologií určujících trendy ve světě.',
    sectors: [4]
  }
];

function fmtDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} h ${m} min` : `${m} min`;
}

function fmtDate(ts) {
  return new Date(ts).toLocaleDateString('cs-CZ');
}

function missionResults() {
  const missions = {};
  Object.entries(state.missions).forEach(([id, r]) => {
    if (r.done) missions[id] = [r.best, r.total];
  });
  return { missions };
}

function certificateBannerHtml() {
  return `
    <div class="card cert-banner">
      <div style="font-size:1.2rem" aria-hidden="true">🏆</div>
      <h2 style="margin:0.2em 0">GLITCH je poražen!</h2>
      <p class="muted" style="margin:0 0 14px">Obnovil(a) jsi celý systém. Vyzvedni si certifikát o svém vítězství.</p>
      <a class="btn" href="#certifikat">📜 Vygenerovat certifikát</a>
    </div>`;
}

// Rozzuřený GLITCH – vlastní SVG postavička
function glitchAngrySvg() {
  return `
    <svg class="glitch-angry" viewBox="0 0 140 140" role="img" aria-label="Rozzuřený GLITCH">
      <defs>
        <g id="gl-body">
          <rect x="36" y="16" width="8" height="8"/>
          <rect x="96" y="16" width="8" height="8"/>
          <rect x="40" y="22" width="6" height="16"/>
          <rect x="94" y="22" width="6" height="16"/>
          <rect x="30" y="36" width="80" height="58" rx="10"/>
          <rect x="16" y="52" width="16" height="12" rx="3"/>
          <rect x="108" y="52" width="16" height="12" rx="3"/>
          <rect x="10" y="40" width="14" height="16" rx="4"/>
          <rect x="116" y="40" width="14" height="16" rx="4"/>
          <rect x="42" y="94" width="14" height="16" rx="3"/>
          <rect x="84" y="94" width="14" height="16" rx="3"/>
        </g>
      </defs>
      <!-- pára z hlavy -->
      <g fill="#9aa6c8" opacity="0.55">
        <circle cx="22" cy="22" r="6"/><circle cx="14" cy="13" r="4"/>
        <circle cx="118" cy="22" r="6"/><circle cx="126" cy="13" r="4"/>
      </g>
      <!-- „glitch“ efekt: posunuté barevné kopie těla -->
      <use href="#gl-body" fill="#3df5c4" opacity="0.5" transform="translate(-4 1)"/>
      <use href="#gl-body" fill="#ff5c7a" opacity="0.5" transform="translate(4 -1)"/>
      <!-- tělo -->
      <use href="#gl-body" fill="#a78bfa" stroke="#1a1030" stroke-width="2"/>
      <!-- tváře rudé vzteky -->
      <circle cx="42" cy="78" r="6" fill="#ff5c7a" opacity="0.7"/>
      <circle cx="98" cy="78" r="6" fill="#ff5c7a" opacity="0.7"/>
      <!-- oči -->
      <ellipse cx="54" cy="60" rx="10" ry="9" fill="#ffffff" stroke="#1a1030" stroke-width="2"/>
      <ellipse cx="86" cy="60" rx="10" ry="9" fill="#ffffff" stroke="#1a1030" stroke-width="2"/>
      <circle cx="57" cy="62" r="4" fill="#e0193f"/>
      <circle cx="83" cy="62" r="4" fill="#e0193f"/>
      <!-- zamračené obočí -->
      <line x1="42" y1="45" x2="63" y2="53" stroke="#1a1030" stroke-width="6" stroke-linecap="round"/>
      <line x1="98" y1="45" x2="77" y2="53" stroke="#1a1030" stroke-width="6" stroke-linecap="round"/>
      <!-- zaťaté zuby -->
      <rect x="52" y="74" width="36" height="12" rx="3" fill="#ffffff" stroke="#1a1030" stroke-width="2"/>
      <line x1="61" y1="74" x2="61" y2="86" stroke="#1a1030" stroke-width="1.5"/>
      <line x1="70" y1="74" x2="70" y2="86" stroke="#1a1030" stroke-width="1.5"/>
      <line x1="79" y1="74" x2="79" y2="86" stroke="#1a1030" stroke-width="1.5"/>
      <line x1="52" y1="80" x2="88" y2="80" stroke="#1a1030" stroke-width="1.5"/>
      <!-- vztek -->
      <text x="70" y="33" text-anchor="middle" font-size="16">💢</text>
      <text x="70" y="12" text-anchor="middle" font-family="JetBrains Mono, monospace"
            font-size="13" font-weight="700" fill="#ff5c7a">#@!%&amp;</text>
    </svg>`;
}

// Fiktivní razítko
function stampSvg() {
  return `
    <svg class="cert-stamp" viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <path id="stamp-arc" d="M 60 60 m -45 0 a 45 45 0 1 1 90 0 a 45 45 0 1 1 -90 0"/>
      </defs>
      <circle cx="60" cy="60" r="55" fill="none" stroke="#ff5c7a" stroke-width="4"/>
      <circle cx="60" cy="60" r="42" fill="none" stroke="#ff5c7a" stroke-width="2"/>
      <text font-family="JetBrains Mono, monospace" font-size="9.5" font-weight="700" fill="#ff5c7a" letter-spacing="1.5">
        <textPath href="#stamp-arc">• SYSTÉM OBNOVEN • GLITCH PORAŽEN</textPath>
      </text>
      <text x="60" y="62" text-anchor="middle" font-size="24">🛡️</text>
      <text x="60" y="82" text-anchor="middle" font-family="JetBrains Mono, monospace"
            font-size="9" font-weight="700" fill="#ff5c7a">IT PODPORA</text>
    </svg>`;
}

function renderCertificate() {
  if (systemProgress() < 100) {
    app.innerHTML = `
      <section class="screen">
        <a href="#mapa" class="back">← Mapa</a>
        <h1>Certifikát je zatím zamčený 🔒</h1>
        <p class="lead">Obnov všechny sektory a poraz GLITCHe ve finále. Pak si tu certifikát vyzvedneš.</p>
      </section>`;
    return;
  }
  if (!state.finishedAt) { state.finishedAt = Date.now(); saveState(); }

  // --- Výpočty ---
  const res = missionResults();
  let best = 0, total = 0;
  Object.values(res.missions).forEach(([b, t]) => { best += b; total += t; });
  const accuracy = total ? Math.round((best / total) * 100) : 0;
  const lvl = getLevel();

  const outcomes = RVP_OUTCOMES.map(o => {
    let b = 0, t = 0;
    o.sectors.forEach(sid => {
      SECTORS.find(s => s.id === sid).missions.forEach(mi => {
        const r = res.missions[mi.id];
        if (r) { b += r[0]; t += r[1]; }
      });
    });
    const pct = t ? Math.round((b / t) * 100) : 0;
    return Object.assign({}, o, { pct, ok: pct >= 60 });
  });

  const name = state.certName || (state.report && state.report.name) || state.player.name;
  const hash = fnv1a(JSON.stringify([state.player.name, state.xp, res.missions, state.finishedAt]));
  const certId = `RST-${hash.slice(0, 4)}-${hash.slice(4)}`;
  const timeText = state.playMs ? fmtDuration(state.playMs) : 'neměřeno';
  const period = state.startedAt && fmtDate(state.startedAt) !== fmtDate(state.finishedAt)
    ? `${fmtDate(state.startedAt)} – ${fmtDate(state.finishedAt)}`
    : fmtDate(state.finishedAt);

  app.innerHTML = `
    <section class="screen cert-screen">
      <a href="#mapa" class="back no-print">← Mapa</a>

      <div class="card cert-controls no-print">
        <label for="cert-name-in"><b>Jméno na certifikátu</b></label>
        <input id="cert-name-in" type="text" maxlength="40" autocomplete="off" value="${esc(name)}">
        <div><button class="btn" id="print-btn">🖨️ Vytisknout / uložit jako PDF</button></div>
        <p class="small muted" style="margin:0">Tip: v okně tisku zvol „Uložit jako PDF“. Pokud chybí barvy, zapni „Grafika na pozadí“.</p>
      </div>

      <article class="cert" aria-label="Certifikát">
        <header class="cert-head">
          <p class="eyebrow">RESTART · Velitelství IT podpory</p>
          <h1 class="cert-title">CERTIFIKÁT</h1>
          <p class="cert-sub">o úspěšném obnovení systému a porážce záškodníka GLITCH</p>
        </header>

        <div class="cert-hero">
          <div class="cert-hero-text">
            <p class="cert-congrats">Gratulujeme! 🎉 Tímto se potvrzuje, že</p>
            <p class="cert-name"><span aria-hidden="true">${state.player.avatar}</span> <span data-role="cert-name">${esc(name)}</span></p>
            <p>v hodnosti <b>${esc(lvl.name)}</b> úspěšně obnovil(a) všechny sektory školního systému,
               ochránil(a) babičku před podvodníky a ve finálním souboji porazil(a) záškodnický program <b>GLITCH</b>.</p>
          </div>
          <figure class="cert-glitch">
            ${glitchAngrySvg()}
            <figcaption>„To není fér!!! Já se ještě vrátím!“ 😤</figcaption>
          </figure>
        </div>

        <div class="cert-stats">
          <div class="cert-stat"><b>${accuracy} %</b><span>správně napoprvé</span></div>
          <div class="cert-stat"><b>${esc(timeText)}</b><span>čistý herní čas</span></div>
          <div class="cert-stat"><b>${state.xp}</b><span>XP · ${esc(lvl.name)}</span></div>
          <div class="cert-stat"><b>${state.badges.length}/${BADGES.length}</b><span>odznaků</span></div>
        </div>

        <div class="cert-grid">
          <section>
            <h2>📊 Průběh po sektorech</h2>
            ${SECTORS.map(s => {
              const st = sectorStats(res, s);
              const pct = st.pct === null ? 0 : st.pct;
              return `
                <div class="cert-row">
                  <span>${s.icon} ${esc(s.title)}</span>
                  <span class="bar thin"><span class="bar-fill" style="width:${pct}%"></span></span>
                  <span class="mono small">${pct} %</span>
                </div>`;
            }).join('')}
          </section>
          <section>
            <h2>🎯 Co ovládáš podle RVP</h2>
            <ul class="cert-rvp">
              ${outcomes.map(o => `
                <li class="${o.ok ? '' : 'review'}">
                  <span class="rvp-code">${esc(o.code)}</span>
                  ${esc(o.text)}
                  <span class="rvp-state">${o.ok ? `✓ Ovládá (${o.pct} %)` : `↻ Doporučeno zopakovat (${o.pct} %)`}</span>
                </li>`).join('')}
            </ul>
          </section>
        </div>

        <div class="cert-badges" aria-label="Získané odznaky">
          ${BADGES.map(b => `<span class="${state.badges.includes(b.id) ? '' : 'off'}" title="${esc(b.name)}">${b.icon}</span>`).join('')}
        </div>

        <footer class="cert-foot">
          <div class="cert-sign">
            <div class="cert-signature">Šéf IT</div>
            <div class="cert-sign-line">Šéf IT podpory 🧔</div>
          </div>
          ${stampSvg()}
          <div class="cert-meta">
            Číslo certifikátu: ${certId}<br>
            Období plnění: ${esc(period)}<br>
            Vydáno: ${fmtDate(Date.now())}
          </div>
          <p class="cert-disclaimer">Fiktivní certifikát z výukové hry RESTART (Informatika, 9. třída ZŠ, tematický okruh Digitální technologie). Nejde o oficiální doklad.</p>
        </footer>
      </article>
    </section>`;

  const nameIn = $('#cert-name-in');
  nameIn.addEventListener('input', () => {
    $('[data-role="cert-name"]').textContent = nameIn.value.trim() || state.player.name;
  });
  nameIn.addEventListener('change', () => {
    state.certName = nameIn.value.trim();
    saveState();
  });
  $('#print-btn').addEventListener('click', () => window.print());
}
// ===== 6. DATA – obsah (jen data, žádná logika) ==============

const TYPE_INFO = {
  quiz:     { icon: '❓', name: 'Kvíz' },
  dragdrop: { icon: '🧩', name: 'Přetahování' },
  network:  { icon: '📡', name: 'Simulace sítě' },
  hotspot:  { icon: '🔍', name: 'Hledání chyb' },
  password: { icon: '🔐', name: 'Tester hesla' },
  dialog:   { icon: '💬', name: 'Rozhovor' }
};

const PRAISE = ['Přesně tak!', 'Správně!', 'Bingo!', 'Paráda!', 'Jasně že jo!'];

const GLITCH = {
  map: [
    'Tvůj systém je můj. A tvoje svačina taky. 😈',
    'Myslíš, že mě porazíš? Vždyť ani nevíš, co je RAM. …Nebo víš?',
    'Bip bup. Formátuji tvoje naděje.',
    'Klikni na mě. No tak. Schválně.'
  ],
  mistake: [
    'Ha! Tohle jsem čekal. 😈',
    'Error 404: správná odpověď nenalezena.',
    'Mňam, baterka. Díky!',
    'Ještě pár chyb a systém je můj!'
  ],
  win: [
    'Grr… tuhle misi jsi mi vzal. Ale to je jen začátek!',
    'Náhoda. Čistá náhoda. 😤',
    'Dobře, dobře… příště to tak snadné nebude.'
  ],
  fail: [
    'Baterky došly! Systém je můj! MUHAHA! …teda, dokud to nezkusíš znovu.',
    'Game over! Ale jen pro tohle kolo. Zatím. 😈'
  ],
  defeated: [
    '…restartuji se do bezpečného režimu. Vyhrál jsi. 😵'
  ]
};

const BADGES = [
  { id: 'start',     icon: '🚀', name: 'Restart zahájen',  desc: 'Dokonči první misi.' },
  { id: 'perfekt',   icon: '✨', name: 'Bez škrábnutí',    desc: 'Dokonči misi bez jediné chyby.' },
  { id: 'sektor1',   icon: '🖥️', name: 'Stroj běží',       desc: 'Obnov Sektor 1.' },
  { id: 'mozek',     icon: '🧠', name: 'Mozek operace',    desc: 'Sestav počítač bez chyby.' },
  { id: 'sektor2',   icon: '🌐', name: 'Síť průchodná',    desc: 'Obnov Sektor 2.' },
  { id: 'rybar',     icon: '🎣', name: 'Rybář sám sebe',   desc: 'Odhal všechny znaky phishingu.' },
  { id: 'heslo',     icon: '🔐', name: 'Nepřelomitelný',   desc: 'Vytvoř heslo, které by se lámalo přes milion let.' },
  { id: 'sektor3',   icon: '🛡️', name: 'Štít aktivní',     desc: 'Obnov Sektor 3.' },
  { id: 'futurolog', icon: '🔮', name: 'Futurolog',        desc: 'Obnov Sektor 4.' },
  { id: 'advokat',   icon: '⚖️', name: 'Advokát',          desc: 'Vyhraj rozhovor jen silnými argumenty.' },
  { id: 'vitez',     icon: '🏆', name: 'Kyberstrážce',     desc: 'Poraz GLITCHe ve finále.' },
  { id: 'bugs',      icon: '🐛', name: 'Lovec bugů',       desc: 'Našel jsi tajný easter egg!', secret: true }
];

const SECTORS = [
  {
    id: 1,
    label: 'SEKTOR 1',
    icon: '🖥️',
    title: 'Uvnitř stroje',
    subtitle: 'Hardware a software',
    intro: 'GLITCH rozházel součástky po celé učebně. Zjisti, co v počítači co dělá, a pomoz spolužákům vybrat správné zařízení.',
    rvp: 'INF-INF-004-ZV9-012',
    badge: 'sektor1',
    goals: [
      'Vysvětlíš, co dělá procesor, RAM, úložiště a grafická karta.',
      'Rozlišíš operační systém a aplikace.',
      'Vybereš vhodný počítač a software podle potřeb uživatele.',
      'Zvolíš správný formát souboru pro daný účel.'
    ],
    missions: [
      {
        id: '1-1',
        type: 'quiz',
        title: 'Diagnostika stroje',
        briefing: 'GLITCH vyřadil všechny počítače v učebně. Než je začneme opravovat, musíš vědět, co v nich co dělá. Projdi si info a pak dokaž, že tomu rozumíš.',
        taunt: 'Součástky? Pro mě je to jen hromádka křemíku na svačinu. 😈',
        cards: [
          {
            icon: '🧠',
            title: 'Procesor (CPU)',
            text: [
              '<b>Procesor</b> je mozek počítače. Provádí výpočty a řídí, co se kdy děje.',
              'Představ si ho jako <b>kuchaře</b> v kuchyni: čím je rychlejší a čím víc má rukou (<b>jader</b>), tím víc jídel stihne najednou.'
            ]
          },
          {
            icon: '🗂️',
            title: 'Paměť vs. úložiště',
            text: [
              '<b>RAM</b> je pracovní deska kuchaře – leží na ní všechno, s čím se právě pracuje. Je rychlá, ale <b>po vypnutí se vymaže</b>.',
              '<b>Úložiště (SSD/HDD)</b> je spíž – data tu zůstanou i po vypnutí. <b>SSD</b> ukládá data do čipů, takže je rychlejší a odolnější než <b>HDD</b> s točícími se kotouči.'
            ]
          },
          {
            icon: '🎮',
            title: 'Grafická karta a operační systém',
            text: [
              '<b>Grafická karta (GPU)</b> počítá obraz – hry, střih videa, 3D, ale i umělou inteligenci.',
              '<b>Operační systém</b> (Windows, macOS, Linux, Android, iOS) je šéf provozu: spravuje hardware a spouští <b>aplikace</b>. Bez něj by žádná aplikace nefungovala.'
            ]
          }
        ],
        data: {
          questions: [
            {
              q: 'Která součástka provádí výpočty a řídí chod celého počítače?',
              hint: 'Hledej „kuchaře“ z info karty.',
              explain: 'Procesor (CPU) je „mozek“ – zpracovává instrukce programů a řídí ostatní části.',
              options: [
                { t: 'Procesor (CPU)', ok: true },
                { t: 'Operační paměť (RAM)', why: 'RAM jen drží data, se kterými se právě pracuje. Počítat neumí.' },
                { t: 'Úložiště (SSD)', why: 'SSD data dlouhodobě ukládá, ale výpočty nedělá.' },
                { t: 'Zdroj', why: 'Zdroj dodává elektřinu ostatním součástkám, nic nepočítá.' }
              ]
            },
            {
              q: 'Máš otevřenou hru, Discord a 30 záložek v prohlížeči. Počítač se začne sekat. Co mu nejspíš chybí?',
              hint: 'Na které „pracovní desce“ leží všechno, co je právě otevřené?',
              explain: 'Každý spuštěný program zabírá kus RAM. Když dojde, počítač začne odkládat data na pomalejší disk a seká se.',
              options: [
                { t: 'Víc operační paměti (RAM)', ok: true },
                { t: 'Větší monitor', why: 'Monitor jen zobrazuje obraz, na rychlost počítače nemá vliv.' },
                { t: 'Rychlejší myš', why: 'Myš je vstupní zařízení, výkon počítače neovlivní.' },
                { t: 'Víc místa na disku', why: 'Místo na disku potřebuješ na ukládání souborů. Na hodně programů najednou je potřeba hlavně RAM.' }
              ]
            },
            {
              q: 'Co se stane s daty v RAM, když vypneš počítač?',
              explain: 'RAM bez proudu ztratí obsah. Proto je důležité průběžně ukládat práci na disk.',
              options: [
                { t: 'Smažou se', ok: true },
                { t: 'Uloží se automaticky do cloudu', why: 'Do cloudu se nic samo neuloží – a s RAM to nemá nic společného.' },
                { t: 'Zůstanou tam do dalšího zapnutí', why: 'To platí pro úložiště (SSD/HDD), ne pro RAM.' },
                { t: 'Přesunou se do procesoru', why: 'Procesor data dlouhodobě neuchovává.' }
              ]
            },
            {
              q: 'Proč mají dnešní notebooky skoro vždy SSD místo HDD?',
              explain: 'SSD nemá pohyblivé části, takže je mnohem rychlejší, tišší a nebojí se otřesů – ideální do notebooku.',
              options: [
                { t: 'Je rychlejší, tišší a odolnější proti otřesům', ok: true },
                { t: 'Je vždy levnější za 1 GB', why: 'Naopak – HDD je za gigabajt pořád levnější, proto se používá třeba na velké zálohy.' },
                { t: 'Nepotřebuje elektřinu', why: 'Každá součástka v počítači potřebuje elektřinu.' },
                { t: 'Má neomezenou kapacitu', why: 'Neomezené úložiště neexistuje.' }
              ]
            },
            {
              q: 'Co mají společného Windows, macOS, Linux a Android?',
              explain: 'Operační systém spravuje hardware a umožňuje běh aplikací. Bez něj by počítač byl jen drahé těžítko.',
              options: [
                { t: 'Jsou to operační systémy', ok: true },
                { t: 'Jsou to webové prohlížeče', why: 'Prohlížeče jsou třeba Chrome, Firefox nebo Safari – a to jsou aplikace.' },
                { t: 'Jsou to antiviry', why: 'Antivirus je aplikace, která běží uvnitř operačního systému.' },
                { t: 'Jsou to výrobci počítačů', why: 'Jde o software, ne o firmy vyrábějící hardware.' }
              ]
            },
            {
              q: 'Sestřenice chce stříhat 4K videa a hrát náročné hry. Na které součástce by neměla šetřit?',
              hint: 'Která součástka „počítá obraz“?',
              explain: 'Grafická karta dělá ve hrách i při střihu a exportu videa většinu práce. Hodí se i dost RAM a dobrý procesor.',
              options: [
                { t: 'Grafická karta (GPU)', ok: true },
                { t: 'Webkamera', why: 'Webkamera ovlivní jen kvalitu videohovorů.' },
                { t: 'Reproduktory', why: 'Reproduktory ovlivní zvuk, ne výkon.' },
                { t: 'Klávesnice', why: 'Klávesnice je jen vstupní zařízení.' }
              ]
            }
          ]
        }
      },
            {
        id: '1-2',
        type: 'dragdrop',
        title: 'Sestav stroj',
        perfectBadge: 'mozek',
        briefing: 'Ve skladu leží součástky z rozebraných počítačů. Sestav z nich funkční stroj – každá součástka patří na své místo. Pak roztřiď periferie, které GLITCH pomíchal.',
        taunt: 'Strčil jsem RAM do slotu pro grafiku. Hodně štěstí! 🤪',
        cards: [
          {
            icon: '🔌',
            title: 'Základní deska',
            text: [
              '<b>Základní deska</b> propojuje všechny součástky – je jako síť silnic mezi městy. Každá součástka má na ní svůj typ <b>slotu</b> nebo konektoru.',
              'Procesor sedí v <b>patici (socketu)</b>, RAM v <b>paměťových slotech</b>, grafická karta v dlouhém slotu <b>PCIe</b> a malý rychlý SSD disk ve slotu <b>M.2</b>.'
            ]
          },
          {
            icon: '⚡',
            title: 'Zdroj a chlazení',
            text: [
              '<b>Zdroj</b> převádí elektřinu ze zásuvky na napětí, které potřebují jednotlivé součástky.',
              'Procesor a grafická karta se při práci zahřívají, proto potřebují <b>chlazení</b> – chladiče a ventilátory.'
            ]
          },
          {
            icon: '🖱️',
            title: 'Vstup a výstup',
            text: [
              '<b>Vstupní zařízení</b> posílají data <b>do</b> počítače: klávesnice, myš, mikrofon, webkamera.',
              '<b>Výstupní zařízení</b> předávají data <b>z</b> počítače tobě: monitor, reproduktory, sluchátka, tiskárna.'
            ]
          }
        ],
        data: {
          rounds: [
            {
              title: 'Osaď základní desku',
              instruction: 'Dej každou součástku na správné místo. Pozor – jedna věc do počítače vůbec nepatří.',
              layout: '"cpu cpu ram" "gpu gpu ram" "ssd psu trash"',
              explain: 'Stroj je sestavený! Procesor s chladičem sedí v patici, RAM v paměťových slotech, grafika v PCIe, SSD v M.2 a zdroj všechno napájí.',
              zones: [
                { id: 'cpu',   icon: '⬛', label: 'Patice procesoru' },
                { id: 'ram',   icon: '🟦', label: 'Paměťové sloty' },
                { id: 'gpu',   icon: '🟩', label: 'Slot PCIe' },
                { id: 'ssd',   icon: '🟨', label: 'Slot M.2' },
                { id: 'psu',   icon: '⚡', label: 'Napájení' },
                { id: 'trash', icon: '🗑️', label: 'Do PC nepatří' }
              ],
              items: [
                { id: 'cpu',   icon: '🧠', label: 'Procesor (CPU)',   zone: 'cpu',
                  why: 'Procesor má na spodku stovky drobných kontaktů a sedí ve čtvercové patici.' },
                { id: 'cool',  icon: '❄️', label: 'Chladič',          zone: 'cpu',
                  why: 'Chladič se montuje přímo na součástku, která se nejvíc zahřívá a dělá výpočty.' },
                { id: 'ram1',  icon: '📏', label: 'RAM – modul 1',    zone: 'ram',
                  why: 'RAM jsou dlouhé úzké moduly, které se zasouvají do paměťových slotů vedle procesoru.' },
                { id: 'ram2',  icon: '📏', label: 'RAM – modul 2',    zone: 'ram',
                  why: 'RAM jsou dlouhé úzké moduly, které se zasouvají do paměťových slotů vedle procesoru.' },
                { id: 'gpu',   icon: '🎮', label: 'Grafická karta',   zone: 'gpu',
                  why: 'Grafická karta je velká a potřebuje velmi rychlé spojení – patří do dlouhého slotu PCIe.' },
                { id: 'ssd',   icon: '💾', label: 'SSD disk (M.2)',   zone: 'ssd',
                  why: 'Malý SSD ve tvaru žvýkačky se zasouvá do slotu M.2 přímo na desce.' },
                { id: 'psu',   icon: '🔌', label: 'Zdroj',            zone: 'psu',
                  why: 'Zdroj dodává elektřinu všem součástkám – patří k napájení.' },
                { id: 'toast', icon: '🍞', label: 'Toustovač',        zone: 'trash',
                  why: 'Opravdu chceš v počítači péct topinky? 🍞 Tohle do PC nepatří.' }
              ]
            },
            {
              title: 'Vstup, nebo výstup?',
              instruction: 'GLITCH pomíchal periferie. Roztřiď je podle toho, kterým směrem posílají data.',
              explain: 'Vstupní zařízení posílají data do počítače, výstupní je z počítače předávají tobě. Některá zařízení umí obojí – třeba dotykový displej nebo headset s mikrofonem.',
              zones: [
                { id: 'in',  icon: '⬅️', label: 'Vstupní zařízení (data DO počítače)' },
                { id: 'out', icon: '➡️', label: 'Výstupní zařízení (data Z počítače)' }
              ],
              items: [
                { id: 'kbd',   icon: '⌨️', label: 'Klávesnice',   zone: 'in',
                  why: 'Klávesnicí píšeš – posíláš text do počítače.' },
                { id: 'mouse', icon: '🖱️', label: 'Myš',          zone: 'in',
                  why: 'Myš posílá do počítače informace o pohybu a kliknutí.' },
                { id: 'mic',   icon: '🎤', label: 'Mikrofon',     zone: 'in',
                  why: 'Mikrofon zachytí tvůj hlas a pošle ho do počítače.' },
                { id: 'cam',   icon: '📷', label: 'Webkamera',    zone: 'in',
                  why: 'Webkamera snímá obraz a posílá ho do počítače.' },
                { id: 'mon',   icon: '🖥️', label: 'Monitor',      zone: 'out',
                  why: 'Monitor ti zobrazuje obraz, který vytvořil počítač.' },
                { id: 'spk',   icon: '🔊', label: 'Reproduktory', zone: 'out',
                  why: 'Reproduktory přehrávají zvuk z počítače.' },
                { id: 'phones',icon: '🎧', label: 'Sluchátka',    zone: 'out',
                  why: 'Sluchátka ti přehrávají zvuk z počítače.' },
                { id: 'print', icon: '🖨️', label: 'Tiskárna',     zone: 'out',
                  why: 'Tiskárna bere data z počítače a vytiskne je na papír.' }
              ]
            }
          ]
        }
      },
      {
        id: '1-3',
        type: 'quiz',
        title: 'Poradce při výběru',
        briefing: 'Spolužáci zjistili, že děláš v IT podpoře, a teď ti nedají pokoj. Každý chce poradit, co si koupit a jak co uložit. Poraď jim dobře!',
        taunt: 'Kupte si ten nejdražší! Čím víc RGB světýlek, tím líp! 🌈😈',
        cards: [
          {
            icon: '🎯',
            title: 'Vybírej podle potřeby',
            text: [
              'Nejlepší počítač neexistuje – existuje jen <b>nejvhodnější pro konkrétní účel</b>.',
              '<b>Na školu a cestování:</b> lehký, dlouhá výdrž baterie, SSD. <b>Na hry:</b> výkonná grafická karta a dost RAM. <b>Na psaní a internet:</b> stačí i slabší a levnější stroj.'
            ]
          },
          {
            icon: '📄',
            title: 'Formáty souborů',
            text: [
              '<b>JPG</b> – fotky, malý soubor díky ztrátové kompresi. <b>PNG</b> – loga a screenshoty, umí průhledné pozadí.',
              '<b>PDF</b> – dokument vypadá všude stejně. <b>DOCX</b> – dokument, který chceš dál upravovat.',
              '<b>MP3</b> – hudba v malém souboru. <b>WAV</b> – zvuk bez ztráty kvality, ale velký.'
            ]
          },
          {
            icon: '🔑',
            title: 'Licence softwaru',
            text: [
              '<b>Komerční</b> software si kupuješ nebo předplácíš. <b>Freeware</b> je zdarma, ale jeho zdrojový kód je tajný.',
              '<b>Open source</b> má zdrojový kód veřejný – kdokoli ho může prohlédnout a vylepšit (např. LibreOffice, Firefox, GIMP).'
            ]
          }
        ],
        data: {
          questions: [
            {
              q: 'Ája chce notebook do školy. Bude ho nosit každý den v batohu a psát na něm referáty. Co jí doporučíš?',
              hint: 'Co je důležité, když něco nosíš celý den s sebou?',
              explain: 'U počítače na nošení rozhoduje váha, baterie a odolnost. SSD zvládne otřesy a systém s ním naběhne za pár sekund.',
              options: [
                { t: 'Lehký notebook s dlouhou výdrží baterie a SSD', ok: true },
                { t: 'Herní notebook s nejvýkonnější grafikou', why: 'Bude těžký, drahý a baterie vydrží krátce. Výkon pro hry Ája nevyužije.' },
                { t: 'Stolní počítač s velkou skříní', why: 'Ten v batohu nosit nebude. 🙂' },
                { t: 'Nejlevnější notebook s HDD', why: 'HDD je pomalý a otřesy v batohu mu nedělají dobře. SSD je dnes základ.' }
              ]
            },
            {
              q: 'Marek chce hrát nové náročné hry. Co je pro něj nejdůležitější?',
              explain: 'Plynulost her stojí hlavně na grafické kartě, pomáhá i dostatek RAM.',
              options: [
                { t: 'Výkonná grafická karta a dostatek RAM', ok: true },
                { t: 'Co nejtenčí notebook', why: 'Tenké notebooky mají slabší chlazení a většinou i slabší grafiku.' },
                { t: 'Dotykový displej', why: 'Dotykový displej na výkon ve hrách vliv nemá.' },
                { t: 'Velký HDD disk', why: 'Velký disk se hodí na data, ale plynulost hry neovlivní.' }
              ]
            },
            {
              q: 'Chceš poslat kamarádce 50 fotek z dovolené přes chat. Jaký formát je nejvhodnější?',
              explain: 'JPG fotky zmenší ztrátovou kompresí – okem rozdíl nepoznáš, ale soubor je klidně několikrát menší.',
              options: [
                { t: 'JPG', ok: true },
                { t: 'PNG', why: 'PNG je bezztrátový, takže by fotky byly zbytečně velké.' },
                { t: 'WAV', why: 'WAV je zvukový formát.' },
                { t: 'DOCX', why: 'Vkládat fotky do Wordu je zbytečná oklika a soubor bude obří.' }
              ]
            },
            {
              q: 'Navrhl jsi logo školního týmu a potřebuješ ho s průhledným pozadím na web i na trička. Jaký formát zvolíš?',
              explain: 'PNG umí průhlednost a ostré hrany. (Grafici používají i vektorové SVG, které jde zvětšit bez rozmazání.)',
              options: [
                { t: 'PNG', ok: true },
                { t: 'JPG', why: 'JPG průhlednost neumí – pozadí by bylo bílé.' },
                { t: 'MP3', why: 'MP3 je zvukový formát.' },
                { t: 'TXT', why: 'TXT je čistý text, obrázek do něj neuložíš.' }
              ]
            },
            {
              q: 'Odevzdáváš hotový referát a chceš, aby na jakémkoli zařízení vypadal přesně stejně. V jakém formátu ho pošleš?',
              explain: 'PDF zachová vzhled dokumentu na každém zařízení a nedá se omylem upravit.',
              options: [
                { t: 'PDF', ok: true },
                { t: 'DOCX', why: 'DOCX se může na jiném počítači zobrazit jinak (chybějící písmo, jiná verze programu).' },
                { t: 'TXT', why: 'TXT neumí obrázky ani formátování.' },
                { t: 'JPG', why: 'Referát jako obrázek? V textu by nešlo vyhledávat ani kopírovat.' }
              ]
            },
            {
              q: 'Škola hledá kancelářský balík zdarma, jehož zdrojový kód si může kdokoli prohlédnout. Co hledá?',
              explain: 'Open source software má veřejný zdrojový kód – příkladem je LibreOffice.',
              options: [
                { t: 'Open source software', ok: true },
                { t: 'Freeware', why: 'Freeware je zdarma, ale zdrojový kód zveřejněný nemá.' },
                { t: 'Komerční software', why: 'Za komerční software se platí a kód je tajný.' },
                { t: 'Pirátskou kopii', why: 'Nelegální kopie porušuje licenci a často obsahuje malware.' }
              ]
            }
          ]
        }
      }
    ]
  },
  {
    id: 2,
    label: 'SEKTOR 2',
    icon: '🌐',
    title: 'Ucpaná síť',
    subtitle: 'Připojení a internet',
    intro: 'GLITCH ucpal síť a data nedorazí, kam mají. Zjisti, jak síť funguje, a zprovozni ji.',
    rvp: 'INF-INF-004-ZV9-012',
    badge: 'sektor2',
    requires: [1],
    goals: [
      'Porovnáš kabel, Wi-Fi, mobilní data a Bluetooth.',
      'Vybereš vhodné připojení pro konkrétní situaci.',
      'Vysvětlíš roli routeru, IP adresy, DNS a paketů.'
    ],
        missions: [
      {
        id: '2-1',
        type: 'dragdrop',
        title: 'Správné připojení',
        briefing: 'Celá rodina i škola se ti hlásí, že jim „nejde internet“. Většinou jen používají špatný typ připojení. Poraď každému, jak se připojit nejlíp.',
        taunt: 'Sluchátka přes kabel, herní PC přes Bluetooth. Co by se mohlo pokazit? 🤪',
        cards: [
          {
            icon: '🔌',
            title: 'Kabel a Wi-Fi',
            text: [
              '<b>Kabel (Ethernet)</b> je nejrychlejší a nejstabilnější připojení – ideální pro hraní nebo servery. Nevýhoda: jsi „přivázaný“ ke kabelu.',
              '<b>Wi-Fi</b> funguje bez kabelu v dosahu routeru – obvykle desítky metrů, ale zdi a vzdálenost signál zeslabují.'
            ]
          },
          {
            icon: '📱',
            title: 'Mobilní data a Bluetooth',
            text: [
              '<b>Mobilní data (4G/5G)</b> fungují skoro všude, kde je signál – i na výletě. Bývají ale omezená datovým tarifem.',
              '<b>Bluetooth</b> propojuje zařízení na krátkou vzdálenost (zhruba do 10 m): sluchátka, hodinky, reproduktor. Na připojení k internetu neslouží.'
            ]
          },
          {
            icon: '🏠',
            title: 'LAN vs. internet',
            text: [
              '<b>LAN</b> (místní síť) propojuje zařízení na malém území – doma, ve škole, v kanceláři.',
              '<b>Internet</b> je celosvětová „síť sítí“. Do něj tě připojuje <b>poskytovatel (ISP)</b>.'
            ]
          }
        ],
        data: {
          rounds: [
            {
              title: 'Vyber nejlepší připojení',
              instruction: 'Přiřaď každou situaci k nejvhodnějšímu typu připojení.',
              explain: 'Kabel = rychlost a stabilita, Wi-Fi = volnost doma, mobilní data = připojení venku, Bluetooth = propojení zařízení na krátkou vzdálenost.',
              zones: [
                { id: 'cable', icon: '🔌', label: 'Kabel (Ethernet)' },
                { id: 'wifi',  icon: '📶', label: 'Wi-Fi' },
                { id: 'mob',   icon: '📱', label: 'Mobilní data' },
                { id: 'bt',    icon: '🎧', label: 'Bluetooth' }
              ],
              items: [
                { id: 'game',   icon: '🎮', label: 'Herní PC – online hra bez lagů', zone: 'cable',
                  why: 'Při online hře rozhoduje stabilita a nízká odezva. Nejspolehlivější je kabel.' },
                { id: 'server', icon: '🗄️', label: 'Školní server v serverovně',     zone: 'cable',
                  why: 'Server musí běžet nonstop a rychle – připojuje se kabelem.' },
                { id: 'ntb',    icon: '💻', label: 'Notebook v obýváku i na terase', zone: 'wifi',
                  why: 'Doma se s notebookem pohybuješ – ideální je bezdrátové připojení k domácímu routeru.' },
                { id: 'tablet', icon: '📲', label: 'Tablet na gauči',                zone: 'wifi',
                  why: 'Doma je v dosahu router, takže nemusíš utrácet mobilní data.' },
                { id: 'nav',    icon: '🗺️', label: 'Navigace v mobilu v autě',       zone: 'mob',
                  why: 'V autě žádná Wi-Fi není – připojení zajistí signál mobilního operátora.' },
                { id: 'trip',   icon: '🏕️', label: 'Mobil na výletě v lese',         zone: 'mob',
                  why: 'Venku pomůže jen signál mobilního operátora.' },
                { id: 'buds',   icon: '🎧', label: 'Bezdrátová sluchátka k mobilu',  zone: 'bt',
                  why: 'Sluchátka se k mobilu připojují na krátkou vzdálenost – to je práce pro Bluetooth.' },
                { id: 'watch',  icon: '⌚', label: 'Chytré hodinky spárované s mobilem', zone: 'bt',
                  why: 'Hodinky se s mobilem párují na krátkou vzdálenost přes Bluetooth.' }
              ]
            },
            {
              title: 'Místní síť, nebo internet?',
              instruction: 'Rozhodni, jestli jde o komunikaci v místní síti (LAN), nebo přes internet.',
              explain: 'LAN propojuje zařízení na malém území (dům, škola). Jakmile data míří mimo – k serverům nebo lidem jinde – jdou přes internet.',
              zones: [
                { id: 'lan', icon: '🏠', label: 'Místní síť (LAN)' },
                { id: 'net', icon: '🌍', label: 'Internet' }
              ],
              items: [
                { id: 'printer', icon: '🖨️', label: 'Tisk na tiskárnu v učebně',          zone: 'lan',
                  why: 'Počítač a tiskárna jsou ve stejné budově, data nemusí do internetu.' },
                { id: 'class',   icon: '🏫', label: 'Sdílená složka mezi PC ve třídě',    zone: 'lan',
                  why: 'Počítače v jedné třídě tvoří místní síť.' },
                { id: 'tv',      icon: '📺', label: 'Pošli fotku z mobilu na TV v obýváku', zone: 'lan',
                  why: 'Mobil i televize jsou ve stejné domácí síti.' },
                { id: 'call',    icon: '👵', label: 'Videohovor s babičkou v Brně',       zone: 'net',
                  why: 'Babička je v jiném městě – data musí přes internet.' },
                { id: 'search',  icon: '🔎', label: 'Hledání na vyhledávači',             zone: 'net',
                  why: 'Servery vyhledávače jsou daleko od tebe – komunikace jde přes internet.' },
                { id: 'download',icon: '⬇️', label: 'Stažení hry ze serveru v USA',        zone: 'net',
                  why: 'Server je na jiném kontinentu – jedině přes internet.' }
              ]
            }
          ]
        }
      },
      {
        id: '2-2',
        type: 'network',
        title: 'Cesta paketu',
        briefing: 'Spolužačce se nenačítá video. GLITCH řádí v síti mezi jejím mobilem a serverem. Proveď paket celou cestou a zjisti, jak internet doopravdy funguje.',
        taunt: 'Vyřadím jeden router a celý internet spadne! …Nebo ne? 🤔😈',
        cards: [
          {
            icon: '📦',
            title: 'Pakety',
            text: [
              'Data se po síti neposílají vcelku, ale rozdělená na malé kousky – <b>pakety</b>.',
              'Každý paket má <b>hlavičku</b> s adresou odesílatele, adresou příjemce a <b>pořadovým číslem</b>.'
            ]
          },
          {
            icon: '🔢',
            title: 'IP adresa a DNS',
            text: [
              'Každé zařízení v síti má <b>IP adresu</b>, třeba 185.42.17.8 – podobně jako dům má adresu.',
              'Lidé si ale pamatují jména (videotok.cz). <b>DNS server</b> funguje jako telefonní seznam: převede jméno na IP adresu.'
            ]
          },
          {
            icon: '🔀',
            title: 'Routery',
            text: [
              '<b>Router</b> je křižovatka: rozhoduje, kudy paket pošle dál.',
              'Internet má spoustu různých cest. Když jedna vypadne, data jdou jinudy.'
            ]
          }
        ],
        data: {
          nodes: [
            { id: 'phone', icon: '📱', label: 'Mobil',    name: 'Tvůj mobil',                  x: 45,  y: 190 },
            { id: 'wifi',  icon: '📶', label: 'Router',   name: 'Domácí Wi-Fi router',         x: 145, y: 190 },
            { id: 'isp',   icon: '🏢', label: 'ISP',      name: 'Poskytovatel internetu (ISP)', x: 255, y: 190 },
            { id: 'dns',   icon: '📖', label: 'DNS',      name: 'DNS server',                  x: 255, y: 62,  labelTop: true },
            { id: 'r1',    icon: '🔀', label: 'Router A', name: 'Router A v internetu',        x: 380, y: 95,  labelTop: true },
            { id: 'r2',    icon: '🔀', label: 'Router B', name: 'Router B v internetu',        x: 380, y: 290 },
            { id: 'r3',    icon: '🔀', label: 'Router C', name: 'Router C v internetu',        x: 490, y: 255 },
            { id: 'srv',   icon: '🎬', label: 'Server',   name: 'Server VideoTok',             x: 550, y: 120, labelTop: true }
          ],
          edges: [
            ['phone', 'wifi'], ['wifi', 'isp'], ['isp', 'dns'],
            ['isp', 'r1'], ['isp', 'r2'],
            ['r1', 'srv'], ['r1', 'r3'], ['r2', 'r3'], ['r3', 'srv']
          ],
          steps: [
            {
              type: 'pick',
              prompt: 'Spolužačka chce pustit video z webu videotok.cz. Mobil ale zná jen jméno webu, ne jeho IP adresu. Na koho se musí obrátit nejdřív?',
              answer: 'dns',
              why: {
                phone: 'Mobil adresu sám nezná – musí se zeptat někoho jiného.',
                wifi:  'Domácí router data přeposílá, ale seznam jmen a IP adres celého internetu nemá.',
                isp:   'Poskytovatel zajišťuje připojení. Překlad jmen na adresy dělá specializovaný server.',
                srv:   'Na server se mobil zatím nedostane – vždyť nezná jeho IP adresu!'
              },
              whyDefault: 'Routery v internetu jen přeposílají pakety podle adres. Jména webů nepřekládají.',
              explain: 'DNS je „telefonní seznam internetu“: převede jméno videotok.cz na IP adresu, třeba 185.42.17.8. Teprve pak mobil ví, kam data poslat.'
            },
            {
              type: 'pick',
              prompt: 'Které zařízení propojuje domácí síť (LAN) s internetem a přiděluje zařízením doma místní IP adresy?',
              answer: 'wifi',
              why: {
                phone: 'Mobil je jen jedno ze zařízení v domácí síti.',
                isp:   'Poskytovatel je už „venku“, na straně internetu. Hledej zařízení přímo u vás doma.',
                dns:   'DNS překládá jména na adresy, domácí síť s internetem nepropojuje.',
                srv:   'Server je na druhém konci internetu.'
              },
              whyDefault: 'Routery v internetu jsou daleko od tvého domu. Hledej zařízení na hranici domácí sítě.',
              explain: 'Domácí router je brána mezi tvou místní sítí (LAN) a internetem. Zařízením doma přiděluje místní IP adresy, třeba 192.168.1.15.'
            },
            {
              type: 'route',
              prompt: 'Mobil už zná adresu serveru. Pošli požadavek na video z mobilu až na server – klikej postupně na zařízení po cestě.',
              from: 'phone',
              to: 'srv',
              avoid: { dns: 'DNS server už svou práci odvedl – data videa přes něj nejdou. Dej „Krok zpět“.' },
              explain: 'Paket putoval: mobil → domácí router → poskytovatel → routery v internetu → server. Každý router rozhodl, kam ho poslat dál.'
            },
            {
              type: 'route',
              prompt: 'GLITCH vyřadil Router A! Najdi pro paket jinou cestu na server.',
              from: 'phone',
              to: 'srv',
              broken: ['r1'],
              brokenWhy: 'Router A je mimo provoz – přes něj paket neprojde. Najdi jinou cestu.',
              avoid: { dns: 'DNS server data videa nepřeposílá. Dej „Krok zpět“.' },
              explain: 'Internet má mnoho náhradních cest. Když jeden router vypadne, data jdou jinudy – proto internet funguje i při poruchách.'
            },
            {
              type: 'reassemble',
              prompt: 'Router A je zase v provozu. Server posílá video zpátky rozdělené na pakety. Každý jde jinou cestou, takže dorazí přeházené. Poskládej je podle pořadových čísel.',
              pieces: ['Vi', 'deo ', 'se ', 'na', 'čí', 'tá! 🎬'],
              paths: [
                ['srv', 'r1', 'isp', 'wifi', 'phone'],
                ['srv', 'r3', 'r2', 'isp', 'wifi', 'phone'],
                ['srv', 'r3', 'r1', 'isp', 'wifi', 'phone']
              ],
              explain: 'Každý paket nese pořadové číslo, takže je příjemce složí správně, i když dorazí přeházené. Když nějaký chybí, vyžádá si ho znovu.'
            }
          ]
        }
      },
      {
        id: '2-3',
        type: 'quiz',
        title: 'Síťový test',
        briefing: 'Síť už zase běží. Než ti šéf svěří klíče od serverovny, musíš projít závěrečným testem.',
        taunt: 'Test? Ten zkazíš. Statisticky. Asi. 📉😈',
        data: {
          questions: [
            {
              q: 'Hraješ online hru přes Wi-Fi ve vedlejším pokoji a máš lagy. Co nejspíš pomůže?',
              hint: 'Které připojení je nejstabilnější?',
              explain: 'Kabel nemá problém se zdmi ani rušením, a proto má nejstabilnější připojení s nejnižší odezvou.',
              options: [
                { t: 'Připojit počítač kabelem k routeru', ok: true },
                { t: 'Zapnout Bluetooth', why: 'Bluetooth slouží k propojení zařízení na krátkou vzdálenost, ne k připojení k internetu.' },
                { t: 'Koupit větší monitor', why: 'Monitor na rychlost připojení nemá žádný vliv.' },
                { t: 'Vypnout DNS', why: 'Bez DNS bys nenašel žádný web podle jména.' }
              ]
            },
            {
              q: 'Co je IP adresa?',
              explain: 'IP adresa je číselná adresa zařízení v síti, podle které routery doručují pakety.',
              options: [
                { t: 'Číselná adresa zařízení v síti', ok: true },
                { t: 'Heslo k Wi-Fi', why: 'Heslo chrání přístup do sítě, adresa to není.' },
                { t: 'Jméno webu, například videotok.cz', why: 'To je doménové jméno. Na IP adresu ho převádí DNS.' },
                { t: 'Rychlost připojení', why: 'Rychlost se měří v Mb/s, s adresou nesouvisí.' }
              ]
            },
            {
              q: 'Proč se data na internetu posílají v malých paketech?',
              explain: 'Pakety mohou jít různými cestami a při chybě se znovu pošle jen poškozený kousek, ne celý soubor.',
              options: [
                { t: 'Mohou jít různými cestami a při chybě se pošle znovu jen poškozený kousek', ok: true },
                { t: 'Protože velké soubory internet neumí přenést', why: 'Umí – právě tak, že je rozdělí na pakety.' },
                { t: 'Aby byla data tajná', why: 'Rozdělení na pakety data nešifruje. K tomu slouží šifrování (například HTTPS).' },
                { t: 'Aby se ušetřila elektřina', why: 'O úsporu elektřiny tu nejde.' }
              ]
            },
            {
              q: 'Co dělá DNS server?',
              explain: 'DNS překládá doménová jména (videotok.cz) na IP adresy, se kterými pracují počítače.',
              options: [
                { t: 'Převádí jména webů na IP adresy', ok: true },
                { t: 'Ukládá všechna videa z internetu', why: 'Videa leží na serverech jednotlivých služeb.' },
                { t: 'Chrání počítač před viry', why: 'To je úkol antiviru.' },
                { t: 'Zrychluje Wi-Fi', why: 'Rychlost Wi-Fi závisí na routeru a signálu, ne na DNS.' }
              ]
            },
            {
              q: 'Jsi na chatě, kde není Wi-Fi ani kabel. Jak připojíš notebook k internetu?',
              hint: 'Mobil umí víc než jen telefonovat.',
              explain: 'Mobil může vytvořit vlastní Wi-Fi síť (hotspot) a sdílet přes ni svá mobilní data.',
              options: [
                { t: 'Sdílením mobilních dat z telefonu (hotspot)', ok: true },
                { t: 'Přes Bluetooth sluchátka', why: 'Sluchátka připojení k internetu nemají.' },
                { t: 'Kabelem k televizi', why: 'Televize ti internet nedá.' },
                { t: 'Nijak, bez Wi-Fi to nejde', why: 'Jde to – mobil umí vytvořit vlastní Wi-Fi z mobilních dat.' }
              ]
            },
            {
              q: 'Který příklad je místní síť (LAN)?',
              explain: 'LAN propojuje zařízení na malém území, třeba v jedné budově.',
              options: [
                { t: 'Počítače a tiskárna v jedné školní učebně', ok: true },
                { t: 'Celý internet', why: 'Internet je celosvětová síť sítí, opak místní sítě.' },
                { t: 'Síť mobilního operátora po celé ČR', why: 'Síť po celé republice je rozlehlá síť (WAN).' },
                { t: 'Satelity obíhající Zemi', why: 'To rozhodně není „místní“ síť. 🛰️' }
              ]
            }
          ]
        }
      }
    ]
  },
  {
    id: 3,
    label: 'SEKTOR 3',
    icon: '🛡️',
    title: 'Štít',
    subtitle: 'Zabezpečení',
    intro: 'GLITCH krade hesla a rozesílá podvodné zprávy. Posuď rizika a postav štít.',
    rvp: 'INF-INF-004-ZV9-013',
    badge: 'sektor3',
    requires: [2],
    goals: [
      'Vytvoříš silné heslo a vysvětlíš, proč je silné.',
      'Rozpoznáš phishing.',
      'Posoudíš rizika a navrhneš zabezpečení (2FA, aktualizace, zálohy).'
    ],
        missions: [
      {
        id: '3-1',
        type: 'password',
        title: 'Nepřelomitelné heslo',
        briefing: 'GLITCH získal seznam školních hesel a zkouší je jedno po druhém. Zjisti, proč některá padnou hned, a nauč spolužáky vytvořit heslo, na které si nepřijde.',
        taunt: 'Heslo „Petr2011“? To mám rozlousknuté dřív, než mrkneš. 😈',
        cards: [
          {
            icon: '💻',
            title: 'Jak útočník láme hesla',
            text: [
              'Útočníci nezkoušejí hesla ručně. Výkonný počítač s grafickými kartami zvládne <b>miliardy pokusů za sekundu</b>.',
              'Nejdřív zkouší <b>seznamy nejčastějších hesel</b> (123456, heslo, qwertz…) a vzory jako <b>jméno + rok</b>.'
            ]
          },
          {
            icon: '📏',
            title: 'Délka vítězí',
            text: [
              'Každý znak navíc násobí počet možností. <b>Délka je důležitější než složitost</b> – 16 znaků je mnohem silnějších než 8 znaků plných symbolů.',
              'Skvělý trik je <b>heslová fráze</b>: několik náhodných slov za sebou, třeba <b>zubni-pasta-na-mesici-svitila</b>.'
            ]
          },
          {
            icon: '🗝️',
            title: 'Správce hesel a 2FA',
            text: [
              'Pro každou službu používej <b>jiné heslo</b>. Když jedno unikne, ostatní účty zůstanou v bezpečí. Zapamatovat si je pomůže <b>správce hesel</b>.',
              '<b>Dvoufázové ověření (2FA)</b> chce kromě hesla i kód z mobilu. Útočníkovi pak samotné heslo nestačí.'
            ]
          }
        ],
        data: {
          badge: 'heslo',
          badgeSeconds: YEAR * 1e6,
          steps: [
            {
              type: 'compare', a: 'Petr2011', b: 'k7#Lm9!q', better: 'b',
              whyWrong: 'Jméno + rok narození je jeden z prvních vzorů, které útočník zkouší. Vyber druhé.',
              explain: '„Petr2011“ padne okamžitě – jméno s rokem je klasika ze slovníku útočníků. Osm náhodných znaků vydrží déle, ale ani to není moc: jen pár dní.'
            },
            {
              type: 'compare', a: 'P@ssw0rd', b: 'Tm4!xQ9z#Lp2', better: 'b',
              whyWrong: 'Nahradit písmena za @ a 0 je trik, který útočníci dávno znají.',
              explain: '„P@ssw0rd“ je v seznamech nejčastějších hesel – záměny a→@ a o→0 nepomohou. Dvanáct náhodných znaků vydrží miliony let.'
            },
            {
              type: 'compare', a: 'qwertz1234', b: 'Mrkev&Pivo7Lampa', better: 'b',
              whyWrong: 'Řada kláves vedle sebe a čísla po sobě – to útočník zkusí hned.',
              explain: 'Řady na klávesnici (qwertz) a posloupnosti (1234) patří mezi první pokusy. Delší heslo z nesouvisejících slov s číslicí a znakem je nesrovnatelně silnější.'
            },
            {
              type: 'compare', a: 'Kz9!x', b: 'zubni-pasta-na-mesici-svitila', better: 'b',
              whyWrong: 'Krátké heslo nezachrání ani speciální znaky. Rozhoduje hlavně délka.',
              explain: 'Pět znaků padne za zlomek sekundy, i když obsahují symboly. Heslová fráze z pěti slov se dobře pamatuje a vydrží stovky let.'
            },
            {
              type: 'build',
              prompt: 'Kuba má heslo „kocicka“. Uprav ho tak, aby ho útočník lámal aspoň 100 let.',
              start: 'kocicka',
              goalSeconds: YEAR * 100,
              goalText: 'prolomení aspoň 100 let',
              explain: 'Z hesla, které padlo okamžitě, je teď heslo na staletí. Každý znak navíc násobí počet možností, které musí útočník vyzkoušet.'
            },
            {
              type: 'build',
              prompt: 'Vymysli heslovou frázi: aspoň 5 slov oddělených pomlčkou. Snadno se pamatuje, a přitom je silná.',
              start: '',
              goalSeconds: YEAR * 100,
              goalText: 'aspoň 5 slov a prolomení aspoň 100 let',
              minWords: 5,
              explain: 'Fráze z náhodných slov je dlouhá, tedy silná, a přitom zapamatovatelná. Pro každou službu ale použij jinou – a ideálně si je ukládej ve správci hesel.'
            }
          ]
        }
      },
      {
        id: '3-2',
        type: 'hotspot',
        title: 'Phishing alarm',
        briefing: 'Spolužákům přišel e-mail, který vypadá jako od jejich oblíbené herní platformy. Půlka třídy už chtěla kliknout. Než to udělají, najdi všechny znaky podvodu.',
        taunt: 'Ten e-mail jsem psal celou noc. Je dokonalý. Nikdo nic nepozná! 🎣😈',
        cards: [
          {
            icon: '🎣',
            title: 'Co je phishing',
            text: [
              '<b>Phishing</b> („rybaření“) je podvodná zpráva, která se tváří jako od důvěryhodné služby. Cílem je vylákat heslo, číslo karty nebo tě přimět spustit škodlivý soubor.',
              'Chodí e-mailem, SMS, ale i přes chat ve hrách nebo na sociálních sítích.'
            ]
          },
          {
            icon: '🚩',
            title: 'Varovné signály',
            text: [
              '<b>Nátlak a strašení</b> („do 24 hodin!“), <b>odměna zdarma</b>, <b>neosobní oslovení</b>, <b>chyby v textu</b>.',
              '<b>Podivná adresa odesílatele</b>, <b>odkaz na cizí web</b>, <b>žádost o heslo nebo kartu</b>, <b>podezřelá příloha</b>.'
            ]
          },
          {
            icon: '🔗',
            title: 'Jak číst odkaz',
            text: [
              'Rozhoduje <b>doména</b> – část adresy těsně před prvním lomítkem. V adrese <b>pixelplay.com.overeni-uctu.ru/login</b> je skutečná doména <b>overeni-uctu.ru</b>, ne pixelplay.com!',
              'Když si nejsi jistý, neklikej. Otevři si službu sám přes aplikaci nebo ručně napsanou adresu.'
            ]
          }
        ],
        data: {
          kind: 'email',
          task: 'Najdi v e-mailu všech 8 znaků podvodu. Klepni na každou podezřelou část.',
          badge: 'rybar',
          explain: 'Odhalil jsi všech 8 varovných signálů! Když si nejsi jistý, na nic neklikej a službu si otevři sám. Podvodný e-mail nahlas jako phishing a smaž ho.',
          parts: [
            { id: 'from', area: 'head', label: 'Od:', text: 'PixelPlay Podpora <podpora@pixelplay-odmeny.xyz>',
              spot: { name: 'Podivný odesílatel', why: 'Oficiální služba PixelPlay používá doménu pixelplay.com. Adresa „pixelplay-odmeny.xyz“ jen napodobuje název.' } },
            { id: 'to', area: 'head', label: 'Komu:', text: 'tvuj.ucet@email.cz',
              safe: 'Adresa příjemce je tvoje – to je v pořádku.' },
            { id: 'subject', area: 'head', label: 'Předmět:', style: 'subject', text: '⚠️ POSLEDNÍ ŠANCE!!! Váš účet bude SMAZÁN do 24 hodin',
              spot: { name: 'Nátlak a strašení', why: 'Velká písmena, vykřičníky a krátký termín mají vyvolat paniku, abys jednal rychle a nepřemýšlel.' } },
            { id: 'date', area: 'head', label: 'Datum:', style: 'small', text: 'dnes 3:12',
              safe: 'Čas odeslání sám o sobě nic neprozrazuje – e-maily chodí kdykoli.' },
            { id: 'greet', area: 'body', text: 'Vážený uživateli,',
              spot: { name: 'Neosobní oslovení', why: 'Služba, u které máš účet, zná tvou přezdívku. Obecné „Vážený uživateli“ posílají podvodníci tisícům lidí najednou.' } },
            { id: 'p1', area: 'body', plain: true, text: 'zaznamenali jsme podezřelou aktivitu na vašem herním účtu. Pokud účet neověříte, přijdete o všechny hry a předměty.' },
            { id: 'reward', area: 'body', text: 'Jako poděkování za ověření získáte ZDARMA 5 000 gemů 💎!',
              spot: { name: 'Odměna zdarma', why: 'Příliš dobré, aby to byla pravda. Lákání na odměnu je častá návnada.' } },
            { id: 'link', area: 'body', style: 'button', text: 'Ověřit účet', sub: 'Odkaz vede na: http://pixelplay.com.overeni-uctu.ru/login',
              spot: { name: 'Falešný odkaz', why: 'Skutečná doména je část těsně před prvním lomítkem: overeni-uctu.ru. Na pixelplay.com tě odkaz vůbec nevede.' } },
            { id: 'creds', area: 'body', text: 'K ověření budete potřebovat heslo k účtu a číslo platební karty.',
              spot: { name: 'Žádost o heslo a kartu', why: 'Žádná seriózní služba po tobě heslo ani číslo karty e-mailem nechce.' } },
            { id: 'attach', area: 'body', style: 'attach', text: 'faktura_overeni.pdf.exe',
              spot: { name: 'Nebezpečná příloha', why: 'Dvojitá přípona .pdf.exe: soubor se tváří jako PDF, ale je to spustitelný program – nejspíš malware.' } },
            { id: 'sign', area: 'foot', text: 'S pozdravem, Tým PixelPlay Podporra',
              spot: { name: 'Chyby v textu', why: 'Překlepy a divná čeština („Podporra“) často prozradí podvod – třeba strojový překlad.' } },
            { id: 'copy', area: 'foot', style: 'small', text: '© 2026 PixelPlay. Všechna práva vyhrazena.',
              safe: 'Řádek s copyrightem je běžný a sám o sobě nic neprozrazuje.' }
          ]
        }
      },
      {
        id: '3-3',
        type: 'hotspot',
        title: 'Bezpečnostní audit',
        briefing: 'Kuba ti půjčil mobil, ať se mu podíváš na zabezpečení. Nastavení vypadá… zajímavě. Najdi všechna rizika a ke každému navrhni správné opatření.',
        taunt: 'Kubův mobil je můj oblíbený. Dveře dokořán! 🚪😈',
        cards: [
          {
            icon: '⚖️',
            title: 'Posuď riziko',
            text: [
              'U každého problému se ptej: Co se může stát? Hrozí <b>ztráta</b> dat (rozbitý nebo ukradený telefon), <b>poškození</b> (malware) nebo <b>zneužití</b> (někdo se dostane k účtům)?',
              'Podle toho zvolíš vhodnou ochranu.'
            ]
          },
          {
            icon: '🛡️',
            title: 'Základní ochrana',
            text: [
              '<b>Zámek obrazovky</b>, <b>aktualizace</b>, <b>záloha dat</b> a <b>silná hesla s 2FA</b>.',
              'Kontroluj, jaká <b>oprávnění</b> mají aplikace, a dávej pozor na <b>veřejnou Wi-Fi</b> bez hesla.'
            ]
          }
        ],
        data: {
          kind: 'phone',
          title: 'Nastavení – Kubův mobil',
          task: 'Najdi v Kubově mobilu všech 6 bezpečnostních rizik a ke každému vyber správné opatření.',
          explain: 'Kubův mobil je zabezpečený! Zámek a 2FA brání zneužití, aktualizace a opatrnost s aplikacemi a Wi-Fi chrání před útoky a záloha před ztrátou dat.',
          parts: [
            { id: 'battery', style: 'row', text: '🔋 Baterie', sub: '64 %',
              safe: 'Stav baterie s bezpečností nesouvisí.' },
            { id: 'lock', style: 'row', text: '🔓 Zámek obrazovky', sub: 'Žádný',
              spot: { name: 'Bez zámku obrazovky',
                why: 'Když Kuba telefon ztratí, kdokoli se dostane k jeho zprávám, fotkám i účtům. Riziko zneužití dat.',
                fix: { q: 'Jak to opravíš?', options: [
                  { t: 'Nastavit PIN, gesto nebo otisk prstu', ok: true },
                  { t: 'Ztlumit zvonění', why: 'Zvonění s přístupem k datům nesouvisí.' },
                  { t: 'Zvětšit písmo', why: 'Velikost písma telefon nezabezpečí.' }
                ] } } },
            { id: 'dark', style: 'row', text: '🌙 Tmavý režim', sub: 'Zapnuto',
              safe: 'Tmavý režim šetří oči i baterii, bezpečnost neovlivňuje.' },
            { id: 'updates', style: 'row', text: '🔄 Aktualizace systému', sub: '14 čekajících · poslední před 9 měsíci',
              spot: { name: 'Neaktualizovaný systém',
                why: 'Aktualizace opravují bezpečnostní díry, které útočníci znají a zneužívají. Riziko poškození malwarem.',
                fix: { q: 'Jak to opravíš?', options: [
                  { t: 'Nainstalovat aktualizace a zapnout automatické aktualizace', ok: true },
                  { t: 'Vypnout upozornění na aktualizace', why: 'Tím problém jen schováš – bezpečnostní díry zůstanou.' },
                  { t: 'Restartovat Wi-Fi', why: 'Restart Wi-Fi díry v systému neopraví.' }
                ] } } },
            { id: 'wifi', style: 'row', text: '📶 Wi-Fi', sub: 'Automaticky se připojuje k „Free_WiFi_Nadrazi“ (bez hesla)',
              spot: { name: 'Otevřená Wi-Fi',
                why: 'Na otevřené Wi-Fi může útočník sledovat provoz nebo vytvořit falešnou síť se stejným jménem.',
                fix: { q: 'Jak to opravíš?', options: [
                  { t: 'Vypnout automatické připojování k otevřeným sítím', ok: true },
                  { t: 'Zvýšit hlasitost', why: 'Hlasitost s bezpečností sítě nesouvisí.' },
                  { t: 'Připojovat se k ní ještě častěji', why: 'Tím by se riziko jen zvýšilo.' }
                ] } } },
            { id: 'bt', style: 'row', text: '🎧 Bluetooth', sub: 'Připojeno: Kubova sluchátka',
              safe: 'Spárovaná vlastní sluchátka jsou v pořádku.' },
            { id: 'insta', style: 'row', text: '📸 Instagram', sub: 'Heslo „kuba2011“ · dvoufázové ověření vypnuto',
              spot: { name: 'Slabé heslo bez 2FA',
                why: 'Heslo „jméno + rok“ útočník uhodne okamžitě a bez 2FA mu pak nic dalšího nebrání. Riziko zneužití účtu.',
                fix: { q: 'Jak to opravíš?', options: [
                  { t: 'Silné heslo + zapnout dvoufázové ověření (2FA)', ok: true },
                  { t: 'Nastavit profil jako veřejný', why: 'Veřejný profil bezpečnost spíš zhorší.' },
                  { t: 'Změnit profilovou fotku', why: 'Fotka účet nezabezpečí.' }
                ] } } },
            { id: 'alarm', style: 'row', text: '⏰ Budík', sub: '6:45',
              safe: 'Budík je v pořádku – leda by tě budil moc brzo. 😴' },
            { id: 'backup', style: 'row', text: '☁️ Záloha fotek a kontaktů', sub: 'Vypnuto',
              spot: { name: 'Žádná záloha',
                why: 'Když se telefon rozbije, ztratí nebo ho někdo ukradne, Kuba přijde o všechny fotky a kontakty. Riziko ztráty dat.',
                fix: { q: 'Jak to opravíš?', options: [
                  { t: 'Zapnout automatickou zálohu (do cloudu nebo do počítače)', ok: true },
                  { t: 'Smazat staré fotky, ať je místo', why: 'Smazáním o data přijdeš hned. Před ztrátou je chrání záloha.' },
                  { t: 'Zapnout úsporný režim', why: 'Úsporný režim data nezálohuje.' }
                ] } } },
            { id: 'flash', style: 'row', text: '🔦 Svítilna SUPER', sub: 'Přístup: kontakty, poloha, mikrofon',
              spot: { name: 'Aplikace s přehnanými oprávněními',
                why: 'Svítilna nepotřebuje kontakty, polohu ani mikrofon. Taková aplikace může sbírat a prodávat Kubova data.',
                fix: { q: 'Jak to opravíš?', options: [
                  { t: 'Odebrat oprávnění, nebo aplikaci smazat', ok: true },
                  { t: 'Povolit jí ještě přístup k fotkám', why: 'To by riziko ještě zvětšilo!' },
                  { t: 'Nechat to být, je přece zdarma', why: '„Zdarma“ často znamená, že platíš svými daty.' }
                ] } } }
          ]
        }
      }
    ]
  },
  {
    id: 4,
    label: 'SEKTOR 4',
    icon: '🔮',
    title: 'Budoucnost',
    subtitle: 'Trendy a technologie',
    intro: 'GLITCH šíří o technologiích nesmysly. Odhal mýty a nauč se rozumně argumentovat.',
    rvp: 'INF-INF-004-ZV9-014',
    badge: 'futurolog',
    requires: [3],
    goals: [
      'Vysvětlíš principy a dopady AI, cloudu a chytrých zařízení.',
      'Rozlišíš mýty od faktů.',
      'Posoudíš argumenty pro a proti využití technologie.'
    ],
        missions: [
      {
        id: '4-1',
        type: 'quiz',
        title: 'Mýtus, nebo fakt?',
        briefing: 'GLITCH zaplavil školní chat nesmysly o technologiích. Než jim všichni uvěří, roztřiď tvrzení na mýty a fakta.',
        taunt: 'AI je kouzlo, cloud je obláček a datacentra běží na vzduch. Všechno pravda! 🧙‍♂️😈',
        cards: [
          {
            icon: '🤖',
            title: 'Jak funguje AI',
            text: [
              'Jazykové modely (jako chatboti) se učí z obrovského množství textů a pak <b>předpovídají, jaké slovo má následovat</b>.',
              'Text zní přesvědčivě, ale AI <b>nekontroluje pravdivost</b> a umí si vymýšlet. Když se učí ze zkreslených dat, převezme i jejich <b>předsudky</b>.'
            ]
          },
          {
            icon: '☁️',
            title: 'Cloud a datacentra',
            text: [
              '<b>Cloud</b> není obláček – jsou to <b>datacentra</b>: obří haly plné serverů, které někdo provozuje a chladí.',
              'Datacentra spotřebují <b>obrovské množství elektřiny</b> a s rozvojem AI jejich spotřeba roste.'
            ]
          },
          {
            icon: '🏠',
            title: 'Chytrá zařízení a e-odpad',
            text: [
              '<b>Internet věcí (IoT)</b> jsou zařízení připojená k internetu: žárovky, kamery, hodinky, lednice. Každé je malý počítač, který jde zneužít.',
              'Vyhozená elektronika je <b>elektroodpad</b> – obsahuje cenné kovy i jedovaté látky. Patří do sběru, ne do koše.'
            ]
          }
        ],
        data: {
          keepOrder: true,
          questions: [
            {
              q: '„AI rozumí textu stejně jako člověk.“',
              explain: 'Mýtus. Jazykové modely předpovídají slova podle vzorů z obrovského množství textů. Text zní chytře, ale to neznamená, že mu AI rozumí jako člověk.',
              options: [
                { t: '🔍 Mýtus', ok: true },
                { t: '✅ Fakt', why: 'Zamysli se, jak jazykový model vzniká – co doopravdy dělá s textem?' }
              ]
            },
            {
              q: '„AI se může naučit předsudky, když se učí ze zkreslených dat.“',
              explain: 'Fakt. AI se učí z dat. Když jsou zkreslená (například obsahují málo fotek určité skupiny lidí), AI chyby a předsudky převezme.',
              options: [
                { t: '🔍 Mýtus', why: 'AI není neutrální „sama od sebe“ – záleží, z čeho se učila.' },
                { t: '✅ Fakt', ok: true }
              ]
            },
            {
              q: '„Data v cloudu jsou uložená na konkrétních serverech v datacentrech.“',
              explain: 'Fakt. Cloud je jen hezké jméno pro počítače někoho jiného – servery v datacentrech, třeba na jiném kontinentu.',
              options: [
                { t: '🔍 Mýtus', why: 'Data nemůžou jen tak „plout“ – musí být fyzicky někde uložená.' },
                { t: '✅ Fakt', ok: true }
              ]
            },
            {
              q: '„Datacentra skoro nespotřebovávají elektřinu.“',
              explain: 'Mýtus. Datacentra spotřebují obrovské množství elektřiny na provoz a chlazení serverů – a s rozvojem AI spotřeba roste.',
              options: [
                { t: '🔍 Mýtus', ok: true },
                { t: '✅ Fakt', why: 'Představ si halu plnou tisíců počítačů, které běží nonstop a hřejí.' }
              ]
            },
            {
              q: '„Deepfake video může vypadat úplně věrohodně, i když je celé vymyšlené.“',
              explain: 'Fakt. Pomocí AI jde vytvořit video nebo hlas skutečného člověka, který nikdy nic takového neřekl. Proto ověřuj zdroj, než něčemu uvěříš.',
              options: [
                { t: '🔍 Mýtus', why: 'Dnešní nástroje AI umí obraz i hlas napodobit velmi přesvědčivě.' },
                { t: '✅ Fakt', ok: true }
              ]
            },
            {
              q: '„Chytrá žárovka nemůže být bezpečnostní riziko.“',
              explain: 'Mýtus. Každé zařízení připojené k internetu je malý počítač. S továrním heslem a bez aktualizací ho útočník může zneužít, třeba jako vstup do domácí sítě.',
              options: [
                { t: '🔍 Mýtus', ok: true },
                { t: '✅ Fakt', why: 'Je žárovka připojená k síti? Pak je to zařízení, které jde napadnout.' }
              ]
            },
            {
              q: '„Starý mobil je nejlepší vyhodit do směsného odpadu.“',
              explain: 'Mýtus. Elektroodpad obsahuje cenné kovy i jedovaté látky. Patří do sběrného dvora nebo sběrného boxu – nebo ho daruj či prodej.',
              options: [
                { t: '🔍 Mýtus', ok: true },
                { t: '✅ Fakt', why: 'V mobilu jsou baterie a kovy, které do běžného koše nepatří.' }
              ]
            },
            {
              q: '„Když je služba na internetu zdarma, často platíš svými daty.“',
              explain: 'Fakt. Mnoho bezplatných služeb vydělává na reklamě cílené podle toho, co o tobě ví.',
              options: [
                { t: '🔍 Mýtus', why: 'Provoz služeb stojí peníze. Odkud je asi berou, když za ně neplatíš?' },
                { t: '✅ Fakt', ok: true }
              ]
            }
          ]
        }
      },
      {
        id: '4-2',
        type: 'dialog',
        title: 'Kuba a referát',
        briefing: 'Kuba má do pátku napsat referát a dostal „geniální“ nápad. Promluv si s ním a přesvědč ho dobrými argumenty, jak AI používat rozumně.',
        taunt: 'Nech AI napsat všechno! Co by se mohlo pokazit? 🤖😈',
        data: {
          badge: 'advokat',
          start: 'n1',
          explain: 'AI je silný pomocník, ale nekontroluje pravdivost a za text zodpovídáš ty. Používej ji k učení, ne místo učení – a fakta vždy ověř.',
          cast: {
            kuba: { name: 'Kuba', icon: '🧑‍🎓' }
          },
          nodes: {
            n1: {
              lines: [
                { who: 'kuba', text: 'Hele, mám do pátku referát o sopkách. Nechám ho celý napsat AI, zkopíruju a mám klid. Dobrý plán, ne? 😎' }
              ],
              choices: [
                { t: 'AI si umí vymýšlet fakta, která znějí věrohodně. Všechno bys musel ověřit.', grade: 'strong',
                  why: 'AI generuje pravděpodobný text, ne ověřená fakta. Občas „halucinuje“ – vymyslí čísla, jména i zdroje.',
                  reply: [{ who: 'kuba', text: 'Vážně? Vždyť to vždycky zní tak chytře…' }], next: 'n2' },
                { t: 'AI je prostě blbá, nepoužívej ji.', grade: 'weak',
                  why: 'Paušální odsudek není argument. AI je užitečný nástroj – jde o to, jak ho používáš.',
                  reply: [{ who: 'kuba', text: 'Blbá? Mně napsala básničku za dvě vteřiny. To mě nepřesvědčí.' }] },
                { t: 'Jasně, AI ví všechno, co je na internetu, takže to bude správně.', grade: 'bad',
                  why: 'Mýtus! AI nemá přehled o všem a pravdivost nekontroluje – předpovídá slova podle vzorů v textech.',
                  reply: [{ who: 'kuba', text: 'Super, jdu na to! …Počkej, Ája říkala, že jí AI tvrdila, že Sněžka má dva tisíce metrů. Hmm.' }] }
              ]
            },
            n2: {
              lines: [
                { who: 'kuba', text: 'Dobře, fakta zkontroluju. Ale i tak – když to napíše AI na můj příkaz, je to přece můj referát, ne?' }
              ],
              choices: [
                { t: 'Když text jen zkopíruješ, odevzdáváš cizí práci jako svou. Je to jako opsat od spolužáka.', grade: 'strong',
                  why: 'Autorem textu nejsi ty. Pokud AI použiješ, je fér to přiznat – a hlavně by ses nic nenaučil.',
                  reply: [{ who: 'kuba', text: 'Hmm. Tak to jsem nedomyslel.' }], next: 'n3' },
                { t: 'Učitel to stejně pozná.', grade: 'weak',
                  why: 'Strach z odhalení není ten hlavní důvod. Podstatné je, že bys odevzdal cizí práci a nic se nenaučil.',
                  reply: [{ who: 'kuba', text: 'A co když nepozná? 😏' }] },
                { t: 'Jo, je to tvoje. AI je jen nástroj jako kalkulačka.', grade: 'bad',
                  why: 'Kalkulačka spočítá, co zadáš ty. Když AI napíše celý text, autorem nejsi ty.',
                  reply: [{ who: 'kuba', text: 'Takže můžu! …Počkej, Vítek za přesně tohle minulý týden dostal pětku.' }] }
              ]
            },
            n3: {
              lines: [
                { who: 'kuba', text: 'Tak jak ji teda použít, aby to bylo fér a k něčemu?' }
              ],
              choices: [
                { t: 'Ať ti vysvětlí, čemu nerozumíš, nebo navrhne osnovu. Text napiš sám, fakta ověř ve zdrojích a přiznej, že jsi AI použil.', grade: 'strong',
                  why: 'AI jako pomocník při učení je skvělá. Práce, ověření i zodpovědnost ale zůstávají na tobě.',
                  next: 'end' },
                { t: 'Prostě to po ní přepiš jinými slovy.', grade: 'weak',
                  why: 'Přeformulovaný text pořád není tvoje práce a chyby z něj nezmizí.',
                  reply: [{ who: 'kuba', text: 'To je furt její práce, jen v převleku, ne?' }] },
                { t: 'Nech ji napsat referát a pak ho prožeň programem, aby nešlo poznat, že je z AI.', grade: 'bad',
                  why: 'Tohle je vědomé podvádění. A chyby v textu stejně zůstanou.',
                  reply: [{ who: 'kuba', text: 'To zní jako plán zloducha. Něco jako GLITCH. 😬' }] }
              ]
            },
            end: {
              end: true,
              lines: [
                { who: 'kuba', text: 'Dobře, beru. Nechám si od AI vysvětlit, jak vzniká sopka, a referát napíšu sám. Díky, kámo! 🌋' }
              ]
            }
          }
        }
      },
      {
        id: '4-3',
        type: 'dialog',
        title: 'Kamera v obýváku',
        briefing: 'Táta koupil chytrou kameru, aby viděl, co doma dělá pes. Je nadšený a chce ji hned zapojit. Pomoz mu, ať se z kamery nestane okno pro cizí lidi.',
        taunt: 'Kamera v obýváku? Konečně budu mít co sledovat! 📺😈',
        data: {
          badge: 'advokat',
          start: 'n1',
          explain: 'Chytrá zařízení a cloud usnadňují život, ale sbírají data. Změň výchozí heslo, zjisti, kde se data ukládají, a sbírej jen to, co je opravdu potřeba.',
          cast: {
            tata:   { name: 'Táta',   icon: '👨' },
            glitch: { name: 'GLITCH', icon: '👾' }
          },
          nodes: {
            n1: {
              lines: [
                { who: 'tata', text: 'Koupil jsem chytrou kameru za 499 Kč! Přes aplikaci uvidím z práce, co dělá pes. Jen ji zapojím a hotovo, ne?' }
              ],
              choices: [
                { t: 'Nejdřív změň výchozí heslo a zapni dvoufázové ověření. Kamery s továrním heslem útočníci hledají automaticky.', grade: 'strong',
                  why: 'Chytrá zařízení (IoT) mívají slabá tovární hesla. Útočníci po internetu hledají právě taková zařízení.',
                  reply: [{ who: 'tata', text: 'Výchozí heslo je admin/admin… asi bych ho fakt měl změnit.' }], next: 'n2' },
                { t: 'Kamery jsou nebezpečné, radši ji vrať.', grade: 'weak',
                  why: 'Kamera není nebezpečná sama o sobě. Lepší je navrhnout, jak ji používat bezpečně.',
                  reply: [{ who: 'tata', text: 'Ale já chci vidět psa! Máš nějaký lepší důvod?' }] },
                { t: 'Jo, je to v pohodě. O naši kameru přece nikdo nemá zájem.', grade: 'bad',
                  why: 'Útočníci neútočí cíleně na vás – automaticky prohledávají internet a zneužijí každé nezabezpečené zařízení.',
                  reply: [
                    { who: 'tata', text: 'Přesně tak!' },
                    { who: 'glitch', text: 'Děkuji za nový výhled do obýváku! 👀' }
                  ] }
              ]
            },
            n2: {
              lines: [
                { who: 'tata', text: 'Hotovo, heslo je změněné. V aplikaci píšou, že se záznamy ukládají do cloudu. Co to vlastně znamená?' }
              ],
              choices: [
                { t: 'Že se video ukládá na servery firmy, třeba v jiné zemi. Měl bys vědět, kdo k němu má přístup.', grade: 'strong',
                  why: 'Cloud jsou datacentra plná serverů. Data tam má pod kontrolou firma, proto záleží na tom, komu je svěříš.',
                  reply: [{ who: 'tata', text: 'Takže naše video je u někoho na počítači? To je zajímavé…' }], next: 'n3' },
                { t: 'Cloud je takový internetový obláček, kde data jen tak plují.', grade: 'weak',
                  why: 'To je mýtus. Data leží na konkrétních serverech v datacentrech.',
                  reply: [{ who: 'tata', text: 'Plují? To mi nějak nesedí.' }] },
                { t: 'To nic neznamená, cloud je vždycky stoprocentně bezpečný.', grade: 'bad',
                  why: 'Žádné řešení není stoprocentně bezpečné. I cloudové služby mívají úniky dat.',
                  reply: [
                    { who: 'tata', text: 'Tak to jsem rád!' },
                    { who: 'glitch', text: 'Já taky. 😈' }
                  ] }
              ]
            },
            n3: {
              lines: [
                { who: 'tata', text: 'A kam ji dáme? Napadlo mě namířit ji na gauč, ať vidím celý obývák.' }
              ],
              choices: [
                { t: 'Namiř ji jen na psí pelíšek a nastav, ať se vypne, když jsme doma. Soukromí rodiny je důležité.', grade: 'strong',
                  why: 'Chytrá zařízení sbírají data o našem životě. Je fér, aby kamera snímala jen to nutné a všichni doma o ní věděli.',
                  next: 'end' },
                { t: 'To je jedno, kam ji dáš.', grade: 'weak',
                  why: 'Není to jedno – kamera v obýváku snímá celou rodinu.',
                  reply: [{ who: 'tata', text: 'Hmm, a souhlasila by s tím mamka?' }] },
                { t: 'Dej je do všech pokojů, ať máš přehled o všem.', grade: 'bad',
                  why: 'Natáčet ostatní bez jejich vědomí narušuje soukromí. A čím víc toho kamera vidí, tím víc může uniknout.',
                  reply: [
                    { who: 'tata', text: 'To by se mamce asi nelíbilo…' },
                    { who: 'glitch', text: 'Mně by se to líbilo moc! 📹' }
                  ] }
              ]
            },
            end: {
              end: true,
              lines: [
                { who: 'tata', text: 'Domluveno: kamera kouká jen na pelíšek a doma se vypne. Pes je pod dohledem a rodina má klid. Díky! 🐕' }
              ]
            }
          }
        }
      }
    ]
  },
  {
    id: 5,
    label: 'FINÁLE',
    icon: '👾',
    title: 'Souboj s GLITCHem',
    subtitle: 'Babička potřebuje nový počítač – a GLITCH číhá. Použij všechno, co ses naučil.',
    intro: 'Všechno, co ses naučil, teď použiješ najednou.',
    rvp: 'INF-INF-004-ZV9-012, 013, 014',
    badge: 'vitez',
    boss: true,
    requires: [1, 2, 3, 4],
    goals: ['Využiješ znalosti ze všech sektorů v praktické situaci.'],
       missions: [
      {
        id: '5-1',
        type: 'dialog',
        title: 'Babiččin notebook',
        briefing: 'Volala babička: chce si koupit počítač, aby mohla dělat videohovory s vnoučaty. GLITCH už o tom ví a chystá se ji nachytat na každém kroku. Pomoz jí – a poraz ho jednou provždy!',
        taunt: 'Tohle je moje poslední bitva. A babičky jsou moje specialita! 👵😈',
        data: {
          start: 'n1',
          explain: 'Porazil jsi GLITCHe! Vybral jsi vhodné zařízení i připojení, zabezpečil účet, odhalil podvod a pomohl rozhodnout o nové technologii s ohledem na výhody i rizika.',
          cast: {
            babi:   { name: 'Babička', icon: '👵' },
            glitch: { name: 'GLITCH',  icon: '👾' }
          },
          nodes: {
            n1: {
              lines: [
                { who: 'babi', text: 'Ahoj, zlatíčko! Chci počítač, abych vás mohla vidět přes videohovory a prohlížet fotky. Prodavač mi nabízel herní notebook za 40 000. Co myslíš?' }
              ],
              choices: [
                { t: 'Herní výkon nevyužiješ. Stačí levnější notebook nebo tablet s dobrou webkamerou, mikrofonem a větším displejem.', grade: 'strong',
                  why: 'Zařízení se vybírá podle potřeb. Na videohovory a fotky stačí běžný výkon, důležitá je kamera, mikrofon a displej.',
                  reply: [{ who: 'babi', text: 'Tak to ušetřím na dárky pro vnoučata! 🎁' }], next: 'n2' },
                { t: 'Kup ten nejlevnější, co tam mají.', grade: 'weak',
                  why: 'Nejlevnější nemusí mít použitelnou webkameru ani rozumný displej. Vybírej podle potřeb, ne jen podle ceny.',
                  reply: [{ who: 'babi', text: 'Ten nejlevnější měl obrazovku jako krabička od sirek…' }] },
                { t: 'Ber ten herní! Čím dražší, tím lepší.', grade: 'bad',
                  why: 'Výkonná grafika na videohovory potřeba není. Babička by přeplatila tisíce za výkon, který nevyužije.',
                  reply: [{ who: 'glitch', text: 'Ano! A k tomu RGB klávesnici, ať svítí jako vánoční stromeček! 🌈' }] }
              ]
            },
            n2: {
              lines: [
                { who: 'babi', text: 'Notebook mám! Doma mám Wi-Fi, ale v létě jsem na chalupě, kde žádná není. Jak tam budu volat?' }
              ],
              choices: [
                { t: 'Na chalupě můžeš sdílet mobilní data z telefonu přes hotspot. Doma se připojíš k vlastní Wi-Fi.', grade: 'strong',
                  why: 'Mobil umí vytvořit Wi-Fi síť z mobilních dat – ideální tam, kde jiné připojení není.',
                  reply: [{ who: 'babi', text: 'Telefon umí dělat Wi-Fi? To je ale chytrá věcička!' }], next: 'n3' },
                { t: 'Na chalupě to prostě nepůjde.', grade: 'weak',
                  why: 'Jde to – mobil umí vytvořit Wi-Fi z mobilních dat.',
                  reply: [{ who: 'babi', text: 'Ale vždyť tam mám na telefonu signál…' }] },
                { t: 'Připoj se přes Bluetooth k sousedovu rádiu.', grade: 'bad',
                  why: 'Bluetooth neslouží k připojení k internetu a rádio internet nemá.',
                  reply: [{ who: 'babi', text: 'K rádiu? Tam hraje dechovka, ne internet. 😄' }] }
              ]
            },
            n3: {
              lines: [
                { who: 'babi', text: 'Vnučka mi nastavila heslo „babicka1950“, ať ho nezapomenu. To je dobré, ne?' }
              ],
              choices: [
                { t: 'To útočník uhodne hned. Vymyslíme heslovou frázi, třeba pět slov o zahradě, a zapneme dvoufázové ověření.', grade: 'strong',
                  why: 'Heslová fráze je silná a zapamatovatelná. 2FA ochrání účet, i kdyby heslo uniklo.',
                  reply: [{ who: 'babi', text: 'Rajčata-okurky-mrkev-cibule-kopr! To si zapamatuju. 🥒' }], next: 'n4' },
                { t: 'Napiš si ho na papírek a nalep ho na monitor.', grade: 'weak',
                  why: 'Papírek na monitoru přečte každý návštěvník. Lepší je zapamatovatelná fráze nebo správce hesel.',
                  reply: [{ who: 'babi', text: 'Na monitor? To by si ho přečetla i paní z vedlejšího vchodu.' }] },
                { t: 'Je dobré, tvůj rok narození přece nikdo nezná.', grade: 'bad',
                  why: 'Jméno + rok patří mezi první vzory, které útočníci zkoušejí – a rok narození bývá snadno dohledatelný.',
                  reply: [{ who: 'glitch', text: 'babicka1950… Přihlášení úspěšné. Děkuji! 😈' }] }
              ]
            },
            n4: {
              lines: [
                { who: 'babi', text: 'Přišla mi SMS: „Vaše zásilka čeká, doplaťte 30 Kč na zasilka-doruceni.top.“ Mám zaplatit? Je to jen 30 korun.' }
              ],
              choices: [
                { t: 'Neplať a na odkaz neklikej! Je to podvod – adresa není oficiální a jde jim o číslo karty, ne o 30 korun.', grade: 'strong',
                  why: 'Podivná adresa, nátlak a žádost o platbu jsou typické znaky phishingu.',
                  reply: [{ who: 'babi', text: 'No tohle! Tak to smažu a nahlásím.' }], next: 'n5' },
                { t: 'Než cokoli zaplatíš, zavolej mi.', grade: 'weak',
                  why: 'Zeptat se je rozumné, ale babička by měla umět podvod poznat i sama: podivná adresa, nátlak, žádost o platbu.',
                  reply: [{ who: 'babi', text: 'Zavolám, ale co když nebudeš mít čas? Jak to poznám sama?' }] },
                { t: 'Zaplať, 30 Kč není moc.', grade: 'bad',
                  why: 'Podvodníkům nejde o 30 Kč, ale o údaje z karty – pak z ní můžou vybrat mnohem víc.',
                  reply: [{ who: 'glitch', text: 'Děkuji za číslo karty! 💳😈' }] }
              ]
            },
            n5: {
              lines: [
                { who: 'babi', text: 'Ještě jedna věc. Sousedka má chytrý reproduktor, se kterým si povídá. Mám si ho taky koupit?' }
              ],
              choices: [
                { t: 'Může pomoct – připomene léky nebo zavolá rodině. Ale pořád poslouchá, jestli ho oslovíš, a nahrávky může ukládat firma. Projdeme spolu nastavení soukromí.', grade: 'strong',
                  why: 'Dobrá argumentace zvažuje výhody i rizika. Rozhodnutí je na babičce – ale s informacemi o obou stranách.',
                  next: 'end' },
                { t: 'Ne, je to blbost.', grade: 'weak',
                  why: 'Bez argumentů to babičku nepřesvědčí a v rozhodnutí jí nepomůže.',
                  reply: [{ who: 'babi', text: 'Blbost? Sousedka je s ním spokojená…' }] },
                { t: 'Určitě! A nech ho zapnutý pořád, nic nenahrává.', grade: 'bad',
                  why: 'Hlasový asistent poslouchá, jestli ho oslovíš, a nahrávky dotazů se mohou ukládat. Je dobré o tom vědět a nastavit soukromí.',
                  reply: [{ who: 'glitch', text: 'Konečně si s babičkou popovídám. 🎙️😈' }] }
              ]
            },
            end: {
              end: true,
              lines: [
                { who: 'babi', text: 'Ty jsi ale šikula! Notebook mám, internet funguje, heslo je silné, podvodníky poznám a o reproduktoru si rozhodnu sama. Pojď, upeču ti buchty! 🥧' },
                { who: 'glitch', text: 'NEEE! Babička je zabezpečená… systém obnoven… restartuji se do bezpečného režimu… 😵' }
              ]
            }
          }
        }
      }
    ]
  }
];


// ===== Start aplikace ========================================

applyTheme();
window.addEventListener('hashchange', router);
router();