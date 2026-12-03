#!/usr/bin/env node
// Копирует локальные копии библиотек из node_modules в www/, чтобы приложение
// работало полностью офлайн (никаких CDN).
//   chess.js  -> www/lib/chess.js
//   stockfish -> www/engine/stockfish.js + stockfish.wasm (lite, single-threaded)
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const nm = path.join(root, 'node_modules');

function copy(from, to) {
  if (!fs.existsSync(from)) {
    console.error('[copy-assets] не найден файл: ' + path.relative(root, from));
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  const kb = (fs.statSync(to).size / 1024).toFixed(0);
  console.log('[copy-assets] ' + path.relative(root, from) + ' -> ' + path.relative(root, to) + ' (' + kb + ' KB)');
}

if (!fs.existsSync(path.join(nm, 'chess.js')) || !fs.existsSync(path.join(nm, 'stockfish'))) {
  console.log('[copy-assets] node_modules ещё не установлены — пропускаю (используются файлы, уже лежащие в www/).');
  process.exit(0);
}

copy(path.join(nm, 'chess.js', 'dist', 'esm', 'chess.js'), path.join(root, 'www', 'lib', 'chess.js'));

// Однопоточная lite-сборка Stockfish 19: не требует SharedArrayBuffer /
// cross-origin isolation, поэтому стабильно работает в Android WebView.
// Glue-код ищет .wasm рядом с собой, заменяя расширение .js -> .wasm,
// поэтому оба файла переименовываются согласованно.
const sfBin = path.join(nm, 'stockfish', 'bin');
copy(path.join(sfBin, 'stockfish-19-lite-single.js'), path.join(root, 'www', 'engine', 'stockfish.js'));
copy(path.join(sfBin, 'stockfish-19-lite-single.wasm'), path.join(root, 'www', 'engine', 'stockfish.wasm'));
copy(path.join(nm, 'stockfish', 'Copying.txt'), path.join(root, 'www', 'engine', 'COPYING.txt'));
