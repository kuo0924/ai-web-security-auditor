/**
 * Android 的刪除對帳（BUG-006，實機測試抓到）。
 * MediaStore 用單一網址查詢時，垃圾桶裡的檔案也讀得到，所以「讀得到檔名」不代表照片還在相簿。
 */
type Row = { trashed: boolean };
const mockRows = new Map<string, Row>();
let mockAllow = true;

jest.mock('react-native', () => ({ Platform: { OS: 'android' }, Linking: { openSettings: jest.fn() } }));
jest.mock('../../modules/photo-actions', () => ({
  PhotoActions: {
    trashSupported: () => true,
    trash: async (ids: string[]) => {
      if (mockAllow) ids.forEach((id) => (mockRows.get(id)!.trashed = true));
      return mockAllow;
    },
    presence: async (ids: string[]) => ids.map((id) => (!mockRows.has(id) ? 'gone' : mockRows.get(id)!.trashed ? 'trashed' : 'present')),
  },
}));
jest.mock('expo-media-library', () => {
  class Asset {
    id: string;
    constructor(id: string) {
      this.id = id;
    }
    async getFilename() {
      if (!mockRows.has(this.id)) throw new Error('Asset not found');
      return 'IMG.jpg'; // 跟真的 Android 一樣：垃圾桶裡的也讀得到
    }
  }
  return { Asset, MediaType: { IMAGE: 'image', VIDEO: 'video' } };
});

import { nativeLibrary } from '../media/nativeLibrary';

const A = 'content://media/external/images/media/1';
const B = 'content://media/external/video/media/2';
beforeEach(() => {
  mockAllow = true;
  mockRows.clear();
  [A, B].forEach((id) => mockRows.set(id, { trashed: false }));
});

test('按「允許」後，進垃圾桶的照片算已移除', async () => {
  expect(await nativeLibrary.moveToTrash([A, B])).toEqual({ status: 'confirmed', method: 'android_trash', removedIds: [A, B] });
});

test('按「不允許」：已取消，照片都還在', async () => {
  mockAllow = false;
  expect(await nativeLibrary.moveToTrash([A, B])).toMatchObject({ status: 'cancelled', removedIds: [] });
  expect(await nativeLibrary.stillPresent([A, B])).toEqual(new Set([A, B]));
});

test('App 中途被關掉、重開對帳：垃圾桶裡的不算還在', async () => {
  mockRows.get(A)!.trashed = true;
  expect(await nativeLibrary.stillPresent([A, B])).toEqual(new Set([B]));
});
