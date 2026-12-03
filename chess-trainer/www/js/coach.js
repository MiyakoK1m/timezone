// «Тренер»: превращает сухой вывод движка (оценка + главный вариант)
// в понятное объяснение на русском языке.
// Тактические мотивы (вилка, связка, вскрытый шах, висящие фигуры, выигрыш
// материала) распознаются собственным генератором атак по позиции.

import { Chess } from '../lib/chess.js';

const FILES = 'abcdefgh';
export const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

const NAME = {
  nom: { p: 'пешка', n: 'конь', b: 'слон', r: 'ладья', q: 'ферзь', k: 'король' },
  acc: { p: 'пешку', n: 'коня', b: 'слона', r: 'ладью', q: 'ферзя', k: 'короля' },
  gen: { p: 'пешки', n: 'коня', b: 'слона', r: 'ладьи', q: 'ферзя', k: 'короля' },
};

export function pieceName(type, form = 'nom') {
  return NAME[form][type];
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------- оценки ----------------

// Число в пешках с точки зрения БЕЛЫХ. Мат кодируется как ±(100 - N).
export function scoreToNum(score) {
  if (!score) return 0;
  if (score.type === 'mate') {
    if (score.value > 0) return 100 - score.value;
    if (score.value < 0) return -100 - score.value;
    return 0;
  }
  return score.value / 100;
}

// Оценка с точки зрения цвета color ('w' | 'b').
export function povNum(score, color) {
  const n = scoreToNum(score);
  return color === 'w' ? n : -n;
}

export function clampEval(x, lim = 10) {
  return Math.max(-lim, Math.min(lim, x));
}

// Текст оценки с точки зрения белых: «+1.4», «−0.3», «#3», «#−2».
export function formatScore(score) {
  if (!score) return '0.0';
  if (score.type === 'mate') {
    if (score.value === 0) return '#';
    return score.value > 0 ? '#' + score.value : '#−' + Math.abs(score.value);
  }
  const v = score.value / 100;
  if (Math.abs(v) < 0.05) return '0.0';
  return (v > 0 ? '+' : '−') + Math.abs(v).toFixed(1);
}

export function formatPawns(x) {
  if (Math.abs(x) >= 90) return x > 0 ? 'мат' : 'мат в пользу соперника';
  if (Math.abs(x) < 0.05) return '0.0';
  return (x > 0 ? '+' : '−') + Math.abs(x).toFixed(1);
}

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

// Словесное описание оценки с точки зрения игрока.
export function describeEval(score, color) {
  if (score && score.type === 'mate') {
    const n = Math.abs(score.value);
    const good = (score.value > 0) === (color === 'w');
    const moves = n + ' ' + plural(n, 'ход', 'хода', 'ходов');
    return good ? 'У вас форсированный мат в ' + moves : 'Соперник ставит мат в ' + moves;
  }
  const x = povNum(score, color);
  if (x >= 3) return 'У вас решающий перевес';
  if (x >= 1.5) return 'У вас явный перевес';
  if (x >= 0.6) return 'У вас небольшой перевес';
  if (x > -0.6) return 'Позиция примерно равна';
  if (x > -1.5) return 'У соперника небольшой перевес';
  if (x > -3) return 'У соперника явный перевес';
  return 'У соперника решающий перевес';
}

// Доля полосы оценки для белых (0..1), сглаженная как вероятность выигрыша.
export function evalBarFraction(score) {
  if (!score) return 0.5;
  if (score.type === 'mate') {
    if (score.value === 0) return 0.5;
    return score.value > 0 ? 1 : 0;
  }
  const cp = Math.max(-1500, Math.min(1500, score.value));
  const p = 1 / (1 + Math.exp(-0.004 * cp));
  return Math.max(0.03, Math.min(0.97, p));
}

// ---------------- позиция и атаки ----------------

function sqToXY(sq) {
  return [FILES.indexOf(sq[0]), parseInt(sq[1], 10) - 1];
}
function xyToSq(x, y) {
  if (x < 0 || x > 7 || y < 0 || y > 7) return null;
  return FILES[x] + (y + 1);
}

export function readPosition(chess) {
  const pos = {};
  for (const row of chess.board()) {
    for (const p of row) if (p) pos[p.square] = { color: p.color, type: p.type };
  }
  return pos;
}

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

function dirsFor(type) {
  if (type === 'r') return ROOK_DIRS;
  if (type === 'b') return BISHOP_DIRS;
  if (type === 'q') return ROOK_DIRS.concat(BISHOP_DIRS);
  return [];
}

// Клетки, которые бьёт фигура на sq (занятые тоже входят).
export function attacksFrom(pos, sq) {
  const p = pos[sq];
  if (!p) return [];
  const [x, y] = sqToXY(sq);
  const out = [];
  if (p.type === 'p') {
    const dy = p.color === 'w' ? 1 : -1;
    for (const dx of [-1, 1]) {
      const s = xyToSq(x + dx, y + dy);
      if (s) out.push(s);
    }
  } else if (p.type === 'n' || p.type === 'k') {
    for (const [dx, dy] of p.type === 'n' ? KNIGHT : KING) {
      const s = xyToSq(x + dx, y + dy);
      if (s) out.push(s);
    }
  } else {
    for (const [dx, dy] of dirsFor(p.type)) {
      let cx = x + dx;
      let cy = y + dy;
      while (true) {
        const s = xyToSq(cx, cy);
        if (!s) break;
        out.push(s);
        if (pos[s]) break;
        cx += dx;
        cy += dy;
      }
    }
  }
  return out;
}

export function attackersOf(pos, target, color) {
  const res = [];
  for (const sq in pos) {
    if (pos[sq].color !== color) continue;
    if (attacksFrom(pos, sq).includes(target)) res.push(sq);
  }
  return res;
}

// Фигура «висит»: её можно выгодно взять (атакует более дешёвая фигура
// или фигура вообще не защищена).
export function isHanging(pos, sq) {
  const p = pos[sq];
  if (!p || p.type === 'k') return false;
  const enemy = p.color === 'w' ? 'b' : 'w';
  const attackers = attackersOf(pos, sq, enemy);
  if (attackers.length === 0) return false;
  const minAtt = Math.min(...attackers.map((s) => VALUE[pos[s].type]));
  if (minAtt < VALUE[p.type]) return true;
  return attackersOf(pos, sq, p.color).length === 0;
}

export function hangingPieces(pos, color) {
  return Object.keys(pos)
    .filter((sq) => pos[sq].color === color && isHanging(pos, sq))
    .sort((a, b) => VALUE[pos[b].type] - VALUE[pos[a].type]);
}

function material(pos, color) {
  let s = 0;
  for (const sq in pos) if (pos[sq].color === color && pos[sq].type !== 'k') s += VALUE[pos[sq].type];
  return s;
}

function kingSquare(pos, color) {
  for (const sq in pos) if (pos[sq].color === color && pos[sq].type === 'k') return sq;
  return null;
}

function uciToMove(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined };
}

