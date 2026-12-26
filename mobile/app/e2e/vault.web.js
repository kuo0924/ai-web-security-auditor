// 往上滑隱藏＋上鎖相簿的端對端測試（web 預覽，假相簿）。用真的觸控事件，手機寬度 390x844。
// 用法：npx expo export -p web --output-dir /tmp/web && node e2e/vault.web.js /tmp/web <截圖輸出資料夾>
// 需要 playwright（不列在 dependencies；雲端環境已預裝）。
const { chromium } = require('playwright');
const http = require('http'); const fs = require('fs'); const path = require('path');
const [root, out] = process.argv.slice(2);
const types = {'.js':'text/javascript','.html':'text/html','.css':'text/css','.ttf':'font/ttf','.png':'image/png','.json':'application/json'};
const srv = http.createServer((req, res) => {
  let p = path.join(root, decodeURIComponent(req.url.split('?')[0]));
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) { const h = p.replace(/\/$/,'') + '.html'; p = fs.existsSync(h) ? h : path.join(root, 'index.html'); }
  res.writeHead(200, {'Content-Type': types[path.extname(p)]||'application/octet-stream'}); fs.createReadStream(p).pipe(res);
}).listen(0, async () => {
  const base = `http://localhost:${srv.address().port}`;
  const browser = await chromium.launch();
  const errs = [];
  const newPage = async (scheme='dark') => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, hasTouch: true, isMobile: true });
    const p = await ctx.newPage();
    p.cdp = await ctx.newCDPSession(p);
    p.on('console', m => { if (m.type()==='error') errs.push(m.text()); }); p.on('pageerror', e => errs.push(String(e)));
    return p;
  };
  const step = (n, ok) => console.log((ok ? 'PASS ' : 'FAIL ') + n);
  const drag = async (p, dx, dy) => {
    // 真正的觸控事件（手機的操作方式）；滑鼠拖曳在 web 預覽不會觸發手勢
    const box = await p.getByLabel(/^(照片|影片 [\d:]+)，/).first().boundingBox();
    const x = box.x + box.width/2, y = box.y + box.height/2;
    await p.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 15; i++) { await p.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx*i/15, y: y + dy*i/15 }] }); await p.waitForTimeout(16); }
    await p.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await p.waitForTimeout(700);
  };
  const counter = async (p) => { const el = p.getByText(/已整理 \d+ 張/); return (await el.count()) ? ((await el.first().textContent()).match(/已整理 (\d+)/)[1] | 0) : 0; };
  try {
    const lockBtn = (n) => p.getByRole('button', { name: `上鎖相簿，${n} 張等著上鎖` });
    const p = await newPage('light');
    await p.goto(base + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(800);
    await drag(p, 0, -320); await p.waitForTimeout(500);
    await p.screenshot({ path: `${out}/S16-hide-intro.png` });
    await p.getByRole('button', { name: '先不要隱藏這張' }).tap(); await p.waitForTimeout(700);
    step('intro declined → photo comes back', await lockBtn(0).count() === 1 && await counter(p) === 0);
    await drag(p, 0, -320); await p.waitForTimeout(400);
    await p.getByRole('button', { name: '我知道了' }).tap(); await p.waitForTimeout(700);
    await drag(p, 0, -320); await p.waitForTimeout(400);
    step('intro shown once; 2 photos waiting', await p.getByText('往上滑＝隱藏').count() === 0 && await lockBtn(2).count() === 1);
    await p.screenshot({ path: `${out}/S06-pending-lock.png` });
    await lockBtn(2).tap(); await p.waitForTimeout(800);
    await p.screenshot({ path: `${out}/S15-pending.png` });
    step('vault lists 2 not locked yet', await p.getByText('2 張還沒上鎖').count() === 1);
    await p.getByRole('button', { name: '上鎖 2 張' }).tap(); await p.waitForTimeout(800);
    step('locked 2 (message)', await p.getByText('上鎖了 2 張').count() === 1);
    await p.getByRole('button', { name: '好', exact: true }).tap(); await p.waitForTimeout(600);
    await p.screenshot({ path: `${out}/S15-vault.png` });
    const tiles = p.getByRole('button', { name: /^上鎖的照片，/ });
    step('vault grid shows 2, uninstall warning visible', await tiles.count() === 2 && await p.getByText(/這裡的照片會一起消失/).count() === 1);
    await tiles.first().tap(); await p.waitForTimeout(500);
    await p.screenshot({ path: `${out}/S15-viewer.png` });
    await p.getByRole('button', { name: '搬回相簿', exact: true }).tap(); await p.waitForTimeout(700);
    step('restore one', await p.getByText('搬回了 1 張').count() === 1);
    await p.getByRole('button', { name: '好', exact: true }).tap(); await p.waitForTimeout(600);
    step('1 left locked', await tiles.count() === 1);
    await p.getByRole('button', { name: '全部搬回相簿' }).tap(); await p.waitForTimeout(500);
    await p.getByRole('button', { name: '搬回相簿', exact: true }).tap(); await p.waitForTimeout(700);
    await p.getByRole('button', { name: '好', exact: true }).tap(); await p.waitForTimeout(600);
    step('vault empty again', await p.getByText('上鎖相簿是空的').count() === 1);
  } catch (err) { console.log('FAIL exception', err.message); }
  console.log('console errors:', errs.length ? errs.slice(0, 5) : 'none');
  await browser.close(); srv.close();
});
