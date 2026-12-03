// Chess Trainer 2000 — главный модуль: партия против бота ~2000 Elo,
// «тренер» на полной силе Stockfish, разбор ошибок игрока.

import { Chess } from '../lib/chess.js';
import { Engine } from './engine.js';
import { Board, pieceUrl } from './board.js';
import * as Coach from './coach.js';
import { OPENINGS, findOpening } from './openings.js';

// ---------------- параметры ----------------
const BOT_MOVETIME = 800;                                   // время бота на ход, мс
const COACH_SEARCH = { multipv: 2, depth: 16, movetime: 1000 }; // анализ перед ходом игрока
const CHECK_SEARCH = { multipv: 1, depth: 14, movetime: 700 };  // проверка хода игрока
const BLUNDER = 1.5;       // падение оценки (в пешках), начиная с которого ход считается ошибкой
const INACCURACY = 0.6;

const STORE_SETTINGS = 'ct2000.settings';
const STORE_GAME = 'ct2000.game';
const STORE_OPENINGS = 'ct2000.openings';
const BOOK_DELAY = 450;    // пауза перед теоретическим ходом соперника, мс
const DEFAULTS = {
  color: 'w',
  elo: 2000,
  autoHints: true,
  secondArrow: true,
  evalBar: true,
  blunderCheck: true,
};

const ARROW_BEST = '#15781b';
const ARROW_SECOND = '#3692e7';
const ARROW_THREAT = '#d64f4f';

// ---------------- состояние ----------------
const $ = (id) => document.getElementById(id);
const settings = loadSettings();
const chess = new Chess();
const engine = new Engine('engine/stockfish.js');

let playerColor = 'w';
let phase = 'loading';     // loading | player | checking | bot | paused | over | error
let token = 0;             // меняется при новой игре/отмене — устаревшие расчёты игнорируются
let analysis = null;       // результат анализа текущей позиции игрока
let analysisPromise = null;
let hintVisible = false;
let lastVerdict = null;    // { cls, html } — оценка прошлого хода игрока
let evalScore = null;      // оценка для полосы (с точки зрения белых)
let botLastSan = null;
let mode = 'game';         // game — игра с ботом | opening — тренировка дебюта
let openingId = null;
let opErrors = 0;
let opHints = 0;
let opStage = 'practice';  // demo — просмотр | practice — с показом хода | test — проверка без подсказок
let botFull = false;       // бот на полной силе (после дебюта: «бой с сильным ботом»)
let demoPly = 0;
let demoTimer = null;
let demoPlaying = false;
const DEMO_STEP = 2200;    // пауза между ходами при просмотре, мс

const board = new Board($('board'), {
  canPick(sq) {
    if (phase !== 'player') return false;
    const p = chess.get(sq);
    return !!p && p.color === playerColor;
  },
  legalMoves(sq) {
    return chess.moves({ square: sq, verbose: true }).map((m) => ({ to: m.to, promotion: m.promotion, captured: m.captured }));
  },
  onMove(from, to) {
    onPlayerMove(from, to);
  },
});

// ---------------- настройки ----------------
function loadSettings() {
  try {
    return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(STORE_SETTINGS) || '{}'));
  } catch (_) {
    return Object.assign({}, DEFAULTS);
  }
}

function saveSettings() {
  try { localStorage.setItem(STORE_SETTINGS, JSON.stringify(settings)); } catch (_) { /* ignore */ }
}

function saveGame() {
  try {
    const moves = chess.history({ verbose: true }).map((m) => m.lan);
    localStorage.setItem(STORE_GAME, JSON.stringify({ playerColor, moves, mode, openingId, opErrors, opHints, opStage, botFull }));
  } catch (_) { /* ignore */ }
}

function restoreGame() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_GAME) || 'null');
    if (!data || !Array.isArray(data.moves)) return false;
    playerColor = data.playerColor === 'b' ? 'b' : 'w';
    chess.reset();
    for (const lan of data.moves) chess.move(uciToMove(lan));
    if (data.mode === 'opening' && findOpening(data.openingId)) {
      mode = 'opening';
      openingId = data.openingId;
      opErrors = data.opErrors || 0;
      opHints = data.opHints || 0;
      opStage = ['demo', 'practice', 'test'].includes(data.opStage) ? data.opStage : 'practice';
      if (opStage === 'demo') demoPly = data.moves.length;
    }
    botFull = !!data.botFull && mode === 'game';
    return true;
  } catch (_) {
    chess.reset();
    return false;
  }
}

function applySettings() {
  $('app').classList.toggle('hide-bar', !settings.evalBar);
  $('eloBadge').textContent = 'Бот ' + settings.elo;
  $('capLabelOpp').textContent = 'Бот ' + settings.elo;
  document.querySelectorAll('.elo-val').forEach((el) => { el.textContent = settings.elo; });
  $('optColor').value = settings.color;
  $('optElo').value = String(settings.elo);
  $('optAuto').checked = settings.autoHints;
  $('optSecond').checked = settings.secondArrow;
  $('optBar').checked = settings.evalBar;
  $('optBlunder').checked = settings.blunderCheck;
}

// ---------------- утилиты ----------------
function uciToMove(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined };
}

function other(c) {
  return c === 'w' ? 'b' : 'w';
}

let toastTimer = null;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

