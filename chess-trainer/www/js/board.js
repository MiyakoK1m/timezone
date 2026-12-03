// Шахматная доска: DOM-клетки + SVG-слой для стрелок.
// Управление: Tap-to-Move (тап по фигуре -> подсветка ходов -> тап по клетке)
// и перетаскивание (pointer events, работает пальцем и мышью).

const FILES = 'abcdefgh';
const SVGNS = 'http://www.w3.org/2000/svg';

export function pieceUrl(color, type) {
  return 'assets/pieces/' + color + type.toUpperCase() + '.svg';
}

export class Board {
  // opts: { legalMoves(square) -> [{to, promotion, captured}], canPick(square) -> bool,
  //         onMove(from, to) -> void }
  constructor(root, opts) {
    this.root = root;
    this.opts = opts;
    this.orientation = 'w';
    this.position = {};       // square -> {color, type}
    this.squares = {};        // square -> element
    this.selected = null;
    this.targets = [];        // легальные ходы выбранной фигуры
    this.lastMove = null;
    this.checkSquare = null;
    this.marks = {};          // square -> css class
    this.arrows = [];
    this.interactive = false;
    this.drag = null;

    this._build();
    this._bindPointer();
  }

  _build() {
    this.root.innerHTML = '';
    this.root.classList.add('board');
    this.grid = document.createElement('div');
    this.grid.className = 'board-grid';
    this.root.appendChild(this.grid);

    this.svg = document.createElementNS(SVGNS, 'svg');
    this.svg.setAttribute('class', 'board-arrows');
    this.svg.setAttribute('viewBox', '0 0 8 8');
    this.root.appendChild(this.svg);

    this.ghost = document.createElement('div');
    this.ghost.className = 'drag-ghost';
    this.root.appendChild(this.ghost);
    this._layoutSquares();
  }

