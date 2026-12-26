#!/usr/bin/env node
// Android 實機／模擬器測試。只需要 Node 18+ 和 adb（Android Studio 內附），Windows／macOS／Linux 都能跑。
//
//   node e2e/device.mjs --apk <APK 路徑>            安裝後測全部流程
//   node e2e/device.mjs                             用已經安裝的 App 測
//
// 其他選項：
//   --serial <序號>    接了多台裝置時指定一台
//   --out <資料夾>     報告和截圖放哪裡（預設 e2e/device-results）
//   --slow <倍數>      所有等待時間乘上這個倍數（很慢的模擬器用）
//   --real-device      允許在真的手機上跑（預設只准模擬器；會清掉 App 的整理紀錄）
//   --keep             測完不刪測試照片
//
// 安全：測試照片的拍攝日期都是 2037 年，放在 Pictures/OnceoverTest。每次要刪除之前都會確認
// 畫面上這張是 2037 年的，不是就停手；清空封存區前也會核對張數。不會動到裝置上原有的照片。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const flag = (n) => argv.includes(`--${n}`);
const PKG = 'tw.onceover.app';
const DIR = '/sdcard/Pictures/OnceoverTest';
const OUT = resolve(opt('out', join(HERE, 'device-results')));
const SLOW = Number(opt('slow', '1')) || 1;
const YEAR = '2037年';

// ───────── adb ─────────
function findAdb() {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk'), join(homedir(), 'Library/Android/sdk'), join(homedir(), 'Android/Sdk')];
  if (process.env.ADB) return process.env.ADB;
  for (const r of roots) if (r && existsSync(join(r, 'platform-tools', exe))) return join(r, 'platform-tools', exe);
  return exe;
}
const ADB = findAdb();
let serial = opt('serial');
function adbRaw(args, timeout = 60_000) {
  const r = spawnSync(ADB, [...(serial ? ['-s', serial] : []), ...args], { maxBuffer: 64 << 20, timeout: timeout * SLOW, windowsHide: true });
  if (r.error?.code === 'ENOENT') die('找不到 adb。請安裝 Android Studio，或用環境變數 ADB 指定 adb 的路徑。');
  return r;
}
const adb = (args, t) => { const r = adbRaw(args, t); return (r.stdout?.toString('utf8') ?? '') + (r.stderr?.toString('utf8') ?? ''); };
const sh = (cmd, t) => adb(['shell', cmd], t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SLOW));
function die(msg) { console.error(`\n無法開始：${msg}`); process.exit(2); }

// ───────── 畫面 ─────────
const decode = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function parse(xml) {
  return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, a]) => {
    const at = Object.fromEntries([...a.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, decode(v)]));
    const [x1, y1, x2, y2] = (at.bounds?.match(/-?\d+/g) ?? [0, 0, 0, 0]).map(Number);
    return { text: at.text ?? '', desc: at['content-desc'] ?? '', id: at['resource-id'] ?? '', pkg: at.package ?? '', enabled: at.enabled !== 'false', x: (x1 + x2) >> 1, y: (y1 + y2) >> 1, w: x2 - x1, h: y2 - y1 };
  });
}
/** 畫面還在動的時候 uiautomator 會失敗，所以重試 */
async function ui() {
  for (let i = 0; i < 6; i++) {
    const out = sh('uiautomator dump /sdcard/onceover-ui.xml >/dev/null 2>&1 && cat /sdcard/onceover-ui.xml; rm -f /sdcard/onceover-ui.xml');
    if (out.includes('<hierarchy')) return parse(out);
    await sleep(500);
  }
  return [];
}
const match = (n, q) => (q instanceof RegExp ? q.test(n.desc) || q.test(n.text) : n.desc === q || n.text === q);
const find = (nodes, q) => nodes.find((n) => n.w > 0 && n.h > 0 && match(n, q));
async function waitFor(q, ms = 15_000, what = String(q)) {
  const end = Date.now() + ms * SLOW;
  for (;;) {
    const nodes = await ui();
    const n = typeof q === 'function' ? q(nodes) : find(nodes, q);
    if (n) return n;
    if (Date.now() > end) throw new Error(`等不到畫面元素：${what}`);
    await sleep(400);
  }
}
const tapAt = (n) => sh(`input tap ${n.x} ${n.y}`);
async function tap(q, ms) { const n = await waitFor(q, ms); tapAt(n); await sleep(700); return n; }
let shotNo = 0;
function shot(name) {
  const png = adbRaw(['exec-out', 'screencap', '-p']).stdout;
  const file = `${String(++shotNo).padStart(2, '0')}-${name}.png`;
  if (png?.length > 1000) writeFileSync(join(OUT, file), png);
  return png;
}
/** 卡片中央的原始像素（不含狀態列時鐘、進度條、按鈕），用來判斷影片有沒有在動 */
function centerPixels(c) {
  const raw = adbRaw(['exec-out', 'screencap']).stdout;
  const w = raw.readUInt32LE(0), h = raw.readUInt32LE(4);
  const head = raw.length - w * h * 4;
  const rows = [];
  for (let y = Math.round(c.y - c.w * 0.15); y < c.y + c.w * 0.15; y += 2) {
    const at = (x) => head + (y * w + Math.round(x)) * 4;
    rows.push(raw.subarray(at(c.x - c.w * 0.4), at(c.x + c.w * 0.4)));
  }
  return Buffer.concat(rows);
}
/** 有多少比例的像素不同 */
function diff(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) n++;
  return n / (a.length / 4);
}