function setStatus(kind, text) {
  const el = $('status');
  el.className = 'status ' + kind;
  $('statusText').textContent = text;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ---------------- отрисовка ----------------
function renderPosition() {
  board.setPosition(chess.board());
  let checkSq = null;
  if (chess.inCheck()) {
    const turn = chess.turn();
    for (const row of chess.board()) for (const p of row) if (p && p.type === 'k' && p.color === turn) checkSq = p.square;
  }
  board.setCheck(checkSq);
  const hist = chess.history({ verbose: true });
  const last = hist[hist.length - 1];
  board.setLastMove(last ? last.from : null, last ? last.to : null);
  renderCaptures();
  updateEvalBar();
}

function renderCaptures() {
  const start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const count = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of chess.board()) for (const p of row) if (p && p.type !== 'k') count[p.color][p.type]++;
  const mat = { w: 0, b: 0 };
  for (const c of ['w', 'b']) for (const t in count[c]) mat[c] += count[c][t] * Coach.VALUE[t];
  // фигуры, которые ВЗЯЛ игрок, — это недостающие фигуры бота
  const html = (victimColor) => {
    let out = '';
    let prev = null;
    for (const t of ['q', 'r', 'b', 'n', 'p']) {
      const missing = Math.max(0, start[t] - count[victimColor][t]);
      for (let i = 0; i < missing; i++) {
        out += '<img src="' + pieceUrl(victimColor, t) + '" alt="" class="' + (prev && prev !== t ? 'gap' : '') + '">';
        prev = t;
      }
    }
    return out;
  };
  $('capMe').innerHTML = html(other(playerColor));
  $('capOpp').innerHTML = html(playerColor);
  const diff = mat[playerColor] - mat[other(playerColor)];
  $('diffMe').textContent = diff > 0 ? '+' + diff : '';
  $('diffOpp').textContent = diff < 0 ? '+' + (-diff) : '';
}

function updateEvalBar() {
  const frac = Coach.evalBarFraction(evalScore);
  $('evalWhite').style.width = (frac * 100).toFixed(1) + '%';
  $('evalbar').classList.toggle('flipped', playerColor === 'b');
  const txt = evalScore ? Coach.formatScore(evalScore) : '0.0';
  $('evalText').textContent = mode === 'opening' ? 'теория' : txt;
  $('coachScore').textContent = mode === 'opening' ? 'теория' : evalScore ? txt : '—';
  $('eloBadge').textContent = mode === 'opening' ? (opStage === 'demo' ? 'Просмотр' : opStage === 'test' ? 'Проверка' : 'Практика') : botLabel(true);
  $('capLabelOpp').textContent = botLabel(true);
}

// Универсальная отрисовка карточки тренера.
function setCoach({ phaseLabel = '', verdict = null, body = '', actions = null, bad = false }) {
  $('coachPhase').textContent = phaseLabel;
  const v = $('coachVerdict');
  if (verdict) {
    v.hidden = false;
    v.className = 'coach-verdict ' + (verdict.cls || '');
    v.innerHTML = verdict.html;
  } else {
    v.hidden = true;
    v.innerHTML = '';
  }
  $('coachBody').innerHTML = body;
  $('coachBody').scrollTop = 0;
  const a = $('coachActions');
  a.innerHTML = '';
  if (actions && actions.length) {
    a.hidden = false;
    for (const act of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn ' + (act.cls || '');
      b.textContent = act.label;
      b.addEventListener('click', act.onClick);
      a.appendChild(b);
    }
  } else {
    a.hidden = true;
  }
  $('coach').classList.toggle('bad', bad);
}

const spinner = (text) => '<div class="skeleton"><div class="spinner"></div><span>' + text + '</span></div>';

// ---------------- ход игрока ----------------
function startPlayerTurn() {
  phase = 'player';
  board.setInteractive(true);
  board.setMarks({});
  board.setArrows([]);
  setStatus('player', chess.inCheck() ? 'Ваш ход — вам шах!' : 'Ваш ход');
  hintVisible = settings.autoHints;
  analysis = null;
  const t = token;
  const fen = chess.fen();
  renderPlayerCoach();
  analysisPromise = engine
    .analyse({
      fen,
      ...COACH_SEARCH,
      onInfo(snap) {
        if (t !== token || phase !== 'player' || !snap.lines[0] || snap.depth < 8) return;
        evalScore = snap.lines[0].score;
        updateEvalBar();
      },
    })
    .then((r) => {
      if (t !== token || r.cancelled) return r;
      analysis = r;
      if (r.lines[0]) evalScore = r.lines[0].score;
      if (phase === 'player') {
        updateEvalBar();
        renderPlayerCoach();
      }
      return r;
    });
}

function renderPlayerCoach() {
  const bot = botLastSan ? '<div class="muted">Ход бота: <b>' + esc(botLastSan) + '</b></div>' : '';
  if (!analysis) {
    board.setArrows([]);
    setCoach({
      phaseLabel: '',
      verdict: lastVerdict,
      body: bot + (hintVisible ? spinner('Тренер анализирует позицию…') : '<div class="muted">Ваш ход. Нажмите «Подсказка», чтобы увидеть лучший ход с объяснением.</div>'),
    });
    return;
  }
  const exp = Coach.explainBest(analysis.fen, analysis.lines, playerColor);
  const warn = Coach.warnings(analysis.fen, playerColor);
  const warnHtml = warn.map((w) => '<div class="warn">⚠ ' + esc(w) + '</div>').join('');
  if (!exp) {
    setCoach({ verdict: lastVerdict, body: bot + '<div class="muted">Нет данных анализа.</div>' });
    return;
  }
  if (!hintVisible) {
    board.setArrows([]);
    setCoach({
      phaseLabel: '',
      verdict: lastVerdict,
      body: bot + '<div>' + esc(Coach.describeEval(exp.score, playerColor)) + ' (' + esc(exp.scoreText) + ').</div>' + warnHtml +
        '<div class="muted" style="margin-top:4px">Нажмите «Подсказка», чтобы увидеть лучший ход и объяснение.</div>',
    });
    return;
  }
  const arrows = [{ from: exp.from, to: exp.to, color: ARROW_BEST, opacity: 0.85, width: 0.17, label: '1' }];
  if (settings.secondArrow && exp.second && exp.second.uci !== exp.uci) {
    arrows.push({ from: exp.second.from, to: exp.second.to, color: ARROW_SECOND, opacity: 0.6, width: 0.12, label: '2' });
  }
  board.setArrows(arrows);
  let body = bot;
  body += '<div class="best">Лучший ход: <b>' + esc(exp.san) + '</b> <span class="muted">(' + esc(exp.scoreText) + ')</span></div>';
  body += '<ul>' + exp.reasons.map((r) => '<li>' + esc(r) + '</li>').join('') + '</ul>';
  body += '<div class="muted">' + esc(exp.evalText) + '.</div>';
  body += warnHtml;
  if (exp.second) body += '<div class="alt">Второй вариант: <b>' + esc(exp.second.san) + '</b> (' + esc(exp.second.scoreText) + ')</div>';
  if (exp.line) body += '<div class="line">' + esc(exp.line) + '</div>';
  setCoach({ phaseLabel: exp.phase, verdict: lastVerdict, body });
}

