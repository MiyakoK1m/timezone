# Chess Trainer 2000 ♞

Мобильный шахматный тренажёр для Android: вы играете против Stockfish, ограниченного
до **~2000 Elo**, а «тренер» (тот же Stockfish на полной силе) перед каждым вашим ходом
показывает 2 лучших хода стрелками и объясняет их логику по-русски. Если ваш ход
ухудшает оценку на 1.5 пешки и больше, тренер ставит игру на паузу, объясняет ошибку
и предлагает «Отменить ход».

Работает **полностью офлайн**: chess.js, Stockfish 19 (WASM) и SVG-фигуры лежат в `www/`.

## Тренировка дебютов и защит

Стартовый экран → «Тренировать дебют» / «Тренировать защиту» → выбор линии. Три этапа:

1. **Просмотр** — линия проигрывается на доске сама, с объяснением каждого хода (пауза, ‹ ›).
2. **Практика** — вы играете линию сами; внизу показан нужный ход («Конь g1 → f3 (Nf3)») и его идея.
   Затем можно пройти **Проверку** — ту же линию без показа хода.
3. **Бой с сильным ботом** — из получившейся позиции бот играет на полной силе Stockfish и старается
   выиграть; тренер подсказывает и разбирает ошибки, так что приходится сразу перестраивать план.

- За белых: Итальянская, Испанская, Шотландская партии, Ферзевый гамбит, Лондонская система.
- За чёрных: Сицилианская (Найдорф), Французская, Каро-Канн, Скандинавская, Русская партия, Королевская индийская, Славянская.

Линии лежат в `www/js/openings.js` — легко добавить свои (формат `[uci, комментарий]`).

## Структура

```
chess-trainer/
├── .github/workflows/build-apk.yml   # автосборка APK (если проект лежит в корне репозитория)
├── capacitor.config.json             # appId com.chess.trainer2000, webDir www
├── package.json / package-lock.json
├── scripts/
│   ├── copy-assets.js                # node_modules -> www/lib, www/engine (запускается после npm install)
│   ├── patch-android.js              # портретная ориентация в AndroidManifest.xml
│   └── serve.js                      # локальный сервер для проверки в браузере
└── www/
    ├── index.html
    ├── css/style.css
    ├── js/
    │   ├── app.js                    # логика партии: бот, тренер, разбор ошибок, настройки
    │   ├── engine.js                 # UCI-обёртка Stockfish в Web Worker (очередь, stop/cancel)
    │   ├── openings.js               # база дебютов с комментариями к каждому ходу
    │   ├── board.js                  # доска: tap-to-move, drag&drop, SVG-стрелки
    │   └── coach.js                  # объяснения: вилки, связки, материал, дебютные принципы…
    ├── lib/chess.js                  # chess.js 1.4.0 (ESM)
    ├── engine/stockfish.js + .wasm   # Stockfish 19 lite single-thread (GPLv3)
    └── assets/pieces/*.svg           # фигуры Cburnett (CC BY-SA 3.0)
```

## Как работает движок

| Роль | Настройки UCI | Время |
| --- | --- | --- |
| Бот | `UCI_LimitStrength true`, `UCI_Elo 2000`, `MultiPV 1` | `go movetime 800` |
| Тренер (подсказка) | `UCI_LimitStrength false`, `MultiPV 2` | `go depth 16 movetime 1000` |
| Проверка хода игрока | `UCI_LimitStrength false`, `MultiPV 1` | `go depth 14 movetime 700` |

Всё идёт в одном Web Worker, задачи выполняются по очереди. Разница оценок до и после
вашего хода: < 0.25 — хороший ход, < 0.6 — нормально, < 1.5 — неточность, ≥ 1.5 — ошибка
(пауза с разбором).

## Проверка в браузере

```bash
npm install
npm run serve      # http://localhost:8080 (откройте в режиме эмуляции телефона)
```

## Как получить APK на телефон (через GitHub, без Android Studio)

1. Зарегистрируйтесь на github.com и создайте репозиторий (**New repository**), например `chess-trainer`.
2. Загрузите в него **содержимое** папки `chess-trainer` (вместе со скрытой папкой `.github`):
   ```bash
   cd chess-trainer
   git init -b main
   git add .
   git commit -m "Chess Trainer 2000"
   git remote add origin https://github.com/<ваш-логин>/chess-trainer.git
   git push -u origin main
   ```
   (Или через сайт: **Add file → Upload files**, перетащите все файлы и папки; папку
   `.github/workflows/build-apk.yml` проще создать через **Add file → Create new file**,
   вписав путь `.github/workflows/build-apk.yml` и вставив содержимое.)
3. Откройте вкладку **Actions** — сборка **Build Chess Trainer APK** запустится автоматически
   после пуша в `main` (её также можно запустить вручную кнопкой **Run workflow**). Длится ~5–8 минут.
4. Откройте завершившийся запуск (зелёная галочка) → внизу блок **Artifacts** →
   скачайте **ChessTrainer2000-debug-apk** (zip-архив, внутри `app-debug.apk`).
5. Перенесите `app-debug.apk` на телефон (или скачайте сразу с телефона, войдя в GitHub в браузере),
   распакуйте zip и откройте APK. Android попросит разрешить установку из этого источника —
   разрешите. Это debug-сборка, подписанная отладочным ключом, — для личного использования этого достаточно.

## Сборка локально (по желанию)

Нужны Node.js 22+, JDK 21 и Android SDK (Android Studio):

```bash
npm install
npx cap add android
node scripts/patch-android.js
cd android && ./gradlew assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
```

## Лицензии

- Stockfish / stockfish.js — GPL-3.0 (`www/engine/COPYING.txt`), поэтому проект распространяется под GPL-3.0-or-later.
- chess.js — BSD-2-Clause.
- Фигуры — Colin M.L. Burnett, CC BY-SA 3.0 (`www/assets/pieces/LICENSE.txt`).
