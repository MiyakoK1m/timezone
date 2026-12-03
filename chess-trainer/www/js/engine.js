// Обёртка над Stockfish (UCI) в отдельном Web Worker.
// Все расчёты идут вне UI-потока, поэтому интерфейс на телефоне не тормозит.
// Задачи выполняются строго по очереди; любую можно прервать (stop) или отменить.

export class Engine {
  constructor(workerUrl) {
    this.workerUrl = workerUrl;
    this.worker = null;
    this.queue = [];
    this.current = null;
    this.options = {};          // текущие значения setoption (чтобы не слать повторно)
    this.waiters = [];          // ожидание строк uciok / readyok
    this.readyPromise = null;
    this.onError = null;
  }

  init() {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise((resolve, reject) => {
      try {
        this.worker = new Worker(this.workerUrl);
      } catch (e) {
        reject(e);
        return;
      }
      this.worker.onmessage = (ev) => this._onLine(typeof ev.data === 'string' ? ev.data : String(ev.data));
      this.worker.onerror = (ev) => {
        const err = new Error('Ошибка движка: ' + (ev.message || 'не удалось загрузить stockfish.wasm'));
        if (this.onError) this.onError(err);
        reject(err);
      };
      this._send('uci');
      this._waitFor('uciok')
        .then(() => {
          this._setOption('Hash', 32);
          this._setOption('UCI_ShowWDL', false);
          this._send('isready');
          return this._waitFor('readyok');
        })
        .then(resolve, reject);
    });
    return this.readyPromise;
  }

  _send(cmd) {
    this.worker.postMessage(cmd);
  }

  _setOption(name, value) {
    if (this.options[name] === value) return false;
    this.options[name] = value;
    this._send('setoption name ' + name + ' value ' + value);
    return true;
  }

  _waitFor(token) {
    return new Promise((resolve) => this.waiters.push({ token, resolve }));
  }

  _onLine(line) {
    if (!line) return;
    // ожидания простых ответов
    for (let i = 0; i < this.waiters.length; i++) {
      if (line.trim() === this.waiters[i].token) {
        const w = this.waiters.splice(i, 1)[0];
        w.resolve();
        return;
      }
    }
    const job = this.current;
    if (!job) return;
    if (line.startsWith('info ') && line.includes(' pv ')) {
      const info = parseInfo(line);
      if (!info || info.bound) return; // lowerbound/upperbound — неполные данные
      job.lines[info.multipv - 1] = info;
      job.depth = Math.max(job.depth, info.depth);
      if (job.onInfo && !job.cancelled) {
        job.onInfo(job.snapshot());
      }
    } else if (line.startsWith('bestmove')) {
      const parts = line.split(/\s+/);
      const best = parts[1] && parts[1] !== '(none)' ? parts[1] : null;
      this.current = null;
      job.finish(best);
      this._next();
    }
  }

  // Ставит задачу анализа в очередь.
  // opts: { fen, multipv, limitStrength, elo, movetime, depth, onInfo }
  // Результат: { cancelled, bestmove, lines:[{multipv,depth,score:{type,value},pv:[uci]}], fen }
  // Оценки в lines нормализованы к точке зрения БЕЛЫХ.
  analyse(opts) {
    return new Promise((resolve) => {
      const job = {
        opts,
        lines: [],
        depth: 0,
        cancelled: false,
        stopped: false,
        onInfo: opts.onInfo || null,
        snapshot() {
          return {
            fen: opts.fen,
            depth: job.depth,
            lines: job.lines.filter(Boolean).map((l) => normalizeLine(l, opts.fen)),
          };
        },
        finish(best) {
          const snap = job.snapshot();
          resolve({ cancelled: job.cancelled, bestmove: best, ...snap });
        },
      };
      this.queue.push(job);
      if (!this.current) this._next();
    });
  }

  async _next() {
    if (this.current || this.queue.length === 0) return;
    const job = this.queue.shift();
    this.current = job;
    await this.init();
    if (job.cancelled) {
      this.current = null;
      job.finish(null);
      this._next();
      return;
    }
    const o = job.opts;
    let changed = false;
    changed = this._setOption('MultiPV', o.multipv || 1) || changed;
    if (o.limitStrength) {
      changed = this._setOption('UCI_LimitStrength', 'true') || changed;
      changed = this._setOption('UCI_Elo', o.elo || 2000) || changed;
    } else {
      changed = this._setOption('UCI_LimitStrength', 'false') || changed;
    }
    if (changed) {
      this._send('isready');
      await this._waitFor('readyok');
    }
    if (job.cancelled) {
      this.current = null;
      job.finish(null);
      this._next();
      return;
    }
    this._send('position fen ' + o.fen);
    let go = 'go';
    if (o.depth) go += ' depth ' + o.depth;
    if (o.movetime) go += ' movetime ' + o.movetime;
    if (!o.depth && !o.movetime) go += ' movetime 1000';
    this._send(go);
  }

  // Досрочно завершить текущий расчёт: движок вернёт лучший найденный ход.
  stopCurrent() {
    if (this.current && !this.current.stopped) {
      this.current.stopped = true;
      this._send('stop');
    }
  }

  // Отменить всё: очередь и текущий расчёт (результат помечается cancelled).
  cancelAll() {
    for (const job of this.queue) job.cancelled = true;
    const pending = this.queue.splice(0);
    for (const job of pending) job.finish(null);
    if (this.current) {
      this.current.cancelled = true;
      this.stopCurrent();
    }
  }

  newGame() {
    this.cancelAll();
    if (this.worker) this._send('ucinewgame');
  }
}

function parseInfo(line) {
  const t = line.split(/\s+/);
  const info = { multipv: 1, depth: 0, score: null, pv: [], bound: false };
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': info.depth = parseInt(t[++i], 10); break;
      case 'multipv': info.multipv = parseInt(t[++i], 10); break;
      case 'score':
        info.score = { type: t[i + 1], value: parseInt(t[i + 2], 10) };
        i += 2;
        if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') { info.bound = true; i++; }
        break;
      case 'pv':
        info.pv = t.slice(i + 1);
        i = t.length;
        break;
      default: break;
    }
  }
  if (!info.score || info.pv.length === 0) return null;
  return info;
}

// Stockfish выдаёт оценку с точки зрения стороны, которая ходит.
// Переводим в точку зрения белых.
function normalizeLine(l, fen) {
  const blackToMove = fen.split(' ')[1] === 'b';
  const sign = blackToMove ? -1 : 1;
  return {
    multipv: l.multipv,
    depth: l.depth,
    score: { type: l.score.type, value: l.score.value * sign },
    pv: l.pv.slice(),
  };
}