function askPromotion(color) {
  return new Promise((resolve) => {
    const box = $('promoBox');
    box.innerHTML = '';
    for (const t of ['q', 'r', 'b', 'n']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.style.backgroundImage = 'url(' + pieceUrl(color, t) + ')';
      b.setAttribute('aria-label', Coach.pieceName(t));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        $('promo').hidden = true;
        resolve(t);
      });
      box.appendChild(b);
    }
    $('promo').hidden = false;
    $('promo').onclick = () => {
      $('promo').hidden = true;
      resolve(null);
    };
  });
}

async function onPlayerMove(from, to) {
  if (phase !== 'player') return;
  const candidates = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (!candidates.length) return;
  let promotion;
  if (candidates.some((m) => m.promotion)) {
    promotion = await askPromotion(playerColor);
    if (!promotion || phase !== 'player') {
      renderPosition();
      return;
    }
  }
  const fenBefore = chess.fen();
  let move;
  try {
    move = chess.move({ from, to, promotion });
  } catch (_) {
    return;
  }
  phase = 'checking';
  board.setInteractive(false);
  board.setArrows([]);
  board.setMarks({});
  renderPosition();
  saveGame();
  if (mode === 'opening') {
    onOpeningMove(move);
    return;
  }
  const t = token;
  setStatus('thinking', 'Тренер проверяет ход…');
  setCoach({ verdict: null, body: spinner('Тренер оценивает ваш ход ' + esc(move.san) + '…') });

  engine.stopCurrent(); // досрочно завершаем анализ позиции до хода
  const pre = await analysisPromise;
  if (t !== token) return;
  await evaluatePlayerMove(fenBefore, move, pre, t);
}

async function evaluatePlayerMove(fenBefore, move, pre, t) {
  const lines = pre && !pre.cancelled ? pre.lines : [];
  if (!lines.length) {
    lastVerdict = null;
    return afterPlayerChecked();
  }
  const best = lines[0];
  const Eb = Coach.povNum(best.score, playerColor);
  let Ea;
  let afterScore = null;
  let reply = null;

  if (chess.isCheckmate()) {
    Ea = 100;
  } else if (chess.isGameOver()) {
    Ea = 0;
  } else if (move.lan === best.pv[0]) {
    Ea = Eb;
    afterScore = best.score;
    if (best.pv.length > 1) reply = { pv: best.pv.slice(1), score: best.score };
  } else if (lines[1] && move.lan === lines[1].pv[0]) {
    afterScore = lines[1].score;
    Ea = Coach.povNum(afterScore, playerColor);
    if (lines[1].pv.length > 1) reply = { pv: lines[1].pv.slice(1), score: lines[1].score };
  } else {
    const r = await engine.analyse({ fen: chess.fen(), ...CHECK_SEARCH });
    if (t !== token || r.cancelled) return;
    if (r.lines[0]) {
      afterScore = r.lines[0].score;
      Ea = Coach.povNum(afterScore, playerColor);
      reply = r.lines[0];
    } else {
      Ea = Eb;
    }
  }
  if (afterScore) {
    evalScore = afterScore;
    updateEvalBar();
  }

  const loss = Coach.clampEval(Eb) - Coach.clampEval(Ea);
  const bestSan = Coach.uciToSan(fenBefore, best.pv[0]);
  const isBest = move.lan === best.pv[0];
  const san = esc(move.san);
  const delta = ' (' + Coach.formatPawns(Eb) + ' → ' + Coach.formatPawns(Ea) + ')';

  if (isBest) {
    lastVerdict = { cls: 'good', html: '✓ <b>' + san + '</b> — отлично, это лучший ход движка!' };
  } else if (loss < 0.25) {
    lastVerdict = { cls: 'good', html: '✓ <b>' + san + '</b> — хороший ход, не хуже лучшего (' + esc(bestSan) + ').' };
  } else if (loss < INACCURACY) {
    lastVerdict = { cls: 'ok', html: '<b>' + san + '</b> — нормально, но точнее было <b>' + esc(bestSan) + '</b>' + esc(delta) + '.' };
  } else if (loss < BLUNDER) {
    lastVerdict = { cls: 'inacc', html: '?! <b>' + san + '</b> — неточность. Сильнее <b>' + esc(bestSan) + '</b>' + esc(delta) + '.' };
  } else {
    lastVerdict = { cls: 'bad', html: '?? <b>' + san + '</b> — ошибка' + esc(delta) + '. Лучше было <b>' + esc(bestSan) + '</b>.' };
  }

  const isBlunder = loss >= BLUNDER && Ea < 4 && Eb > -5 && !chess.isGameOver();
  if (isBlunder && settings.blunderCheck) {
    showBlunder(fenBefore, move, lines, reply, Eb, Ea, loss);
    return;
  }
  afterPlayerChecked();
}

