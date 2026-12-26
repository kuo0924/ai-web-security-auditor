import type { HiddenItem } from '../data/repo';
import type { RepoLike } from '../data/types';
import type { HideMethod, VaultLibrary } from '../media/vaultLibrary';
import type { SessionController } from './session';

export type VaultState = {
  /** 往上滑了，但還在相簿裡 */
  pending: HiddenItem[];
  /** 已經上鎖 */
  locked: HiddenItem[];
  /** 紀錄還在、檔案不見了（例如有人清掉 App 的檔案） */
  lost: number;
  busy: boolean;
  progress: { done: number; total: number } | null;
};

export type LockResult = {
  requested: number;
  locked: number;
  /** 複製或比對失敗，照片還在相簿 */
  failed: number;
  outcome: 'done' | 'cancelled' | 'no_space' | 'failed';
};
export type RestoreResult = { restored: number; failed: number };

const INTRO_KEY = 'hide_intro_seen';
/** 一次請系統刪除的上限，跟垃圾桶一樣保守 */
const CHUNK = 500;

const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

/**
 * 往上滑隱藏 → 上鎖相簿（architecture §4.2）。
 *
 * 絕不弄丟照片的規則：
 * 1. 資料庫先記檔名，再複製；複製完比對過（有 sha256）才會請系統刪原檔。
 * 2. 只有「確定原檔還在相簿」時才會刪複本。查不出來就兩份都留著。
 * 3. 搬回相簿：新照片寫好、比對過、記進資料庫，最後才刪複本。
 * 中途被關掉的話，recover() 依這些規則收尾。
 */
export class VaultController {
  state: VaultState = { pending: [], locked: [], lost: 0, busy: false, progress: null };
  private listeners = new Set<() => void>();
  private refreshing: Promise<void> = Promise.resolve();