// Играет вариант и возвращает SAN-ходы (останавливается на первом нелегальном).
export function pvToSan(fen, pv, max = 8) {
  const c = new Chess(fen);
  const out = [];
  for (const uci of pv.slice(0, max)) {
    try {
      const m = c.move(uciToMove(uci));
      out.push(m.san);
    } catch (_) {
      break;
    }
  }
  return out;
}

// «12. Nf3 Nc6 13. d4» — с номерами ходов.
export function pvToText(fen, pv, max = 8) {
  const parts = fen.split(' ');
  let moveNo = parseInt(parts[5], 10) || 1;
  let turn = parts[1];
  const sans = pvToSan(fen, pv, max);
  const out = [];
  sans.forEach((san, i) => {
    if (turn === 'w') out.push(moveNo + '. ' + san);
    else if (i === 0) out.push(moveNo + '... ' + san);
    else out.push(san);
    if (turn === 'b') moveNo++;
    turn = turn === 'w' ? 'b' : 'w';
  });
  return out.join(' ');
}

export function uciToSan(fen, uci) {
  return pvToSan(fen, [uci], 1)[0] || uci;
}

// Материальный перевес в винительном падеже: «на ладью», «выигрывает пешку».
function materialWord(n) {
  const r = Math.round(n);
  if (n >= 8) return 'ферзя (≈' + r + ' ' + plural(r, 'пешка', 'пешки', 'пешек') + ' материала)';
  if (n >= 4.5) return 'ладью (≈' + r + ' ' + plural(r, 'пешка', 'пешки', 'пешек') + ' материала)';
  if (n >= 2.5) return 'лёгкую фигуру (≈' + r + ' ' + plural(r, 'пешка', 'пешки', 'пешек') + ' материала)';
  if (n >= 1.5) return 'качество или две пешки';
  return 'пешку';
}