function showBlunder(fenBefore, move, lines, reply, Eb, Ea, loss) {
  phase = 'paused';
  setStatus('paused', loss >= 3 ? 'Зевок! Разберите ошибку' : 'Ошибка! Разберите ход');
  const marks = {};
  marks[move.from] = 'mark-bad';
  marks[move.to] = 'mark-bad';
  board.setMarks(marks);
  const arrows = [];
  if (reply && reply.pv.length) {
    arrows.push({ from: reply.pv[0].slice(0, 2), to: reply.pv[0].slice(2, 4), color: ARROW_THREAT, opacity: 0.85, width: 0.17, label: '!' });
  }
  board.setArrows(arrows);

  const exp = Coach.explainBest(fenBefore, lines, playerColor);
  const threat = reply ? Coach.explainThreat(chess.fen(), reply, other(playerColor)) : '';
  let body = '<div>Оценка упала на <b>' + loss.toFixed(1) + '</b>: с ' + esc(Coach.formatPawns(Eb)) + ' до ' + esc(Coach.formatPawns(Ea)) + ' (для вас).</div>';
  if (threat) body += '<div class="warn">✗ ' + esc(threat) + '</div>';
  if (exp) {
    body += '<div class="best" style="margin-top:6px">Сильнее было: <b>' + esc(exp.san) + '</b> <span class="muted">(' + esc(exp.scoreText) + ')</span></div>';
    body += '<ul>' + exp.reasons.slice(0, 3).map((r) => '<li>' + esc(r) + '</li>').join('') + '</ul>';
    if (exp.line) body += '<div class="line">' + esc(exp.line) + '</div>';
  }
  setCoach({
    phaseLabel: loss >= 3 ? 'Зевок' : 'Ошибка',
    verdict: lastVerdict,
    body,
    bad: true,
    actions: [
      { label: 'Отменить ход', cls: 'danger', onClick: undo },
      { label: 'Продолжить', cls: 'ghost', onClick: () => { if (phase === 'paused') { board.setMarks({}); board.setArrows([]); afterPlayerChecked(); } } },
    ],
  });
}

function afterPlayerChecked() {
  if (chess.isGameOver()) {
    gameOver();
    return;
  }
  startBotTurn();
}

// ---------------- ход бота ----------------
function botLabel(short) {
  if (botFull) return short ? 'Бот MAX' : 'Сильный бот (полная сила)';
  return short ? 'Бот ' + settings.elo : 'Бот ' + settings.elo + ' Elo';
}

async function startBotTurn() {
  phase = 'bot';
  board.setInteractive(false);
  setStatus('thinking', botLabel() + ' думает…');
  setCoach({ verdict: lastVerdict, body: spinner(botFull ? 'Бот на полной силе ищет, как вас переиграть…' : botLabel() + ' выбирает ход…') });
  const t = token;
  const fen = chess.fen();
  const r = botFull
    ? await engine.analyse({ fen, multipv: 1, limitStrength: false, movetime: 1000 })
    : await engine.analyse({ fen, multipv: 1, limitStrength: true, elo: settings.elo, movetime: BOT_MOVETIME });
  if (t !== token || r.cancelled) return;
  if (!r.bestmove) {
    nextTurn();
    return;
  }
  let m;
  try {
    m = chess.move(uciToMove(r.bestmove));
  } catch (e) {
    setStatus('over', 'Ошибка движка');
    return;
  }
  botLastSan = m.san;
  renderPosition();
  saveGame();
  nextTurn();
}

function nextTurn() {
  if (mode === 'opening' && opStage === 'demo' && findOpening(openingId)) {
    demoPlaying = false;
    demoPly = chess.history().length;
    renderDemo();
    return;
  }
  if (mode === 'opening') {
    const op = findOpening(openingId);
    const ply = chess.history().length;
    if (!op) {
      mode = 'game';
    } else if (ply >= op.moves.length) {
      finishOpening();
      return;
    } else if (chess.turn() === playerColor) {
      openingPlayerTurn();
      return;
    } else {
      openingBookMove();
      return;
    }
  }
  if (chess.isGameOver()) {
    gameOver();
    return;
  }
  if (chess.turn() === playerColor) startPlayerTurn();
  else startBotTurn();
}

function gameOver() {
  phase = 'over';
  board.setInteractive(false);
  board.setArrows([]);
  let title;
  let text;
  if (chess.isCheckmate()) {
    const playerWon = chess.turn() !== playerColor;
    title = playerWon ? 'Мат! Вы победили 🎉' : 'Мат. Победил бот';
    text = playerWon
      ? 'Отличная партия: вы обыграли бота ' + settings.elo + ' Elo.'
      : 'Нажмите «Отменить», чтобы вернуться назад и найти защиту, или начните новую партию.';
    evalScore = { type: 'mate', value: 0 };
  } else {
    title = 'Ничья';
    if (chess.isStalemate()) text = 'Пат: у стороны, которая должна ходить, нет легальных ходов.';
    else if (chess.isThreefoldRepetition()) text = 'Троекратное повторение позиции.';
    else if (chess.isInsufficientMaterial()) text = 'Недостаточно материала для мата.';
    else text = 'Правило 50 ходов.';
    evalScore = { type: 'cp', value: 0 };
  }
  updateEvalBar();
  setStatus('over', title);
  setCoach({
    phaseLabel: 'Итог',
    verdict: lastVerdict,
    body: '<div class="best"><b>' + esc(title) + '</b></div><div>' + esc(text) + '</div>',
    actions: [{ label: 'Новая игра', cls: '', onClick: showStartScreen }],
  });
}