  constructor(private repo: RepoLike, private lib: VaultLibrary, private session: SessionController) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.state;
  private set(patch: Partial<VaultState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  method(): HideMethod {
    return this.lib.method();
  }
  uriFor(item: HiddenItem) {
    return this.lib.uriFor(item);
  }

  async introSeen() {
    return (await this.repo.getKv(INTRO_KEY)) === '1';
  }
  markIntroSeen() {
    return this.repo.setKv(INTRO_KEY, '1');
  }

  async start(): Promise<void> {
    await this.recover();
    await this.refresh();
  }

  refresh(): Promise<void> {
    const run = async () => {
      const rows = await this.repo.hiddenItems();
      this.set({
        pending: rows.filter((r) => r.status === 'hiding'),
        locked: rows.filter((r) => r.status === 'hidden' || r.status === 'restoring'),
        lost: rows.filter((r) => r.status === 'lost').length,
      });
    };
    return (this.refreshing = this.refreshing.then(run, run));
  }

  /** 上次搬到一半被關掉：依「原檔還在不在」收尾 */
  private async recover(): Promise<void> {
    if (this.lib.method() !== 'android_vault') return;
    const rows = await this.repo.hiddenItems();
    // 搬回相簿途中斷掉：複本還在就當作仍然上鎖（最壞是相簿裡多一份，不會少）
    for (const r of rows) if (r.status === 'restoring') await this.repo.patchHidden(r.asset_id, { status: 'hidden' });
    await this.settle(rows.filter((r) => r.status === 'hiding' && r.vault_path));
    const locked = (await this.repo.hiddenItems()).filter((r) => r.vault_path && (r.status === 'hidden' || r.status === 'lost'));
    if (locked.length) {
      const there = await this.lib.exists(locked.map((r) => r.vault_path!));
      for (const [i, r] of locked.entries()) {
        const status = there[i] ? 'hidden' : 'lost';
        if (status !== r.status) await this.repo.patchHidden(r.asset_id, { status });
      }
    }
  }

  /** 決定每一筆「正在搬」的結果，回傳上鎖成功的 ID */
  private async settle(rows: HiddenItem[]): Promise<string[]> {
    const locked: string[] = [];
    const verified = rows.filter((r) => r.sha256);
    for (const r of rows.filter((x) => !x.sha256)) await this.discardCopy(r); // 沒比對完的複本：原檔從來沒有被要求刪除
    if (!verified.length) return locked;
    // 只給部分相簿權限時，「查不到」可能只是沒有權限看，不能當成已經刪掉
    const partial = this.session.state.access !== 'full';
    const states = await this.lib.presence(verified.map((r) => r.asset_id));
    const copies = await this.lib.exists(verified.map((r) => r.vault_path!));
    for (const [i, r] of verified.entries()) {
      if (states[i] === 'present') await this.discardCopy(r);
      else if (states[i] === 'unknown' || (partial && states[i] === 'gone' && !this.confirmed.has(r.asset_id))) continue; // 兩份都留著，下次再查
      else {
        await this.repo.patchHidden(r.asset_id, { status: copies[i] ? 'hidden' : 'lost' });
        if (copies[i]) locked.push(r.asset_id);
      }
    }
    return locked;
  }
  /** 這次執行中，使用者在系統視窗按了允許的照片 */
  private confirmed = new Set<string>();

  private async discardCopy(r: HiddenItem) {
    await this.lib.removeCopy(r.vault_path!);
    await this.repo.patchHidden(r.asset_id, { vault_path: null, sha256: null });
  }

  /** 把排隊中的照片全部上鎖。系統只問一次 */
  async lock(): Promise<LockResult> {
    const result: LockResult = { requested: 0, locked: 0, failed: 0, outcome: 'done' };
    if (this.state.busy) return result;
    this.set({ busy: true });
    try {
      return await this.session.runSystem(() => (this.lib.method() === 'ios_hidden' ? this.lockIos(result) : this.lockAndroid(result)));
    } finally {
      this.set({ busy: false, progress: null });
      await this.refresh();
    }
  }

  private async lockAndroid(result: LockResult): Promise<LockResult> {
    await this.recover();
    const pending = (await this.repo.hiddenItems()).filter((r) => r.status === 'hiding' && !r.vault_path);
    result.requested = pending.length;
    for (let i = 0; i < pending.length && result.outcome === 'done'; i += CHUNK) {
      const ids = new Set<string>();
      for (const [k, r] of pending.slice(i, i + CHUNK).entries()) {
        this.set({ progress: { done: i + k, total: pending.length } });
        const name = `${uuid()}.${r.media_type === 'video' ? 'mp4' : 'jpg'}`;
        if (!(await this.repo.claimHide(r.asset_id, name))) continue; // 使用者剛好按了復原
        try {
          const c = await this.lib.copyIn(r.asset_id, name);
          await this.repo.patchHidden(r.asset_id, {
            original_display_name: c.displayName,
            original_relative_path: c.relativePath,
            mime_type: c.mimeType,
            date_taken: c.dateTaken,
            byte_size: c.byteSize,
            sha256: c.sha256,
          });
          ids.add(r.asset_id);
        } catch (e) {
          await this.repo.patchHidden(r.asset_id, { vault_path: null, sha256: null });
          result.failed++;
          if ((e as { code?: string }).code === 'ERR_NO_SPACE') {
            result.outcome = 'no_space'; // 已經複製好的照樣上鎖，剩下的留在排隊
            break;
          }
        }
      }
      // 以資料庫為準：只刪「檔名和比對碼都記好了」的原檔
      const ready = (await this.repo.hiddenItems()).filter((r) => ids.has(r.asset_id) && r.status === 'hiding' && r.vault_path && r.sha256);
      if (!ready.length) continue;
      this.set({ progress: null });
      const readyIds = ready.map((r) => r.asset_id);
      let allowed = false;
      try {
        allowed = await this.lib.deleteOriginals(readyIds);
        if (allowed) readyIds.forEach((id) => this.confirmed.add(id));
      } catch {
        result.outcome = 'failed';
      }
      const locked = await this.settle(ready);
      result.locked += locked.length;
      this.session.photosLeft(locked);
      if (!allowed && result.outcome !== 'failed') result.outcome = 'cancelled';
    }
    if (result.outcome === 'done' && !result.locked && result.requested) result.outcome = 'failed';
    return result;
  }

  private async lockIos(result: LockResult): Promise<LockResult> {
    const ids = (await this.repo.hiddenItems()).filter((r) => r.status === 'hiding').map((r) => r.asset_id);
    result.requested = ids.length;
    if (!ids.length) return result;
    try {
      if (await this.lib.setHidden(ids, true)) {
        for (const id of ids) await this.repo.patchHidden(id, { status: 'hidden' });
        this.session.photosLeft(ids);
        result.locked = ids.length;
      } else result.outcome = 'cancelled';
    } catch {
      result.outcome = 'failed';
      result.failed = ids.length;
    }
    return result;
  }

  /** 還沒上鎖的：取消隱藏，照片回到待整理 */
  async cancelPending(): Promise<void> {
    if (this.state.busy) return;
    const ids = this.state.pending.map((r) => r.asset_id);
    await this.session.unhidePending(ids);
    await this.refresh();
  }

  /** 搬回相簿。寫自己的新檔，系統不會跳視窗 */
  async restore(assetIds: string[]): Promise<RestoreResult> {
    const result: RestoreResult = { restored: 0, failed: 0 };
    if (this.state.busy) return result;
    this.set({ busy: true });
    const want = new Set(assetIds);
    try {
      const rows = (await this.repo.hiddenItems()).filter((r) => want.has(r.asset_id) && r.status === 'hidden');
      for (const [i, r] of rows.entries()) {
        this.set({ progress: { done: i, total: rows.length } });
        try {
          await this.repo.patchHidden(r.asset_id, { status: 'restoring' });
          if (r.store === 'ios_hidden') {
            if (!(await this.lib.setHidden([r.asset_id], false))) throw new Error('denied');
            await this.repo.finishRestore(r, r.asset_id);
          } else {
            const newId = await this.lib.restore(r);
            await this.repo.finishRestore(r, newId); // 資料庫記好，才刪複本
            await this.lib.removeCopy(r.vault_path!).catch(() => {});
          }
          result.restored++;
        } catch {
          await this.repo.patchHidden(r.asset_id, { status: 'hidden' });
          result.failed++;
        }
      }
    } finally {
      this.set({ busy: false, progress: null });
      await this.refresh();
    }
    return result;
  }
}