  _layoutSquares() {
    this.grid.innerHTML = '';
    this.squares = {};
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const sq = this.squareAt(col, row);
        const el = document.createElement('div');
        const fileIdx = FILES.indexOf(sq[0]);
        const rank = parseInt(sq[1], 10);
        el.className = 'sq ' + ((fileIdx + rank) % 2 === 0 ? 'light' : 'dark');
        el.dataset.square = sq;
        if (row === 7) {
          const f = document.createElement('span');
          f.className = 'coord coord-file';
          f.textContent = sq[0];
          el.appendChild(f);
        }
        if (col === 0) {
          const r = document.createElement('span');
          r.className = 'coord coord-rank';
          r.textContent = sq[1];
          el.appendChild(r);
        }
        const piece = document.createElement('div');
        piece.className = 'piece';
        el.appendChild(piece);
        this.squares[sq] = el;
        this.grid.appendChild(el);
      }
    }
  }

  // col,row в экранных координатах (0,0 — левый верхний угол)
  squareAt(col, row) {
    if (this.orientation === 'w') return FILES[col] + (8 - row);
    return FILES[7 - col] + (row + 1);
  }

  squareXY(sq) {
    const f = FILES.indexOf(sq[0]);
    const r = parseInt(sq[1], 10) - 1;
    if (this.orientation === 'w') return { x: f + 0.5, y: 7 - r + 0.5 };
    return { x: 7 - f + 0.5, y: r + 0.5 };
  }

  setOrientation(color) {
    if (color === this.orientation) return;
    this.orientation = color;
    this._layoutSquares();
    this.render();
  }

  // chessBoard — результат chess.board()
  setPosition(chessBoard) {
    const pos = {};
    for (const row of chessBoard) {
      for (const p of row) {
        if (p) pos[p.square] = { color: p.color, type: p.type };
      }
    }
    this.position = pos;
    this.render();
  }

  setLastMove(from, to) {
    this.lastMove = from ? { from, to } : null;
    this.render();
  }

  setCheck(square) {
    this.checkSquare = square || null;
    this.render();
  }

  setMarks(marks) {
    this.marks = marks || {};
    this.render();
  }

  setInteractive(flag) {
    this.interactive = flag;
    if (!flag) this.clearSelection();
    this.root.classList.toggle('locked', !flag);
  }

  clearSelection() {
    this.selected = null;
    this.targets = [];
    this.render();
  }

  render() {
    for (const sq in this.squares) {
      const el = this.squares[sq];
      const p = this.position[sq];
      const pieceEl = el.querySelector('.piece');
      const hidden = this.drag && this.drag.moved && this.drag.from === sq;
      pieceEl.style.backgroundImage = p && !hidden ? 'url(' + pieceUrl(p.color, p.type) + ')' : '';
      el.classList.toggle('last', !!this.lastMove && (this.lastMove.from === sq || this.lastMove.to === sq));
      el.classList.toggle('selected', this.selected === sq);
      el.classList.toggle('check', this.checkSquare === sq);
      const t = this.targets.find((m) => m.to === sq);
      el.classList.toggle('target', !!t && !p);
      el.classList.toggle('target-capture', !!t && !!p);
      el.classList.remove('mark-bad', 'mark-good', 'mark-warn');
      if (this.marks[sq]) el.classList.add(this.marks[sq]);
    }
    this._renderArrows();
  }

  // arrows: [{from, to, color, opacity, width}]
  setArrows(arrows) {
    this.arrows = arrows || [];
    this._renderArrows();
  }

  _renderArrows() {
    while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);
    for (const a of this.arrows) {
      const p1 = this.squareXY(a.from);
      const p2 = this.squareXY(a.to);
      const poly = document.createElementNS(SVGNS, 'polygon');
      poly.setAttribute('points', arrowPoints(p1, p2, a.width || 0.16));
      poly.setAttribute('fill', a.color || '#15781b');
      poly.setAttribute('opacity', a.opacity != null ? a.opacity : 0.8);
      this.svg.appendChild(poly);
      if (a.label) {
        const c = document.createElementNS(SVGNS, 'circle');
        c.setAttribute('cx', p2.x + 0.3);
        c.setAttribute('cy', p2.y - 0.3);
        c.setAttribute('r', 0.17);
        c.setAttribute('fill', a.color || '#15781b');
        this.svg.appendChild(c);
        const txt = document.createElementNS(SVGNS, 'text');
        txt.setAttribute('x', p2.x + 0.3);
        txt.setAttribute('y', p2.y - 0.3 + 0.075);
        txt.setAttribute('text-anchor', 'middle');
        txt.setAttribute('font-size', '0.22');
        txt.setAttribute('font-weight', '700');
        txt.setAttribute('fill', '#fff');
        txt.textContent = a.label;
        this.svg.appendChild(txt);
      }
    }
  }

  // ---------- ввод ----------

  _squareFromPoint(clientX, clientY) {
    const rect = this.grid.getBoundingClientRect();
    const col = Math.floor(((clientX - rect.left) / rect.width) * 8);
    const row = Math.floor(((clientY - rect.top) / rect.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    return this.squareAt(col, row);
  }

  _select(sq) {
    this.selected = sq;
    this.targets = this.opts.legalMoves(sq);
    this.render();
  }

  _tryMove(from, to) {
    const ok = this.targets.some((m) => m.to === to);
    if (!ok) return false;
    this.selected = null;
    this.targets = [];
    this.render();
    this.opts.onMove(from, to);
    return true;
  }

  _bindPointer() {
    const root = this.root;
    root.addEventListener('contextmenu', (e) => e.preventDefault());

    root.addEventListener('pointerdown', (e) => {
      if (!this.interactive) return;
      if (e.button !== undefined && e.button !== 0) return;
      const sq = this._squareFromPoint(e.clientX, e.clientY);
      if (!sq) return;
      e.preventDefault();

      // Уже выбрана фигура и тап по легальной клетке — ходим.
      if (this.selected && this.selected !== sq && this.targets.some((m) => m.to === sq)) {
        this._tryMove(this.selected, sq);
        return;
      }

      if (this.opts.canPick(sq)) {
        const wasSelected = this.selected === sq;
        this._select(sq);
        const rect = this.grid.getBoundingClientRect();
        this.drag = {
          from: sq,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          wasSelected,
          size: rect.width / 8,
          pointerId: e.pointerId,
        };
        try { root.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      } else {
        this.clearSelection();
      }
    });

    root.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.pointerId) return;
      e.preventDefault();
      const dist = Math.hypot(e.clientX - d.startX, e.clientY - d.startY);
      if (!d.moved && dist > Math.max(6, d.size * 0.15)) {
        d.moved = true;
        const p = this.position[d.from];
        this.ghost.style.backgroundImage = 'url(' + pieceUrl(p.color, p.type) + ')';
        this.ghost.style.width = this.ghost.style.height = d.size * 1.25 + 'px';
        this.ghost.style.display = 'block';
        this.render();
      }
      if (d.moved) {
        const rect = root.getBoundingClientRect();
        const s = d.size * 1.25;
        this.ghost.style.transform =
          'translate(' + (e.clientX - rect.left - s / 2) + 'px,' + (e.clientY - rect.top - s * 0.8) + 'px)';
        const over = this._squareFromPoint(e.clientX, e.clientY);
        for (const sq in this.squares) this.squares[sq].classList.toggle('drag-over', sq === over);
      }
    });

    const end = (e, cancelled) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.pointerId) return;
      this.drag = null;
      this.ghost.style.display = 'none';
      for (const sq in this.squares) this.squares[sq].classList.remove('drag-over');
      if (d.moved) {
        const to = cancelled ? null : this._squareFromPoint(e.clientX, e.clientY);
        if (to && to !== d.from && this._tryMove(d.from, to)) return;
        this.render();
        return;
      }
      // Обычный тап по уже выбранной фигуре — снимаем выделение.
      if (d.wasSelected) this.clearSelection();
    };
    root.addEventListener('pointerup', (e) => end(e, false));
    root.addEventListener('pointercancel', (e) => end(e, true));
  }
}

// Многоугольник стрелки в координатах доски (1 клетка = 1).
function arrowPoints(p1, p2, w) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const start = 0.18;              // отступ от центра исходной клетки
  const headLen = 0.42;
  const headW = w * 2.6;
  const sx = p1.x + ux * start;
  const sy = p1.y + uy * start;
  const ex = p2.x - ux * 0.08;     // кончик чуть не доходит до центра
  const ey = p2.y - uy * 0.08;
  const bx = ex - ux * headLen;
  const by = ey - uy * headLen;
  const pts = [
    [sx + nx * w / 2, sy + ny * w / 2],
    [bx + nx * w / 2, by + ny * w / 2],
    [bx + nx * headW / 2, by + ny * headW / 2],
    [ex, ey],
    [bx - nx * headW / 2, by - ny * headW / 2],
    [bx - nx * w / 2, by - ny * w / 2],
    [sx - nx * w / 2, sy - ny * w / 2],
  ];
  return pts.map((p) => p[0].toFixed(3) + ',' + p[1].toFixed(3)).join(' ');
}