// ---------------- тренировка дебютов ----------------
function loadOpeningStats() {
  try { return JSON.parse(localStorage.getItem(STORE_OPENINGS) || '{}'); } catch (_) { return {}; }
}

function renderOpeningList(onlySide) {
  const stats = loadOpeningStats();
  const list = $('openingList');
  list.innerHTML = '';
  const groups = [
    { side: 'w', title: 'Дебюты за белых' },
    { side: 'b', title: 'Защиты за чёрных' },
  ].filter((g) => !onlySide || g.side === onlySide);
  $('openingTitle').textContent = onlySide === 'w' ? 'Тренировать дебют' : onlySide === 'b' ? 'Тренировать защиту' : 'Дебюты и защиты';
  for (const g of groups) {
    const h = document.createElement('div');
    h.className = 'op-group';
    h.textContent = g.title;
    list.appendChild(h);
    for (const op of OPENINGS.filter((o) => o.side === g.side)) {
      const st = stats[op.id];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'op-item';
      const plies = Math.ceil(op.moves.length / 2);
      b.innerHTML = '<img src="' + pieceUrl(op.side, 'n') + '" alt="">' +
        '<span class="op-text"><b>' + esc(op.name) + '</b><small>' + esc(op.about) + '</small></span>' +
        '<span class="op-stat">' + (st ? '✓ ' + st.done + '×' + (st.best === 0 ? '<br>без ошибок' : '<br>лучшее: ' + st.best + ' ош.') : plies + ' ходов') + '</span>';
      b.addEventListener('click', async () => {
        closeModals();
        if (!(await whenEngineReady())) return;
        startOpening(op.id);
      });
      list.appendChild(b);
    }
  }
}

function startOpening(id, stage = 'demo') {
  const op = findOpening(id);
  if (!op) return;
  token++;
  clearTimeout(demoTimer);
  engine.newGame();
  mode = 'opening';
  opStage = stage;
  botFull = false;
  openingId = id;
  opErrors = 0;
  opHints = 0;
  playerColor = op.side;
  chess.reset();
  lastVerdict = null;
  botLastSan = null;
  evalScore = null;
  analysis = null;
  board.setOrientation(playerColor);
  board.setMarks({});
  board.setArrows([]);
  renderPosition();
  saveGame();
  if (stage === 'demo') {
    toast(op.name + ': смотрим линию');
    demoPly = 0;
    demoPlaying = true;
    renderDemo();
    scheduleDemo(900);
    return;
  }
  toast(op.name + (stage === 'test' ? ': проверка без подсказок' : ': практика') + (op.side === 'w' ? ' (вы белыми)' : ' (вы чёрными)'));
  nextTurn();
}

// ---------- этап 1: просмотр линии ----------
function demoSet(ply) {
  const op = findOpening(openingId);
  chess.reset();
  for (let i = 0; i < ply; i++) chess.move(uciToMove(op.moves[i][0]));
  demoPly = ply;
  renderPosition();
  saveGame();
  renderDemo();
}

function scheduleDemo(delay) {
  clearTimeout(demoTimer);
  if (!demoPlaying) return;
  const t = token;
  demoTimer = setTimeout(() => {
    if (t !== token || mode !== 'opening' || opStage !== 'demo' || !demoPlaying) return;
    const op = findOpening(openingId);
    if (demoPly < op.moves.length) {
      demoSet(demoPly + 1);
      scheduleDemo(DEMO_STEP);
    } else {
      demoPlaying = false;
      renderDemo();
    }
  }, delay);
}

function demoControl(action) {
  const op = findOpening(openingId);
  if (action === 'prev') {
    demoPlaying = false;
    clearTimeout(demoTimer);
    demoSet(Math.max(0, demoPly - 1));
  } else if (action === 'next') {
    demoPlaying = false;
    clearTimeout(demoTimer);
    demoSet(Math.min(op.moves.length, demoPly + 1));
  } else if (action === 'toggle') {
    demoPlaying = !demoPlaying;
    if (demoPlaying && demoPly >= op.moves.length) demoSet(0);
    renderDemo();
    scheduleDemo(demoPly === 0 ? 600 : 900);
  } else if (action === 'restart') {
    demoPlaying = true;
    demoSet(0);
    scheduleDemo(600);
  }
}

