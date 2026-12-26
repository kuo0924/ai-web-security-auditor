import type { Presence, VaultCopy } from '../../modules/photo-actions';
import type { HiddenItem } from '../data/repo';

export type HideMethod = 'android_vault' | 'ios_hidden' | 'unsupported';

/** 隱藏功能用到的系統操作。正式版是 nativeVault，web 預覽和測試用 fakeVault */
export interface VaultLibrary {
  method(): HideMethod;
  /** 上鎖相簿裡的檔案給 expo-image／expo-video 用的網址；iOS 沒有 */
  uriFor(item: HiddenItem): string | null;
  /** 複製進來並比對內容。原檔不動 */
  copyIn(assetId: string, name: string): Promise<VaultCopy>;
  /** 永久刪除原檔（系統確認一次）。使用者拒絕回傳 false */
  deleteOriginals(assetIds: string[]): Promise<boolean>;
  presence(assetIds: string[]): Promise<Presence[]>;
  exists(names: string[]): Promise<boolean[]>;
  removeCopy(name: string): Promise<void>;
  /** 寫回相簿並比對，回傳新 ID。複本還在 */
  restore(item: HiddenItem): Promise<string>;
  /** iOS：系統「已隱藏」 */
  setHidden(assetIds: string[], hidden: boolean): Promise<boolean>;
}