// Изменение материала (с точки зрения стороны, начинающей вариант) после
// розыгрыша главного варианта на глубину до 6 полуходов (чётное число,
// чтобы учесть ответное взятие).
function pvMaterialGain(fen, pv) {
  const c = new Chess(fen);
  const me = c.turn();
  const opp = me === 'w' ? 'b' : 'w';
  const start = readPosition(c);
  const base = material(start, me) - material(start, opp);
  let best = null;
  const limit = Math.min(pv.length, 6);
  for (let i = 0; i < limit; i++) {
    try {
      c.move(uciToMove(pv[i]));
    } catch (_) {
      break;
    }
    if (i % 2 === 1 || i === limit - 1) {
      const pos = readPosition(c);
      best = material(pos, me) - material(pos, opp) - base;
    }
  }
  return best || 0;
}

// ---------------- анализ одного хода ----------------

// Разбирает ход uci в позиции fen. Возвращает набор фактов о ходе.
export function analyseMove(fen, uci) {
  const c = new Chess(fen);
  const before = readPosition(c);
  const me = c.turn();
  const opp = me === 'w' ? 'b' : 'w';
  let move;
  try {
    move = c.move(uciToMove(uci));
  } catch (_) {
    return null;
  }
  const after = readPosition(c);
  const fullmove = parseInt(fen.split(' ')[5], 10) || 1;
  const piece = move.piece;
  const facts = {
    san: move.san,
    from: move.from,
    to: move.to,
    piece,
    color: me,
    fullmove,
    capture: move.captured || null,
    promotion: move.promotion || null,
    castle: move.flags.includes('k') ? 'short' : move.flags.includes('q') ? 'long' : null,
    check: c.inCheck(),
    mate: c.isCheckmate(),
    stalemate: c.isStalemate(),
    discovered: false,
    fork: null,
    pin: null,
    attacks: [],
    escaped: false,
    defends: [],
    development: false,
    centerPawn: false,
    centralizes: false,
    openFile: false,
    passedPush: false,
    kingActivity: false,
  };

  // вскрытый шах
  if (facts.check) {
    const ksq = kingSquare(after, opp);
    const checkers = attackersOf(after, ksq, me);
    facts.discovered = checkers.some((s) => s !== move.to);
    facts.doubleCheck = checkers.length > 1;
  }

  // атаки перемещённой фигуры
  const targets = attacksFrom(after, move.to).filter((s) => after[s] && after[s].color === opp);
  const myVal = VALUE[piece];
  const meaningful = targets.filter((s) => {
    const t = after[s];
    if (t.type === 'k') return true;
    if (VALUE[t.type] > myVal) return true;
    return attackersOf(after, s, opp).length === 0 && t.type !== 'p';
  });
  // фигура, поставившая вилку, не должна сама просто висеть под боем
  const selfSafe = !isHanging(after, move.to) || meaningful.some((s) => after[s].type === 'k');
  if (meaningful.length >= 2 && selfSafe) {
    facts.fork = meaningful
      .sort((a, b) => VALUE[after[b].type] - VALUE[after[a].type])
      .slice(0, 2)
      .map((s) => ({ sq: s, type: after[s].type }));
  } else if (meaningful.length === 1 && after[meaningful[0]].type !== 'k') {
    facts.attacks = meaningful.map((s) => ({ sq: s, type: after[s].type }));
  }

  // связка (для дальнобойных фигур)
  if (['b', 'r', 'q'].includes(piece)) {
    const [x0, y0] = sqToXY(move.to);
    for (const [dx, dy] of dirsFor(piece)) {
      let x = x0 + dx;
      let y = y0 + dy;
      let first = null;
      while (true) {
        const s = xyToSq(x, y);
        if (!s) break;
        if (after[s]) {
          if (!first) {
            if (after[s].color !== opp) break;
            first = s;
          } else {
            const second = after[s];
            if (second.color === opp && VALUE[second.type] > VALUE[after[first].type] && after[first].type !== 'k') {
              facts.pin = { sq: first, type: after[first].type, behindSq: s, behind: second.type, absolute: second.type === 'k' };
            }
            break;
          }
        }
        x += dx;
        y += dy;
      }
      if (facts.pin) break;
    }
  }

  // уход из-под удара
  if (piece !== 'k' && isHanging(before, move.from) && !isHanging(after, move.to)) facts.escaped = true;

  // защита своих фигур, которые висели до хода
  const hangingBefore = hangingPieces(before, me).filter((s) => s !== move.from);
  facts.defends = hangingBefore
    .filter((s) => after[s] && !isHanging(after, s))
    .map((s) => ({ sq: s, type: after[s].type }));

  // дебютные принципы
  const homeRank = me === 'w' ? '1' : '8';
  if ((piece === 'n' || piece === 'b') && move.from[1] === homeRank) facts.development = true;
  if (piece === 'p' && ['d4', 'e4', 'd5', 'e5', 'c4', 'c5'].includes(move.to)) facts.centerPawn = true;
  const [tx, ty] = sqToXY(move.to);
  if ((piece === 'n' || piece === 'b' || piece === 'q') && tx >= 2 && tx <= 5 && ty >= 2 && ty <= 5) {
    const [fx, fy] = sqToXY(move.from);
    const distBefore = Math.abs(fx - 3.5) + Math.abs(fy - 3.5);
    const distAfter = Math.abs(tx - 3.5) + Math.abs(ty - 3.5);
    facts.centralizes = distAfter < distBefore;
  }

  // ладья на открытую / полуоткрытую вертикаль
  if (piece === 'r' && move.from[0] !== move.to[0]) {
    const file = move.to[0];
    let mine = 0;
    let theirs = 0;
    for (let r = 1; r <= 8; r++) {
      const p = after[file + r];
      if (p && p.type === 'p') {
        if (p.color === me) mine++;
        else theirs++;
      }
    }
    if (mine === 0) facts.openFile = theirs === 0 ? 'open' : 'half';
  }

  // продвижение проходной пешки
  if (piece === 'p' && !move.promotion) {
    const [px, py] = sqToXY(move.to);
    const dir = me === 'w' ? 1 : -1;
    let passed = true;
    for (let y = py + dir; y >= 0 && y <= 7 && passed; y += dir) {
      for (const dx of [-1, 0, 1]) {
        const s = xyToSq(px + dx, y);
        if (s && after[s] && after[s].type === 'p' && after[s].color === opp) passed = false;
      }
    }
    facts.passedPush = passed;
  }

  // активный король в эндшпиле
  const heavy = Object.values(after).filter((p) => p.type === 'q' || p.type === 'r' || p.type === 'b' || p.type === 'n').length;
  if (piece === 'k' && !facts.castle && heavy <= 4) {
    const [kx, ky] = sqToXY(move.to);
    const [fx, fy] = sqToXY(move.from);
    facts.kingActivity = Math.abs(kx - 3.5) + Math.abs(ky - 3.5) < Math.abs(fx - 3.5) + Math.abs(fy - 3.5);
  }

  facts.canStillCastle = c.getCastlingRights ? hasCastlingRights(c, me) : false;
  facts.afterFen = c.fen();
  return facts;
}