// ───────── App 專用 ─────────
const CARD = /^(照片|影片 [\d:]+)，/;
const HEADER = /^(\d+年\d+月\d+日|沒有拍攝日期)/;
const count = (n) => Number(n.desc.match(/，(\d+) /)?.[1]);
async function state() {
  let s;
  await waitFor((nodes) => {
    const header = nodes.find((n) => HEADER.test(n.desc));
    const card = nodes.find((n) => CARD.test(n.desc));
    const arch = nodes.find((n) => /^封存區，\d+ 張$/.test(n.desc));
    return (s = header && card && arch && { header: header.desc, day: header.desc.match(HEADER)[0], card, archive: count(arch), nodes });
  }, 20_000, '滑動畫面（日期＋卡片＋封存區按鈕）');
  return s;
}
/** 刪除前一定要呼叫：畫面上這張不是測試照片就停手 */
async function guard() {
  const s = await state();
  if (!s.day.startsWith(YEAR)) throw new Stop(`最上面這張（${s.day}）不是測試照片，為了安全停手`);
  return s;
}
class Stop extends Error {}
class Skip extends Error {}
let trashed = 0; // 我們放進封存區的張數
/** dx、dy 是佔卡片寬高的比例 */
async function swipe(dx, dy, ms = 260) {
  const { card: c } = await guard();
  const X = (v) => Math.round(Math.max(4, Math.min(screen.w - 4, v)));
  sh(`input swipe ${c.x} ${c.y} ${X(c.x + dx * c.w)} ${Math.round(Math.max(4, c.y + dy * c.h))} ${ms}`);
  await sleep(900);
}

