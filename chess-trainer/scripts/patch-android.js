#!/usr/bin/env node
// Небольшие правки Android-проекта после `npx cap add android`:
//  - портретная ориентация (вертикальная компоновка приложения);
const fs = require('fs');
const path = require('path');

const manifest = path.resolve(__dirname, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (!fs.existsSync(manifest)) {
  console.log('[patch-android] android/ ещё не создан — пропускаю.');
  process.exit(0);
}
let xml = fs.readFileSync(manifest, 'utf8');
if (!xml.includes('android:screenOrientation')) {
  xml = xml.replace(/<activity(\s)/, '<activity android:screenOrientation="portrait"$1');
  fs.writeFileSync(manifest, xml);
  console.log('[patch-android] AndroidManifest.xml: screenOrientation="portrait"');
} else {
  console.log('[patch-android] ориентация уже задана');
}
