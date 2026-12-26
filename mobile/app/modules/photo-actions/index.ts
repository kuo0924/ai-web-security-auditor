import { requireOptionalNativeModule } from 'expo';

type PhotoActionsNative = {
  /** Android 11+ 才有系統垃圾桶 */
  trashSupported(): boolean;
  /** MediaStore.createTrashRequest：一次確認一批。使用者按允許回傳 true，取消回傳 false */
  trash(uris: string[]): Promise<boolean>;
  /** Android：每張照片現在的狀態。unknown 是查不出來，不能當成已刪除，也不能當成還在 */
  presence(uris: string[]): Promise<Presence[]>;
  /** 上鎖相簿資料夾（file://…）；Android 10 以下是 null */
  vaultBaseUri(): string | null;
  /** 複製進上鎖相簿並比對 sha256。原檔不動。name 不能已經存在 */
  vaultCopyIn(uri: string, name: string): Promise<VaultCopy>;
  /** 永久刪除原檔（系統確認一次）。只能在 vaultCopyIn 成功之後呼叫 */
  deleteOriginals(uris: string[]): Promise<boolean>;
  vaultExists(names: string[]): Promise<boolean[]>;
  vaultRemove(name: string): Promise<boolean>;
  /** 寫回相簿並比對，回傳新的 content:// 網址。複本不會被刪 */
  vaultRestore(item: { name: string; sha256: string; mediaType: 'image' | 'video'; displayName: string | null; relativePath: string | null; mimeType: string | null; dateTaken: number | null }): Promise<string>;
  /** iOS：設定系統「已隱藏」。使用者拒絕時回傳 false */
  setHidden(ids: string[], hidden: boolean): Promise<boolean>;
  /** 檔案大小（位元組）；拿不到就是 null */
  fileSizes(ids: string[]): Promise<(number | null)[]>;
  /** 照片拍攝地點（Android：content:// 網址；iOS：localIdentifier）；沒有就是 null */
  locations(ids: string[]): Promise<({ latitude: number; longitude: number } | null)[]>;
  /** 座標 → 地名（系統 Geocoder，不需要定位權限；可能需要網路） */
  placeName(latitude: number, longitude: number): Promise<PlaceName | null>;
};

export type Presence = 'present' | 'trashed' | 'gone' | 'unknown';

export type VaultCopy = {
  displayName: string | null;
  relativePath: string | null;
  mimeType: string | null;
  dateTaken: number | null;
  byteSize: number;
  sha256: string;
};

export type PlaceName = {
  /** 縣市底下那一層（Android subAdminArea） */
  subregion?: string | null;
  city: string | null;
  district: string | null;
  region: string | null;
  country: string | null;
  isoCountryCode: string | null;
};

/** web／測試環境沒有原生模組時是 null，呼叫端要處理。 */
export const PhotoActions = requireOptionalNativeModule<PhotoActionsNative>('PhotoActions');