function renderDemo() {
  const op = findOpening(openingId);
  phase = 'demo';
  board.setInteractive(false);
  board.setMarks({});
  const total = op.moves.length;
  const ended = demoPly >= total;
  setStatus(demoPlaying ? 'thinking' : 'over', ended ? 'Линия просмотрена' : 'Просмотр: ' + op.name);
  updateEvalBar();
  let body = '<div><b>' + esc(op.name) + '</b> <span class="muted">· ' + esc(op.eco) + ' · ' + demoPly + ' / ' + total + '</span></div>';
  body += '<div class="progress"><div style="width:' + Math.round((demoPly / total) * 100) + '%"></div></div>';
  if (demoPly === 0) {
    board.setArrows([]);
    body += '<div>' + esc(op.about) + '</div><div class="muted" style="margin-top:4px">Сначала посмотрите, как разыгрывается линия, затем сыграете её сами.</div>';
  } else {
    const [uci, comment] = op.moves[demoPly - 1];
    const mover = (demoPly - 1) % 2 === 0 ? 'w' : 'b';
    const mine = mover === playerColor;
    board.setArrows([{ from: uci.slice(0, 2), to: uci.slice(2, 4), color: mine ? ARROW_BEST : ARROW_SECOND, opacity: 0.75, width: 0.15 }]);
    const hist = chess.history({ verbose: true });
    const last = hist[hist.length - 1];
    body += '<div class="next-move">' + moveIcon(last.color, last.piece) + '<div><div>' + (mine ? '<span class="tag me">Ваш ход</span>' : '<span class="tag opp">Соперник</span>') +
      ' <b>' + esc(describeMove(last)) + '</b> <span class="muted">(' + esc(last.san) + ')</span></div><div class="nm-why">' + esc(comment) + '</div></div></div>';
  }
  if (ended) body += '<div class="task">Линия просмотрена. Теперь сыграйте её сами — внизу будет показан каждый ваш ход.</div>';
  const actions = ended
    ? [
        { label: '↺ Ещё раз', cls: 'ghost', onClick: () => demoControl('restart') },
        { label: 'Начать практику', cls: '', onClick: () => startOpening(op.id, 'practice') },
      ]
    : [
        { label: '‹', cls: 'ghost sm', onClick: () => demoControl('prev') },
        { label: demoPlaying ? '❚❚' : '▶', cls: 'ghost sm', onClick: () => demoControl('toggle') },
        { label: '›', cls: 'ghost sm', onClick: () => demoControl('next') },
        { label: 'К практике', cls: '', onClick: () => startOpening(op.id, 'practice') },
      ];
  setCoach({ phaseLabel: 'Просмотр', body, actions });
}

function moveIcon(color, type) {
  return '<img class="nm-icon" src="' + pieceUrl(color, type) + '" alt="">';
}

// «Конь g1 → f3», «Пешка e5 × d4», «Короткая рокировка (король e1 → g1)»
function describeMove(m) {
  if (m.flags.includes('k') || m.flags.includes('q')) {
    return (m.flags.includes('k') ? 'Короткая' : 'Длинная') + ' рокировка (король ' + m.from + ' → ' + m.to + ')';
  }
  let t = Coach.cap(Coach.pieceName(m.piece)) + ' ' + m.from + (m.captured ? ' × ' : ' → ') + m.to;
  if (m.promotion) t += ' = ' + Coach.pieceName(m.promotion);
  return t;
}

function describeUci(fen, uci) {
  try {
    const c = new Chess(fen);
    return c.move(uciToMove(uci));
  } catch (_) {
    return null;
  }
}

function bookComment(index) {
  const op = findOpening(openingId);
  return op && op.moves[index] ? op.moves[index][1] : '';
}

function openingBookMove() {
  const op = findOpening(openingId);
  phase = 'bot';
  board.setInteractive(false);
  setStatus('thinking', 'Соперник играет по теории…');
  const t = token;
  setTimeout(() => {
    if (t !== token || mode !== 'opening') return;
    const ply = chess.history().length;
    const m = chess.move(uciToMove(op.moves[ply][0]));
    botLastSan = m.san;
    renderPosition();
    saveGame();
    nextTurn();
  }, BOOK_DELAY);
}

function openingPlayerTurn(keepHint) {
  phase = 'player';
  board.setInteractive(true);
  board.setMarks({});
  hintVisible = !!keepHint;
  setStatus('player', opStage === 'test' ? 'Проверка: ваш ход по теории' : 'Практика: ваш ход');
  renderOpeningCoach();
}

function renderOpeningCoach() {
  const op = findOpening(openingId);
  const ply = chess.history().length;
  const total = op.moves.length;
  const done = Math.round((ply / total) * 100);
  let body = '<div><b>' + esc(op.name) + '</b> <span class="muted">· ' + esc(op.eco) + ' · ход ' + (Math.floor(ply / 2) + 1) + '</span></div>';
  body += '<div class="progress"><div style="width:' + done + '%"></div></div>';
  if (ply === 0) body += '<div class="muted">' + esc(op.about) + '</div>';
  if (ply > 0 && botLastSan) {
    body += '<div class="opp">Соперник: <b>' + esc(botLastSan) + '</b> — ' + esc(bookComment(ply - 1)) + '</div>';
  }
  const expected = op.moves[ply][0];
  if (hintVisible) {
    board.setArrows([{ from: expected.slice(0, 2), to: expected.slice(2, 4), color: ARROW_BEST, opacity: 0.85, width: 0.17 }]);
  } else {
    board.setArrows([]);
  }
  if (opStage === 'practice' || hintVisible) {
    const m = describeUci(chess.fen(), expected);
    if (m) {
      body += '<div class="next-move todo">' + moveIcon(m.color, m.piece) + '<div><div><span class="tag me">Сделайте ход</span> <b>' + esc(describeMove(m)) + '</b> <span class="muted">(' + esc(m.san) + ')</span></div>' +
        '<div class="nm-why">' + esc(bookComment(ply)) + '</div></div></div>';
    }
    if (!hintVisible) body += '<div class="muted small-note">Нужна стрелка на доске — нажмите «Подсказка».</div>';
  } else {
    body += '<div class="task">Проверка: найдите теоретический ход сами. Не уверены — «Подсказка».</div>';
  }
  body += '<div class="muted" style="margin-top:6px">Ошибок: ' + opErrors + ' · подсказок: ' + opHints + '</div>';
  setCoach({ phaseLabel: op.side === 'w' ? 'Дебют' : 'Защита', verdict: lastVerdict, body });
}

