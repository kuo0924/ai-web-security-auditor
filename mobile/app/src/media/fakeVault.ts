import type { Photo } from '../core/types';
import type { VaultLibrary } from './vaultLibrary';

type FakeAlbum = { state: { photos: Photo[] }; uriFor(id: string): string };

/** 假的上鎖相簿：web 預覽和測試用。跟 fakeLibrary 共用同一份「相簿」，可以模擬拒絕、空間不足、中途當掉 */
export function fakeVault(lib: FakeAlbum) {
  const files = new Map<string, { photo: Photo; sha: string }>();
  const ctl = {
    files,
    deny: false,
    deleteCalls: [] as string[][],
    failCopy: new Set<string>(),
    /** 使用者允許了，但這些沒刪成 */
    survive: new Set<string>(),
    presenceUnknown: false,
    onDelete: undefined as undefined | (() => void),
    failRestore: false,
  };
  const inAlbum = (id: string) => lib.state.photos.find((p) => p.id === id);
  let restored = 0;
  const vault: VaultLibrary = {
    method: () => 'android_vault',
    uriFor: (item) => (item.vault_path && files.has(item.vault_path) ? files.get(item.vault_path)!.photo.uri : lib.uriFor(item.asset_id)),
    copyIn: async (id, name) => {
      const p = inAlbum(id);
      if (!p || ctl.failCopy.has(id)) throw Object.assign(new Error('copy failed'), { code: 'ERR_VAULT_COPY' });
      if (files.has(name)) throw new Error('exists');
      files.set(name, { photo: p, sha: `sha-${id}` });
      return { displayName: `${id}.jpg`, relativePath: 'DCIM/Camera/', mimeType: 'image/jpeg', dateTaken: p.createdAt, byteSize: 2_400_000, sha256: `sha-${id}` };
    },
    deleteOriginals: async (ids) => {
      ctl.deleteCalls.push(ids);
      ctl.onDelete?.();
      if (ctl.deny) return false;
      lib.state.photos = lib.state.photos.filter((p) => !ids.includes(p.id) || ctl.survive.has(p.id));
      return true;
    },
    presence: async (ids) => ids.map((id) => (ctl.presenceUnknown ? 'unknown' : inAlbum(id) ? 'present' : 'gone')),
    exists: async (names) => names.map((n) => files.has(n)),
    removeCopy: async (name) => void files.delete(name),
    restore: async (item) => {
      const f = files.get(item.vault_path!);
      if (!f || ctl.failRestore) throw new Error('restore failed');
      const id = `restored-${++restored}`;
      lib.state.photos = [...lib.state.photos, { ...f.photo, id }].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      return id;
    },
    setHidden: async () => !ctl.deny,
  };
  return { vault, ctl };
}
