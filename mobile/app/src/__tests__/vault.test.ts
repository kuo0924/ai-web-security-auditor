import { Repo } from '../data/repo';
import { fakeLibrary, makeSeedPhotos } from '../media/fakeLibrary';
import { fakeVault } from '../media/fakeVault';
import { SessionController } from '../state/session';
import { VaultController } from '../state/vault';
import { nodeDb } from './nodeDb';

async function setup(opts: Parameters<typeof fakeLibrary>[0] = {}) {
  const db = nodeDb();
  const repo = new Repo(db);
  const lib = fakeLibrary(opts);
  const { vault: vlib, ctl } = fakeVault(lib);
  const s = new SessionController(repo, lib);
  await s.start();
  const v = new VaultController(repo, vlib, s);
  await v.start();
  /** 模擬 App 被關掉重開：同一個資料庫、相簿、檔案 */
  const reopen = async () => {
    const s2 = new SessionController(repo, lib);
    await s2.start();
    const v2 = new VaultController(repo, vlib, s2);
    await v2.start();
    return { s: s2, v: v2 };
  };
  /** 最重要的檢查：每張照片都至少有一份（相簿或上鎖相簿） */
  const initial = lib.state.photos.map((p) => p.id);
  const nothingLost = () => {
    const safe = new Set([...lib.state.photos.map((p) => p.id), ...[...ctl.files.values()].map((f) => f.photo.id)]);
    expect(initial.filter((id) => !safe.has(id))).toEqual([]);
  };
  return { db, repo, lib, s, v, vlib, ctl, reopen, nothingLost, inAlbum: (id: string) => lib.state.photos.some((p) => p.id === id) };
}
async function hideTop(s: SessionController, n = 1) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    ids.push(s.state.deck.queue[0].id);
    await s.decide('hide');
  }
  return ids;
}

describe('上鎖', () => {
  test('排隊的照片一次上鎖：系統只問一次，原檔離開相簿', async () => {
    const x = await setup();
    const ids = await hideTop(x.s, 3);
    await x.v.refresh();
    expect(x.v.state.pending).toHaveLength(3);
    expect(ids.every(x.inAlbum)).toBe(true); // 還沒上鎖前都還在相簿
    expect(await x.v.lock()).toEqual({ requested: 3, locked: 3, failed: 0, outcome: 'done' });
    expect(x.ctl.deleteCalls).toHaveLength(1);
    expect(ids.some(x.inAlbum)).toBe(false);
    expect(x.v.state).toMatchObject({ pending: [], busy: false, progress: null });
    expect(x.v.state.locked).toHaveLength(3);
    x.nothingLost();
  });

  test('系統視窗按「不允許」：照片留在相簿，複本刪掉，可以再試一次', async () => {
    const x = await setup();
    const [id] = await hideTop(x.s);
    x.ctl.deny = true;
    expect(await x.v.lock()).toMatchObject({ locked: 0, outcome: 'cancelled' });
    expect(x.inAlbum(id)).toBe(true);
    expect(x.ctl.files.size).toBe(0);
    expect(x.v.state.pending).toHaveLength(1);
    x.ctl.deny = false;
    expect(await x.v.lock()).toMatchObject({ locked: 1, outcome: 'done' });
    x.nothingLost();
  });

  test('複製失敗的那張不會被刪原檔，其他照樣上鎖', async () => {
    const x = await setup();
    const ids = await hideTop(x.s, 3);
    x.ctl.failCopy.add(ids[1]);
    expect(await x.v.lock()).toMatchObject({ requested: 3, locked: 2, failed: 1 });
    expect(x.ctl.deleteCalls[0]).not.toContain(ids[1]);
    expect(x.inAlbum(ids[1])).toBe(true);
    expect(x.v.state.pending.map((p) => p.asset_id)).toEqual([ids[1]]);
    x.nothingLost();
  });

  test('允許了但有一張沒刪成：那張退回排隊', async () => {
    const x = await setup();
    const ids = await hideTop(x.s, 2);
    x.ctl.survive.add(ids[0]);
    expect(await x.v.lock()).toMatchObject({ requested: 2, locked: 1 });
    expect(x.ctl.files.size).toBe(1);
    x.nothingLost();
  });

  test('查不出原檔還在不在：複本一定留著', async () => {
    const x = await setup();
    await hideTop(x.s, 2);
    x.ctl.presenceUnknown = true;
    await x.v.lock();
    expect(x.ctl.files.size).toBe(2);
    x.nothingLost();
    x.ctl.presenceUnknown = false;
    const { v } = await x.reopen(); // 下次查得到了，正確收尾
    expect(v.state.locked).toHaveLength(2);
  });

  test('已經上鎖的不能在滑動頁復原；還沒上鎖的可以', async () => {
    const x = await setup();
    const [first] = await hideTop(x.s);
    await x.v.lock();
    expect(await x.s.undo()).toBe(false);
    expect(await x.repo.undecide(first)).toBe(false);
    await x.v.refresh();
    expect(x.v.state.locked).toHaveLength(1);
    const [second] = await hideTop(x.s);
    expect(await x.s.undo()).toBe(true);
    expect(x.s.state.deck.queue[0].id).toBe(second);
  });

  test('同一個 ID 再次被往上滑，不會蓋掉已上鎖的紀錄', async () => {
    const x = await setup();
    const top = x.s.state.deck.queue[0];
    await hideTop(x.s);
    await x.v.lock();
    const path = x.v.state.locked[0].vault_path;
    await x.repo.decide(top, 'hide');
    await x.v.refresh();
    expect(x.v.state.locked[0]).toMatchObject({ status: 'hidden', vault_path: path });
  });
});