function onOpeningMove(move) {
  const op = findOpening(openingId);
  const ply = chess.history().length - 1;
  const expected = op.moves[ply][0];
  if (move.lan === expected) {
    lastVerdict = { cls: 'good', html: '✓ <b>' + esc(move.san) + '</b> — ' + esc(op.moves[ply][1]) };
    nextTurn();
    return;
  }
  opErrors++;
  saveGame();
  phase = 'paused';
  setStatus('paused', 'Не по теории');
  board.setMarks({ [move.from]: 'mark-bad', [move.to]: 'mark-bad' });
  board.setArrows([]);
  const fenBefore = move.before;
  const facts = Coach.analyseMove(fenBefore, expected);
  let idea = '';
  if (facts) {
    if (facts.castle) idea = 'Подумайте о безопасности короля.';
    else if (facts.capture) idea = 'Здесь нужно что-то взять.';
    else if (facts.development) idea = 'Подумайте, какая лёгкая фигура ещё не развита.';
    else if (facts.piece === 'p') idea = 'Правильный ход делает пешка.';
    else idea = 'Правильный ход делает ' + Coach.pieceName(facts.piece) + '.';
  }
  let body = '<div><b>' + esc(move.san) + '</b> — в линии «' + esc(op.name) + '» так не играют.</div>';
  if (idea) body += '<div class="warn">Подсказка-намёк: ' + esc(idea) + '</div>';
  setCoach({
    phaseLabel: 'Ошибка',
    verdict: null,
    body,
    bad: true,
    actions: [
      { label: 'Попробовать ещё', cls: '', onClick: () => retractOpeningMove(false) },
      { label: 'Показать ход', cls: 'ghost', onClick: () => { opHints++; retractOpeningMove(true); } },
    ],
  });
}

function retractOpeningMove(showHint) {
  if (phase !== 'paused' || mode !== 'opening') return;
  token++;
  chess.undo();
  board.setMarks({});
  renderPosition();
  saveGame();
  openingPlayerTurn(showHint);
}

function finishOpening() {
  const op = findOpening(openingId);
  phase = 'done';
  board.setInteractive(false);
  board.setArrows([]);
  const stats = loadOpeningStats();
  const st = stats[op.id] || { done: 0, best: null };
  st.done++;
  st.best = st.best === null ? opErrors : Math.min(st.best, opErrors);
  stats[op.id] = st;
  try { localStorage.setItem(STORE_OPENINGS, JSON.stringify(stats)); } catch (_) { /* ignore */ }
  setStatus('over', 'Линия пройдена!');
  const perfect = opErrors === 0 && opHints === 0;
  let body = '<div class="best"><b>' + esc(op.name) + '</b> — ' + (opStage === 'test' ? (perfect ? 'проверка без единой ошибки! 🎉' : 'проверка пройдена.') : 'практика пройдена.') + '</div>';
  body += '<div>Ошибок: <b>' + opErrors + '</b>, подсказок: <b>' + opHints + '</b>. Пройдено раз: ' + st.done + '.</div>';
  if (opStage === 'practice') {
    body += '<div class="muted" style="margin-top:4px">Следующий шаг — «Проверка»: та же линия, но ход уже не показывается. Или сразу в бой: сильный бот (полная сила Stockfish) будет стараться выиграть, а вам придётся менять план по ходу игры — тренер подскажет.</div>';
  } else {
    body += '<div class="muted" style="margin-top:4px">Теперь — бой: бот на полной силе Stockfish будет стараться вас обыграть из этой позиции. Тренер подсказывает лучшие ходы и разбирает ошибки.</div>';
  }
  const fight = { label: '⚔ Бой с сильным ботом', cls: '', onClick: fightBot };
  const actions = opStage === 'practice'
    ? [{ label: 'Проверка без подсказок', cls: 'ghost', onClick: () => startOpening(op.id, 'test') }, fight, { label: '↺ Посмотреть снова', cls: 'ghost', onClick: () => startOpening(op.id, 'demo') }]
    : [fight, { label: 'Повторить проверку', cls: 'ghost', onClick: () => startOpening(op.id, 'test') }];
  setCoach({ phaseLabel: 'Итог', verdict: lastVerdict, body, actions });
}

// ---------- этап 3: бой с сильным ботом из позиции дебюта ----------
function fightBot() {
  mode = 'game';
  openingId = null;
  botFull = true;
  lastVerdict = null;
  board.setArrows([]);
  saveGame();
  updateEvalBar();
  toast('Бот играет на полной силе — держитесь!');
  nextTurn();
}

// ---------------- кнопки ----------------
function undo() {
  if (phase === 'loading' || phase === 'error' || phase === 'menu' || phase === 'demo') return;
  const hist = chess.history({ verbose: true });
  if (!hist.some((m) => m.color === playerColor)) {
    toast('Нечего отменять');
    return;
  }
  token++;
  engine.cancelAll();
  $('promo').hidden = true;
  for (;;) {
    const m = chess.undo();
    if (!m || m.color === playerColor) break;
  }
  lastVerdict = null;
  botLastSan = null;
  analysis = null;
  board.setMarks({});
  board.setArrows([]);
  renderPosition();
  saveGame();
  toast('Ход отменён');
  nextTurn();
}

function hint() {
  if (phase === 'demo') {
    toast('Сейчас просмотр линии — нажмите «К практике», чтобы сыграть самому');
    return;
  }
  if (phase === 'paused') {
    toast('Сначала разберите ошибку: «Отменить ход» или «Продолжить»');
    return;
  }
  if (phase !== 'player') {
    toast(phase === 'over' ? 'Партия окончена' : 'Подсказка доступна в ваш ход');
    return;
  }
  hintVisible = true;
  if (mode === 'opening') {
    opHints++;
    saveGame();
    renderOpeningCoach();
    return;
  }
  renderPlayerCoach();
}

