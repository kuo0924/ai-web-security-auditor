import { Platform } from 'react-native';
import { PhotoActions } from '../../modules/photo-actions';
import type { VaultLibrary } from './vaultLibrary';

const native = () => {
  if (!PhotoActions) throw new Error('PhotoActions native module is missing');
  return PhotoActions;
};
let base: string | null | undefined;
const baseUri = () => (base === undefined ? (base = PhotoActions?.vaultBaseUri?.() ?? null) : base);

export const nativeVault: VaultLibrary = {
  method: () => (Platform.OS === 'ios' ? 'ios_hidden' : Platform.OS === 'android' && baseUri() ? 'android_vault' : 'unsupported'),
  uriFor: (item) => {
    if (item.status === 'hiding') return item.asset_id; // 還沒上鎖：直接顯示相簿裡的原檔
    const b = baseUri();
    return b && item.vault_path ? `${b.replace(/\/$/, '')}/${item.vault_path}` : null;
  },
  copyIn: (id, name) => native().vaultCopyIn(id, name),
  deleteOriginals: (ids) => native().deleteOriginals(ids),
  presence: (ids) => native().presence(ids),
  exists: (names) => native().vaultExists(names),
  removeCopy: async (name) => {
    await native().vaultRemove(name);
  },
  restore: (item) =>
    native().vaultRestore({
      name: item.vault_path!,
      sha256: item.sha256!,
      mediaType: item.media_type,
      displayName: item.original_display_name,
      relativePath: item.original_relative_path,
      mimeType: item.mime_type,
      dateTaken: item.date_taken,
    }),
  setHidden: (ids, hidden) => native().setHidden(ids, hidden),
};