describe('中途被關掉', () => {
  test('複製到一半：原檔還在，半成品清掉，回到排隊', async () => {
    const x = await setup();
    const [id] = await hideTop(x.s);
    await x.repo.claimHide(id, 'half.jpg');
    x.ctl.files.set('half.jpg', { photo: x.lib.state.photos[0], sha: '' });
    const { v } = await x.reopen();
    expect(v.state.pending.map((p) => p.vault_path)).toEqual([null]);
    expect(x.ctl.files.size).toBe(0);
    x.nothingLost();
  });

  test('使用者按了允許、App 還沒記錄就被關掉：重開後認得已上鎖', async () => {
    const x = await setup();
    await hideTop(x.s, 2);
    // 刪除完成後，對帳那一步當掉
    const presence = x.vlib.presence;
    x.vlib.presence = async () => {
      throw new Error('killed');
    };
    await x.v.lock().catch(() => {});
    x.vlib.presence = presence;
    x.nothingLost();
    const { v } = await x.reopen();
    expect(v.state.locked).toHaveLength(2);
    expect(x.ctl.files.size).toBe(2);
    x.nothingLost();
  });

  test('只有部分相簿權限時，查不到不代表刪掉了：不下結論、複本留著', async () => {
    const x = await setup();
    const [id] = await hideTop(x.s);
    const c = await x.vlib.copyIn(id, 'copy-1.jpg');
    await x.repo.claimHide(id, 'copy-1.jpg');
    await x.repo.patchHidden(id, { sha256: c.sha256 });
    x.lib.state.photos = x.lib.state.photos.filter((p) => p.id !== id);
    x.lib.state.access = 'partial';
    const { v } = await x.reopen();
    expect(v.state.pending).toHaveLength(1);
    expect(x.ctl.files.has('copy-1.jpg')).toBe(true);
  });

  test('搬回相簿途中被關掉：複本還在，仍然是上鎖', async () => {
    const x = await setup();
    const [id] = await hideTop(x.s);
    await x.v.lock();
    await x.repo.patchHidden(id, { status: 'restoring' });
    const { v } = await x.reopen();
    expect(v.state.locked[0].status).toBe('hidden');
    x.nothingLost();
  });

  test('檔案不見了會說出來，不會假裝還在', async () => {
    const x = await setup();
    await hideTop(x.s);
    await x.v.lock();
    x.ctl.files.clear();
    const { v } = await x.reopen();
    expect(v.state).toMatchObject({ locked: [], lost: 1 });
  });
});

describe('搬回相簿', () => {
  test('照片回到相簿、複本刪掉、不會再出現在牌堆', async () => {
    const x = await setup();
    const [id] = await hideTop(x.s);
    await x.v.lock();
    expect(await x.v.restore([id])).toEqual({ restored: 1, failed: 0 });
    expect(x.ctl.files.size).toBe(0);
    expect(x.inAlbum('restored-1')).toBe(true);
    expect(x.v.state.locked).toHaveLength(0);
    const { s } = await x.reopen();
    expect(s.state.deck.queue.some((p) => p.id === 'restored-1')).toBe(false);
  });

  test('寫回失敗：仍然是上鎖、複本還在', async () => {
    const x = await setup();
    const [id] = await hideTop(x.s);
    await x.v.lock();
    x.ctl.failRestore = true;
    expect(await x.v.restore([id])).toEqual({ restored: 0, failed: 1 });
    expect(x.v.state.locked).toHaveLength(1);
    x.nothingLost();
  });

  test('還沒上鎖的可以全部取消，回到牌堆', async () => {
    const x = await setup();
    const ids = await hideTop(x.s, 2);
    await x.v.refresh();
    await x.v.cancelPending();
    expect(x.v.state.pending).toHaveLength(0);
    expect(x.s.state.deck.queue.slice(0, 2).map((p) => p.id)).toEqual(ids);
  });
});

test('清空封存區或上鎖之後繼續滑，不會漏掉照片（BUG-009）', async () => {
  const x = await setup({ photos: makeSeedPhotos(200) });
  const seen = new Set<string>();
  const swipe = async (d: 'keep' | 'delete' | 'hide') => {
    await x.s.loadMore();
    const top = x.s.state.deck.queue[0];
    if (!top) return false;
    seen.add(top.id);
    await x.s.decide(d);
    return true;
  };
  for (let i = 0; i < 20; i++) await swipe('delete');
  await x.s.emptyArchive((await x.s.archiveItems()).map((i) => i.asset_id));
  for (let i = 0; i < 20; i++) await swipe('hide');
  await x.v.lock();
  while (await swipe('keep'));
  expect(seen.size).toBe(200);
});