function newGame(colorPref) {
  token++;
  engine.newGame();
  playerColor = colorPref === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : colorPref;
  mode = 'game';
  openingId = null;
  botFull = false;
  clearTimeout(demoTimer);
  chess.reset();
  lastVerdict = null;
  botLastSan = null;
  evalScore = null;
  analysis = null;
  board.setOrientation(playerColor);
  board.setMarks({});
  board.setArrows([]);
  renderPosition();
  saveGame();
  toast(playerColor === 'w' ? 'Вы играете белыми' : 'Вы играете чёрными');
  nextTurn();
}

function openModal(id) {
  $(id).hidden = false;
}

function closeModals() {
  document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; });
}

function bindUI() {
  $('btnHint').addEventListener('click', hint);
  $('btnUndo').addEventListener('click', undo);
  $('btnNew').addEventListener('click', showStartScreen);
  $('btnSettings').addEventListener('click', () => openModal('settingsModal'));

  document.querySelectorAll('.modal').forEach((m) => {
    m.addEventListener('click', (e) => {
      if (e.target.hasAttribute('data-back')) {
        showStartScreen();
        return;
      }
      // стартовый экран закрывается только выбором режима
      if (m.id === 'startModal') return;
      if (e.target === m || e.target.hasAttribute('data-close')) closeModals();
    });
  });
  document.querySelectorAll('#startModal [data-mode]').forEach((b) => {
    b.addEventListener('click', () => {
      closeModals();
      if (b.dataset.mode === 'bot') {
        openModal('newModal');
      } else {
        renderOpeningList(b.dataset.mode);
        openModal('openingModal');
      }
    });
  });
  $('modeContinue').addEventListener('click', async () => {
    closeModals();
    if (!(await whenEngineReady())) return;
    resumeGame();
  });
  document.querySelectorAll('#newModal .pick').forEach((b) => {
    b.addEventListener('click', async () => {
      closeModals();
      if (!(await whenEngineReady())) return;
      newGame(b.dataset.color);
    });
  });

  $('optColor').addEventListener('change', (e) => { settings.color = e.target.value; saveSettings(); });
  $('optElo').addEventListener('change', (e) => {
    settings.elo = parseInt(e.target.value, 10) || 2000;
    saveSettings();
    applySettings();
    if (phase === 'bot') setStatus('thinking', 'Бот ' + settings.elo + ' Elo думает…');
  });
  $('optAuto').addEventListener('change', (e) => {
    settings.autoHints = e.target.checked;
    saveSettings();
    if (phase === 'player') {
      hintVisible = settings.autoHints;
      renderPlayerCoach();
    }
  });
  $('optSecond').addEventListener('change', (e) => {
    settings.secondArrow = e.target.checked;
    saveSettings();
    if (phase === 'player') renderPlayerCoach();
  });
  $('optBar').addEventListener('change', (e) => { settings.evalBar = e.target.checked; saveSettings(); applySettings(); });
  $('optBlunder').addEventListener('change', (e) => { settings.blunderCheck = e.target.checked; saveSettings(); });

  // запрет масштабирования жестами (на случай, если WebView игнорирует viewport)
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault());
  document.addEventListener('touchmove', (e) => {
    if (e.touches.length > 1) e.preventDefault();
  }, { passive: false });
}

// ---------------- запуск ----------------
let engineReady = null;   // Promise<boolean>: движок загружен

function whenEngineReady() {
  if (phase === 'error') return Promise.resolve(false);
  return engineReady;
}

// Есть ли незаконченная партия/линия, которую можно продолжить.
function hasResumableGame() {
  if (mode === 'opening') {
    const op = findOpening(openingId);
    if (op && chess.history().length >= op.moves.length) return false; // линия уже пройдена
  }
  return chess.history().length > 0 && !chess.isGameOver();
}

function showStartScreen() {
  closeModals();
  const cont = $('modeContinue');
  if (hasResumableGame() && phase !== 'over') {
    const op = mode === 'opening' ? findOpening(openingId) : null;
    $('continueInfo').textContent = op
      ? (op.side === 'w' ? 'Дебют: ' : 'Защита: ') + op.name + (opStage === 'demo' ? ' (просмотр)' : opStage === 'test' ? ' (проверка)' : ' (практика)')
      : (botFull ? 'Бой с сильным ботом, ход ' : 'Партия против бота, ход ') + (Math.floor(chess.history().length / 2) + 1) + (playerColor === 'w' ? ', вы белыми' : ', вы чёрными');
    cont.hidden = false;
  } else {
    cont.hidden = true;
  }
  openModal('startModal');
}

// Возобновление: если партия уже идёт (кнопка «Новая игра» посреди игры) —
// просто закрываем меню; если приложение только открыто — запускаем ход.
function resumeGame() {
  if (phase === 'menu') {
    const hist = chess.history({ verbose: true });
    const last = hist[hist.length - 1];
    if (last && last.color !== playerColor) botLastSan = last.san;
    nextTurn();
  }
}

async function boot() {
  applySettings();
  bindUI();
  if (!restoreGame()) {
    playerColor = settings.color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : settings.color;
  }
  board.setOrientation(playerColor);
  renderPosition();
  phase = 'menu';
  board.setInteractive(false);
  setStatus('thinking', 'Загрузка движка…');
  setCoach({ body: '<div class="muted">Выберите режим: игра с ботом, тренировка дебюта или защиты.</div>' });
  engine.onError = (err) => {
    phase = 'error';
    setStatus('over', 'Движок недоступен');
    setCoach({ body: '<div class="warn">' + esc(err.message) + '</div>' });
  };
  engineReady = engine.init().then(
    () => {
      if (phase === 'menu') setStatus('over', 'Выберите режим');
      return true;
    },
    (err) => {
      engine.onError(err);
      return false;
    },
  );
  showStartScreen();
}

boot();