function hasCastlingRights(c, color) {
  try {
    const r = c.getCastlingRights(color);
    return !!(r && (r.k || r.q));
  } catch (_) {
    return false;
  }
}

// ---------------- построение объяснений ----------------

// Объяснение лучшего хода для игрока.
// lines — результат движка (оценки с точки зрения белых), color — цвет игрока.
export function explainBest(fen, lines, color) {
  const best = lines[0];
  if (!best || !best.pv.length) return null;
  const second = lines[1] || null;
  const uci = best.pv[0];
  const f = analyseMove(fen, uci);
  if (!f) return null;
  const reasons = [];
  const evalBest = povNum(best.score, color);
  const gain = pvMaterialGain(fen, best.pv);
  const opening = f.fullmove <= 10;

  // --- тактика / атака ---
  if (best.score.type === 'mate' && best.score.value !== 0 && (best.score.value > 0) === (color === 'w')) {
    const n = Math.abs(best.score.value);
    reasons.push({ kind: 'tactic', text: n === 1 ? 'Мат в один ход!' : 'Форсированный мат в ' + n + ' ' + plural(n, 'ход', 'хода', 'ходов') + ': каждый ответ соперника проигрывает.' });
  }
  if (f.fork) {
    const [a, b] = f.fork;
    reasons.push({ kind: 'tactic', text: 'Вилка: ' + pieceName(f.piece) + ' нападает сразу на ' + pieceName(a.type, 'acc') + ' (' + a.sq + ') и ' + pieceName(b.type, 'acc') + ' (' + b.sq + ') — обе защитить нельзя.' });
  }
  if (f.pin) {
    reasons.push({
      kind: 'tactic',
      text: (f.pin.absolute ? 'Абсолютная связка: ' : 'Связка: ') + pieceName(f.pin.type, 'nom') + ' на ' + f.pin.sq + ' не может уйти — за этой фигурой по линии стоит ' + pieceName(f.pin.behind, 'nom') + ' (' + f.pin.behindSq + ').',
    });
  }
  if (f.discovered) reasons.push({ kind: 'tactic', text: f.doubleCheck ? 'Двойной шах: соперник обязан ходить королём.' : 'Вскрытый шах: открывается линия для другой фигуры.' });
  else if (f.check && best.score.type !== 'mate') reasons.push({ kind: 'tactic', text: 'Шах с темпом: соперник вынужден защищаться, а не реализовывать свои планы.' });

  if (gain >= 0.8) {
    reasons.push({ kind: 'tactic', text: 'Выигрывает материал: в итоге варианта у вас на ' + materialWord(gain) + ' больше (оценка ' + formatPawns(evalBest) + ').' });
  } else if (f.capture && gain > -0.5) {
    reasons.push({ kind: 'trade', text: 'Взятие ' + pieceName(f.capture, 'gen') + ' — размен без потери материала.' });
  }
  if (f.attacks.length && !f.fork && gain < 0.8) {
    reasons.push({ kind: 'tactic', text: 'Создаёт угрозу: нападает на ' + pieceName(f.attacks[0].type, 'acc') + ' на ' + f.attacks[0].sq + '.' });
  }
  if (f.promotion) reasons.push({ kind: 'tactic', text: 'Превращение пешки в ' + pieceName(f.promotion, 'acc') + '.' });

  // --- защита ---
  if (f.escaped) reasons.push({ kind: 'defense', text: 'Уводит ' + pieceName(f.piece, 'acc') + ' из-под удара.' });
  if (f.defends.length) {
    reasons.push({ kind: 'defense', text: 'Защищает ' + f.defends.map((d) => pieceName(d.type, 'acc') + ' на ' + d.sq).join(' и ') + ': до этого хода фигура была под ударом.' });
  }
  if (second && second.pv.length) {
    const ev2 = povNum(second.score, color);
    const gap = clampEval(evalBest) - clampEval(ev2);
    if (gap >= 1.5) {
      if (Math.abs(evalBest) < 1) {
        reasons.push({ kind: 'only', text: 'Единственный ход, сохраняющий равенство: следующий по силе вариант ухудшает оценку на ' + gap.toFixed(1) + '.' });
      } else if (evalBest >= 1) {
        reasons.push({ kind: 'only', text: 'Единственный путь удержать перевес: другие ходы теряют ≈' + gap.toFixed(1) + ' пешки.' });
      } else {
        reasons.push({ kind: 'only', text: 'Самая упорная защита: остальные ходы проигрывают быстрее (на ' + gap.toFixed(1) + ' хуже).' });
      }
    }
  }

  // --- дебют / позиция ---
  if (f.castle) {
    reasons.push({ kind: 'plan', text: (f.castle === 'short' ? 'Короткая' : 'Длинная') + ' рокировка: король уходит в безопасное место, ладья включается в игру.' });
  }
  if (opening) {
    if (f.development) reasons.push({ kind: 'plan', text: 'Развитие: в дебюте важно быстро вывести лёгкие фигуры (коней и слонов) с исходных полей.' });
    if (f.centerPawn) reasons.push({ kind: 'plan', text: 'Борьба за центр: пешка на ' + f.to + ' контролирует ключевые центральные поля.' });
    if (f.piece === 'q' && !f.capture && !f.check && !reasons.some((r) => r.kind === 'tactic')) {
      reasons.push({ kind: 'plan', text: 'Ранний выход ферзя здесь оправдан конкретной позицией, но обычно ферзя выводят после лёгких фигур.' });
    }
  }
  if (f.centralizes && !f.development) reasons.push({ kind: 'plan', text: 'Централизация: ' + pieceName(f.piece) + ' из центра контролирует больше полей.' });
  if (f.openFile) reasons.push({ kind: 'plan', text: 'Ставит ладью на ' + (f.openFile === 'open' ? 'открытую' : 'полуоткрытую') + ' вертикаль «' + f.to[0] + '».' });
  if (f.passedPush) reasons.push({ kind: 'plan', text: 'Продвигает проходную пешку — её уже не остановить чужими пешками.' });
  if (f.kingActivity) reasons.push({ kind: 'plan', text: 'В эндшпиле король — сильная фигура: активизируйте его ближе к центру.' });

  if (reasons.length === 0) {
    reasons.push({ kind: 'plan', text: 'Позиционное улучшение: ' + pieceName(f.piece) + ' занимает более активное поле, а соперник не получает контригры.' });
  }
  if (opening && !f.castle && f.canStillCastle && f.piece !== 'k' && f.fullmove >= 5) {
    reasons.push({ kind: 'tip', text: 'Совет: не откладывайте рокировку — король в центре уязвим.' });
  }

  return {
    uci,
    san: f.san,
    from: f.from,
    to: f.to,
    score: best.score,
    scoreText: formatScore(best.score),
    evalText: describeEval(best.score, color),
    phase: opening ? 'Дебют' : reasons[0].kind === 'tactic' ? 'Тактика' : reasons[0].kind === 'defense' || reasons[0].kind === 'only' ? 'Защита' : 'Позиция',
    reasons: reasons.slice(0, 4).map((r) => r.text),
    line: pvToText(fen, best.pv, 8),
    second: second && second.pv.length
      ? { uci: second.pv[0], san: uciToSan(fen, second.pv[0]), scoreText: formatScore(second.score), from: second.pv[0].slice(0, 2), to: second.pv[0].slice(2, 4) }
      : null,
  };
}