// ───────── 測試框架 ─────────
const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  let r;
  let debug = '';
  try { r = { name, status: 'PASS', note: (await fn()) ?? '' }; }
  catch (e) {
    if (e instanceof Skip) r = { name, status: 'SKIP', note: e.message };
    else { r = { name, status: 'FAIL', note: e.message }; shot(`FAIL-${name.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 24)}`); if (alive) debug = (await ui()).filter((n) => n.w && (n.desc || n.text)).map((n) => n.desc || n.text).join(' ┃ ').slice(0, 900); }
    if (e instanceof Stop) r.stop = true;
  }
  if (alive && r.status !== 'SKIP') {
    const crash = crashes();
    if (crash) { r.status = 'FAIL'; r.note = `App 當機：${crash}`; r.crashed = true; }
  }
  r.sec = ((Date.now() - t0) / 1000).toFixed(1);
  results.push(r);
  console.log(`${r.status}  ${name}${r.note ? `  — ${r.note}` : ''}`);
  if (debug) console.log(`      當時畫面：${debug}`);
  return r;
}
const eq = (got, want, what) => { if (got !== want) throw new Error(`${what}：預期 ${want}，實際 ${got}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };
let alive = false;
let crashSeen = 0;
let halted = ''; // 停下來的原因
const PIN = '1234';
let pinSet = false;
const fixtureSha = (f) => createHash('sha256').update(readFileSync(join(HERE, 'fixtures', f))).digest('hex');
const diskSha = (f) => sh(`sha256sum ${DIR}/${f}`).trim().split(/\s+/)[0];
const dateTaken = (f) => sh(`content query --uri content://media/external/images/media --projection _display_name:datetaken`).split('\n').find((l) => l.includes(`_display_name=${f},`))?.match(/datetaken=(\S+)/)?.[1];
function crashes() {
  const log = adb(['logcat', '-d', '-b', 'crash', '-v', 'brief']);
  const lines = log.split(/\r?\n/).filter((l) => l.includes(PKG) || /FATAL EXCEPTION|signal \d+ \(SIG/.test(l));
  const ours = log.includes(PKG) ? lines.slice(crashSeen) : [];
  crashSeen = lines.length;
  return ours.length ? (log.split(/\r?\n/).find((l) => /Error|Exception|signal/.test(l) && !/FATAL/.test(l)) ?? ours[0]).slice(0, 200) : '';
}
const pid = () => sh(`pidof ${PKG}`).trim();
function launch() { sh(`am start -W -n ${PKG}/.MainActivity`, 120_000); alive = true; }
const onDisk = () => sh(`ls -a ${DIR} 2>/dev/null`).split(/\s+/).filter((f) => f.includes('onceover'));

// ───────── 開始 ─────────
const devices = adb(['devices']).split(/\r?\n/).slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === 'device').map((p) => p[0]);
if (!devices.length) die('沒有連上的裝置。請先在 Android Studio 開啟模擬器，等它進到桌面。');
if (serial && !devices.includes(serial)) die(`找不到裝置 ${serial}，目前有：${devices.join(', ')}`);
if (!serial && devices.length > 1) die(`連上好幾台裝置，請用 --serial 指定一台：${devices.join(', ')}`);
serial ??= devices[0];
const isEmu = sh('getprop ro.kernel.qemu').trim() === '1' || sh('getprop ro.boot.qemu').trim() === '1' || serial.startsWith('emulator-');
if (!isEmu && !flag('real-device')) die('這是真的手機。測試會清掉 App 的整理紀錄；確定要跑請加 --real-device。');
const sdk = Number(sh('getprop ro.build.version.sdk').trim());
const size = sh('wm size').match(/(\d+)x(\d+)\s*$/m);
const screen = { w: Number(size?.[1] ?? 1080), h: Number(size?.[2] ?? 2400) };
const model = `${sh('getprop ro.product.model').trim()}，Android ${sh('getprop ro.build.version.release').trim()}（API ${sdk}），${screen.w}×${screen.h}`;
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
console.log(`裝置：${model}\n報告：${OUT}\n`);
sh('input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard');

const setup = await test('準備：安裝 App、放入測試照片', async () => {
  const apk = opt('apk');
  if (apk) {
    if (!existsSync(apk)) throw new Stop(`找不到 APK：${apk}`);
    // 剛開機時 boot_completed 之後，儲存空間和安裝服務可能還沒好
    for (let i = 0; i < 45 && !(sh('ls -d /sdcard/Android').startsWith('/sdcard') && sh('pm path android').includes('package:')); i++) await sleep(2000);
    for (let i = 1; ; i++) {
      const out = adb(['install', '-r', '-d', resolve(apk)], 300_000);
      if (/Success/.test(out)) break;
      const why = out.split('\n').find((l) => /INSTALL_|Exception|Error|error/.test(l))?.trim() ?? out.trim();
      console.log(`第 ${i} 次安裝沒成功：${out.trim().slice(0, 600)}`);
      // 只有系統服務自己出錯才重試；INSTALL_FAILED_… 是 App 真的被拒絕，直接算失敗
      if (/INSTALL_/.test(out) || !/Exception/.test(out) || i === 4) throw new Stop(`安裝失敗：${why.slice(0, 300)}`);
      await sleep(15_000);
    }
  }
  if (!sh(`pm path ${PKG}`).includes('package:')) throw new Stop('App 還沒安裝，請加上 --apk <APK 路徑>');
  sh(`am force-stop ${PKG}; pm clear ${PKG}; rm -rf ${DIR}; mkdir -p ${DIR}`);
  for (const p of ['READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_VISUAL_USER_SELECTED', 'READ_EXTERNAL_STORAGE', 'ACCESS_MEDIA_LOCATION']) sh(`pm revoke ${PKG} android.permission.${p} 2>/dev/null; pm clear-permission-flags ${PKG} android.permission.${p} user-set user-fixed 2>/dev/null`);
  for (let i = 0; !sh(`ls -d ${DIR}`).startsWith(DIR); i++) { // 剛開機時儲存空間可能還沒掛上
    if (i > 30) throw new Stop('裝置的儲存空間還沒準備好，請等開機完成再試');
    await sleep(2000); sh(`mkdir -p ${DIR}`);
  }
  const fx = join(HERE, 'fixtures');
  const files = readdirSync(fx).filter((f) => /\.(jpg|mp4)$/.test(f));
  for (const f of files) adb(['push', join(fx, f), `${DIR}/${f}`]);
  for (const f of files) sh(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://${DIR}/${f}`);
  sh('content call --uri content://media --method scan_volume --arg external_primary', 120_000);
  let n = 0;
  for (let i = 0; i < 20 && n < files.length; i++) {
    await sleep(1000);
    n = ['images', 'video'].map((k) => sh(`content query --uri content://media/external/${k}/media --projection _display_name:datetaken`).split('\n').filter((l) => /onceover-/.test(l)).length).reduce((a, b) => a + b);
  }
  if (n < files.length) throw new Stop(`系統相簿只掃到 ${n}/${files.length} 個測試檔`);
  adb(['logcat', '-c']); adb(['logcat', '-b', 'crash', '-c']);
  return `${files.length} 個測試檔`;
});

try {
  if (setup.status === 'PASS') await run();
} catch (e) {
  results.push({ name: '測試腳本本身出錯', status: 'FAIL', note: String(e.stack ?? e).slice(0, 300), sec: '0' });
  console.log(e);
}
finish();

async function run() {
  const first = await test('第一次開啟：權限視窗只跳一次', async () => {
    launch();
    let asked = 0;
    for (let i = 0; i < 12; i++) {
      const nodes = await ui();
      if (nodes.some((n) => /^封存區，/.test(n.desc))) break;
      const b = ['permission_allow_all_button', 'permission_allow_button', 'permission_allow_foreground_only_button'].map((id) => nodes.find((n) => n.id.endsWith(id) && n.w)).find(Boolean);
      if (b) { asked++; shot(`permission-${asked}`); tapAt(b); }
      await sleep(1500);
    }
    await state();
    eq(asked, 1, '權限視窗次數');
  });
  if (first.crashed) return;
  if (!(await step('滑動畫面顯示測試照片、日期', async () => { const s = await guard(); shot('home'); return s.header; }))) return;

  await test('拍攝地點顯示地名', async () => {
    try { const n = await waitFor((ns) => ns.find((x) => HEADER.test(x.desc) && x.desc.includes('，')), 12_000); shot('place'); if (/台灣/.test(n.desc) || (!/[台臺]北/.test(n.desc) && /里$/.test(n.desc))) throw new Error(`地名看不出縣市：${n.desc}`); return n.desc; }
    catch (e) { if (/看不出縣市/.test(e.message)) throw e; throw new Skip('沒有出現地名（模擬器沒網路或沒有 Google 地名服務時會這樣，不算失敗）'); }
  });

  await step('短拖一下會彈回，不算決定', async () => {
    const a = await guard(); await swipe(0.12, 0, 600); const b = await state();
    eq(b.day, a.day, '最上面這張'); eq(b.archive, a.archive, '封存區');
  });
  await step('往右滑：保留，換下一張，封存區不變', async () => {
    const a = await guard(); await swipe(0.75, 0); const b = await state();
    ok(b.day !== a.day, '卡片沒有換下一張'); eq(b.archive, a.archive, '封存區');
  });
  await step('往左滑：進封存區', async () => {
    const a = await guard(); await swipe(-0.75, 0); const b = await state();
    ok(b.day !== a.day, '卡片沒有換下一張'); eq(b.archive, a.archive + 1, '封存區'); trashed++; shot('after-left');
  });
  await step('復原：照片回來、封存區減一', async () => {
    const a = await state(); await tap('復原上一張'); const b = await state();
    eq(b.archive, a.archive - 1, '封存區'); trashed--; ok(b.day !== a.day, '照片沒有回來');
    await swipe(-0.75, 0); eq((await state()).archive, a.archive, '重新刪除後的封存區'); trashed++;
  });
  await step('往上滑：隱藏，不會變成回到桌面', async () => {
    const a = await guard(); await swipe(0, -0.62);
    ok(sh('dumpsys activity activities | grep -E "ResumedActivity"').includes(PKG), '往上滑離開了 App（跟系統手勢衝突）');
    await waitFor(/請先搬回相簿/, 8_000, '第一次隱藏的說明'); shot('hide-intro'); await tap('我知道了');
    const b = await state(); ok(b.day !== a.day, '卡片沒有換下一張'); eq(b.archive, a.archive, '封存區');
  });
  await step('關掉重開：從同一張接著滑', async () => {
    const a = await state(); sh(`am force-stop ${PKG}`); await sleep(1000); launch(); const b = await state();
    eq(b.day, a.day, '最上面這張'); eq(b.archive, a.archive, '封存區');
    await waitFor(/^上鎖相簿，1 張等著上鎖$/, 8_000, '重開後還記得 1 張等著上鎖');
  });

  await step('影片模式：只有影片，能播放、暫停', async () => {
    await tap('影片 · 大的先'); await sleep(800);
    const s = await state(); ok(s.card.desc.startsWith('影片'), `最上面不是影片：${s.card.desc}`); shot('video');
    if (!s.day.startsWith(YEAR)) throw new Skip('裝置上有更長的影片排在前面，跳過播放和刪除');
    // 播放中畫面一直在動，uiautomator 不一定讀得到，所以比對影片畫面的像素
    tapAt(find(await ui(), /^播放影片，/) ?? s.card);
    let moved = 0;
    for (let i = 0; i < 6 && moved < 0.01; i++) {
      await sleep(1500);
      const f1 = centerPixels(s.card); await sleep(800); moved = diff(f1, centerPixels(s.card));
    }
    shot('video-playing');
    ok(moved >= 0.01, '按了播放，但影片畫面沒有在動');
    sh(`input tap ${s.card.x} ${s.card.y}`);
    await waitFor('繼續播放', 10_000, '點畫面後變成暫停');
    const p1 = centerPixels(s.card); await sleep(1200);
    ok(diff(p1, centerPixels(s.card)) < 0.01, '暫停後影片還在動'); shot('video-paused');
    return s.card.desc;
  });
  await step('刪除影片，切回全部', async () => {
    let s = await state();
    if (!s.card.desc.startsWith('影片') || !s.day.startsWith(YEAR)) throw new Skip('最上面不是測試影片');
    await swipe(-0.75, 0); trashed++;
    const nodes = await ui(); eq(count(find(nodes, /^封存區，\d+ 張$/)), s.archive + 1, '封存區');
    await tap('全部'); s = await state(); ok(!s.card.desc.startsWith('影片'), '沒有切回照片');
  });
  await step('相似照片：找到三連拍，保留一張', async () => {
    await waitFor(/^相似照片，[1-9]\d* 組$/, 60_000, '背景分析找到相似照片');
    // 連拍前面還有別的測試照片，先滑到連拍那張
    for (let i = 0; i < 4 && !(await guard()).day.endsWith('1月15日'); i++) await swipe(0.75, 0);
    const chip = await waitFor('這張有相似的照片，打開比較', 10_000);
    const s = await guard(); shot('similar-chip'); tapAt(chip);
    await waitFor(/拍的照片，(保留|移到封存區)$/, 15_000, '比較畫面'); shot('compare');
    const est = await waitFor(/^保留 \d+ 張，\d+ 張移到封存區（約 /);
    ok(/約 [\d.]+ KB/.test(est.text || est.desc), `大小應該是真實檔案大小（約 80 KB），畫面是：${est.text || est.desc}`);
    const b = await waitFor(/^保留 \d+ 張，其他移到封存區$/); const kept = Number((b.desc || b.text).match(/\d+/)[0]);
    const members = (await ui()).filter((n) => /拍的照片，(保留|移到封存區)$/.test(n.desc)).length;
    eq(members, 3, '這組的張數'); eq(kept, 1, '預設保留張數');
    tapAt(b); await sleep(1500); trashed += 2;
    sh('input keyevent KEYCODE_BACK'); await sleep(1000);
    eq((await state()).archive, s.archive + 2, '封存區');
  });

  await step('封存區：張數、總大小正確', async () => {
    const s = await state(); eq(s.archive, trashed, '封存區張數跟測試放進去的張數');
    await tap(/^封存區，\d+ 張$/); await sleep(1500);
    const b = await waitFor(/^移除 \d+ 張 · 約 /); shot('archive');
    eq(Number((b.desc || b.text).match(/\d+/)[0]), trashed, '移除按鈕上的張數');
    return b.desc || b.text;
  });
  const removeFlow = async (allow) => {
    const b = await waitFor(/^移除 \d+ 張 · 約 /);
    // 最後一道保險：張數一定要等於測試自己放進去的
    if (Number((b.desc || b.text).match(/\d+/)[0]) !== trashed) throw new Stop('封存區張數不對，為了安全不刪除');
    tapAt(b); await sleep(900); shot(allow ? 'confirm' : 'confirm-cancel'); await tap('移除');
    const dlg = await waitFor((ns) => ns.find((n) => /providers\.media/.test(n.pkg) && n.id === (allow ? 'android:id/button1' : 'android:id/button2')), 15_000, '系統的垃圾桶確認視窗');
    shot(allow ? 'system-dialog' : 'system-dialog-deny'); tapAt(dlg); await sleep(2500);
  };
  if (sdk < 30) await test('移除到系統垃圾桶', async () => { throw new Skip('Android 10 以下沒有系統垃圾桶，不測'); });
  else {
    await step('系統視窗按「不允許」：什麼都沒刪', async () => {
      const files = onDisk().length; await removeFlow(false);
      await waitFor('已取消'); shot('cancelled'); eq(onDisk().filter((f) => !f.startsWith('.trashed')).length, files, '相簿裡的測試檔');
      await tap('繼續整理');
      if (!find(await ui(), /^移除 \d+ 張/)) await tap(/^封存區，\d+ 張$/);
    });
    await step('按「允許」：只問一次，照片進系統垃圾桶（不是永久刪除）', async () => {
      await removeFlow(true);
      const nodes = await ui(); ok(!nodes.some((n) => /providers\.media/.test(n.pkg)), '系統又問了第二次');
      const files = onDisk(); const inTrash = files.filter((f) => f.startsWith('.trashed'));
      eq(inTrash.length, trashed, '系統垃圾桶裡的測試檔');
      await waitFor(new RegExp(`^移除了 ${trashed} 張照片`), 15_000, `App 顯示「移除了 ${trashed} 張照片」（檔案確實已進系統垃圾桶）`); await sleep(1200); shot('freed');
      await tap('繼續整理'); eq((await state()).archive, 0, '移除後的封存區'); return `${inTrash.length} 個檔案在系統垃圾桶，可以救回`;
    });
  }
  await test('滑動流暢度', async () => {
    if (find(await ui(), '繼續整理')) await tap('繼續整理');
    const { card: c } = await state();
    sh(`dumpsys gfxinfo ${PKG} reset`);
    for (let i = 0; i < 8; i++) sh(`input swipe ${c.x} ${c.y} ${c.x + (i % 2 ? -1 : 1) * Math.round(c.w * 0.12)} ${c.y} 500`);
    const g = sh(`dumpsys gfxinfo ${PKG}`);
    const total = Number(g.match(/Total frames rendered: (\d+)/)?.[1] ?? 0); const p90 = g.match(/90th percentile: (\d+)ms/)?.[1];
    if (!total) throw new Skip('讀不到畫面更新紀錄');
    return `${total} 幀，掉格 ${g.match(/Janky frames: \d+ \(([\d.]+%)\)/)?.[1]}，90% 的畫面在 ${p90} ms 內${isEmu ? '（模擬器數字只能參考，真手機才準）' : ''}`;
  });
  await vaultTests();
  await test('全程沒有當機、沒有 JS 錯誤', async () => {
    ok(pid(), 'App 已經不在執行');
    const err = adb(['logcat', '-d', '-s', 'ReactNativeJS:E']).split('\n').filter((l) => / E .*ReactNativeJS|E\/ReactNativeJS/.test(l));
    ok(!err.length, `JS 錯誤：${err[0]?.slice(0, 200)}`);
  });
}
/** 取消解鎖。Android 11–14 第一次「返回」只收起鍵盤，要按到視窗真的消失；每次都先看畫面，免得多按而離開上鎖相簿 */
async function cancelPin() {
  const showing = async () => find(await ui(), '打開上鎖相簿');
  for (let i = 0; i < 3 && await showing(); i++) { sh('input keyevent KEYCODE_BACK'); await sleep(1500); }
  ok(!(await showing()), '按了三次返回，解鎖視窗還在');
}
/** 截圖中央有多少亮的像素；系統拒絕截圖（沒有影像資料）回傳 null */
function litPixels() {
  const raw = adbRaw(['exec-out', 'screencap']).stdout;
  if (!raw || raw.length < screen.w * screen.h * 4) return null;
  const px = centerPixels({ x: screen.w / 2, y: screen.h / 2, w: screen.w });
  let lit = 0; for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 30) lit++;
  return lit;
}
async function enterPin() { await sleep(2500); sh(`input text ${PIN}`); await sleep(500); sh('input keyevent KEYCODE_ENTER'); await sleep(2000); }

/** 上鎖相簿：第 3 張（1 月 18 日，有 GPS）和第 5 張（1 月 14 日） */
async function vaultTests() {
  if (sdk < 30) return test('上鎖相簿', async () => { throw new Skip('需要 Android 11 以上'); });
  if (!isEmu) return test('上鎖相簿', async () => { throw new Skip('要設定螢幕鎖才能測，不會去動真手機的螢幕鎖'); });
  const names = ['onceover-3.jpg', 'onceover-5.jpg'];
  const lockBtn = (n) => new RegExp(`^上鎖相簿，${n} 張等著上鎖$`);
  const present = () => names.filter((f) => onDisk().includes(f));
  const before = {};
  const dialog = async (allow) => {
    const d = await waitFor((ns) => ns.find((n) => /providers\.media/.test(n.pkg) && n.id === (allow ? 'android:id/button1' : 'android:id/button2')), 20_000, '系統的刪除確認視窗');
    tapAt(d); await sleep(2500);
  };
  await step('上鎖相簿：沒解鎖就看不到內容', async () => {
    sh(`locksettings set-pin ${PIN}`); pinSet = true;
    for (const f of names) before[f] = dateTaken(f);
    ok(litPixels() > 0, '對照組：一般畫面應該截得到圖'); // 證明後面的「截不到」不是截圖功能壞掉
    await swipe(0, -0.62);
    ok(!find(await ui(), '我知道了'), '隱藏說明又跳了一次');
    await tap(lockBtn(2)); await sleep(2500);
    ok(!find(await ui(), '上鎖 2 張'), '還沒解鎖就看得到內容');
    await cancelPin();
    const b = await waitFor('解鎖', 10_000, '取消後停在上鎖畫面');
    ok(!find(await ui(), '上鎖 2 張'), '取消解鎖卻看得到內容');
    tapAt(b); await enterPin(); await waitFor('上鎖 2 張', 15_000, '輸入螢幕鎖之後的內容');
  });
  await step('上鎖相簿不能截圖', async () => {
    ok(find(await ui(), '上鎖 2 張'), '要在解鎖後的上鎖相簿裡測');
    const lit = litPixels();
    ok(!lit, '截圖看得到上鎖相簿的內容');
    return lit === null ? '系統直接拒絕截圖' : '截圖是全黑的';
  });
  await step('上鎖時按「不允許」：照片都還在相簿', async () => {
    await tap('上鎖 2 張'); await dialog(false); await waitFor('沒有上鎖');
    eq(present().length, 2, '相簿裡的原檔'); await tap('好');
  });
  await step('上鎖並按「允許」：照片離開相簿，也不在垃圾桶', async () => {
    await tap('上鎖 2 張'); await dialog(true); await waitFor('上鎖了 2 張');
    eq(onDisk().filter((f) => names.some((n) => f.includes(n))).length, 0, '相簿和垃圾桶裡的原檔'); await tap('好');
    eq((await ui()).filter((n) => /^上鎖的照片，2037年1月(18|14)日$/.test(n.desc)).length, 2, '上鎖相簿裡的照片');
  });
  await step('離開 App 就重新上鎖', async () => {
    await tap(/^上鎖的照片，2037年1月18日$/); await waitFor('關閉');
    sh('input keyevent KEYCODE_HOME'); await sleep(2000); launch(); await sleep(1500);
    ok(!(await ui()).some((n) => /^上鎖的照片/.test(n.desc) || n.desc === '關閉'), '回來時沒有重新上鎖');
    await tap('解鎖'); await enterPin(); await waitFor(/^上鎖的照片，/);
  });
  await step('強制關閉重開：上鎖的照片還在', async () => {
    sh(`am force-stop ${PKG}`); await sleep(1000); launch();
    await tap(lockBtn(0), 30_000); await enterPin();
    await waitFor((ns) => ns.filter((n) => /^上鎖的照片，/.test(n.desc)).length === 2, 15_000, '2 張上鎖的照片');
  });
  await step('搬回相簿：跟原檔一模一樣（內容、GPS、檔名、日期）', async () => {
    await tap('全部搬回相簿'); await tap('搬回相簿'); await waitFor('搬回了 2 張', 20_000); await tap('好');
    for (const f of names) {
      eq(diskSha(f), fixtureSha(f), `${f} 的內容`);
      eq(dateTaken(f), before[f], `${f} 的拍攝日期`);
    }
    await waitFor('上鎖相簿是空的');
    return '逐位元組相同，原資料夾、原檔名';
  });
}
/** 前面當機或停手之後，後面的步驟就不跑 */
async function step(name, fn) {
  if (halted) { results.push({ name, status: 'SKIP', note: `前面停下來了：${halted}`, sec: '0' }); console.log(`SKIP  ${name}`); return false; }
  const r = await test(name, fn);
  if (r.stop || r.crashed) halted = r.note;
  return r.status !== 'FAIL';
}

function finish() {
  if (pinSet) sh(`locksettings clear --old ${PIN}`);
  writeFileSync(join(OUT, 'logcat.txt'), adb(['logcat', '-d', '-v', 'time']));
  if (!flag('keep')) { sh(`rm -rf ${DIR}`); sh('content call --uri content://media --method scan_volume --arg external_primary', 120_000); }
  const n = (s) => results.filter((r) => r.status === s).length;
  const icon = { PASS: '✅', FAIL: '❌', SKIP: '➖' };
  writeFileSync(join(OUT, 'report.md'), `# Onceover 實機測試\n\n- 裝置：${model}\n- 時間：${new Date().toISOString()}\n- 結果：通過 ${n('PASS')}、失敗 ${n('FAIL')}、跳過 ${n('SKIP')}\n\n| 結果 | 項目 | 說明 | 秒 |\n| --- | --- | --- | --- |\n${results.map((r) => `| ${icon[r.status]} | ${r.name} | ${r.note.replace(/[|\n\r]/g, ' ')} | ${r.sec} |`).join('\n')}\n\n截圖和 logcat.txt 在同一個資料夾。\n`);
  console.log(`\n通過 ${n('PASS')}、失敗 ${n('FAIL')}、跳過 ${n('SKIP')}\n報告：${join(OUT, 'report.md')}`);
  process.exit(n('FAIL') ? 1 : 0);
}