// Кратко описывает, чем опасен ход соперника (используется при разборе ошибки).
export function explainThreat(fen, line, oppColor) {
  if (!line || !line.pv.length) return '';
  const f = analyseMove(fen, line.pv[0]);
  if (!f) return '';
  const parts = [];
  if (line.score.type === 'mate' && (line.score.value > 0) === (oppColor === 'w')) {
    const n = Math.abs(line.score.value);
    parts.push('ставит мат в ' + n + ' ' + plural(n, 'ход', 'хода', 'ходов'));
  }
  if (f.fork) parts.push('ставит вилку на ' + pieceName(f.fork[0].type, 'acc') + ' и ' + pieceName(f.fork[1].type, 'acc'));
  if (f.pin) parts.push('связывает ' + pieceName(f.pin.type, 'acc'));
  if (f.discovered) parts.push('объявляет вскрытый шах');
  const gain = pvMaterialGain(fen, line.pv);
  if (gain >= 0.8) parts.push('выигрывает ' + materialWord(gain));
  else if (f.capture) parts.push('забирает ' + pieceName(f.capture, 'acc'));
  if (parts.length === 0 && f.check) parts.push('начинает атаку с шахом');
  if (parts.length === 0) parts.push('получает сильную инициативу');
  return 'Соперник отвечает ' + f.san + ' и ' + parts.join(', ') + '.';
}

// Предупреждения о висящих фигурах игрока (для карточки подсказки).
export function warnings(fen, color) {
  const c = new Chess(fen);
  const pos = readPosition(c);
  const hang = hangingPieces(pos, color);
  if (!hang.length) return [];
  return [
    'Под ударом: ' + hang.slice(0, 2).map((s) => pieceName(pos[s].type) + ' на ' + s).join(', ') + '.',
  ];
}

export { cap };
