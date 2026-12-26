import { Platform } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';

export type UnlockResult = 'ok' | 'cancelled' | 'no_lock';

/** 用指紋、臉部或手機的螢幕鎖解鎖。手機沒設螢幕鎖時回傳 no_lock（由畫面說明，不能把使用者鎖在外面） */
export async function unlock(): Promise<UnlockResult> {
  if (Platform.OS === 'web') return 'ok';
  if ((await LocalAuthentication.getEnrolledLevelAsync()) === LocalAuthentication.SecurityLevel.NONE) return 'no_lock';
  const r = await LocalAuthentication.authenticateAsync({ promptMessage: '打開上鎖相簿', cancelLabel: '取消' });
  if (r.success) return 'ok';
  return r.error === 'not_enrolled' ? 'no_lock' : 'cancelled';
}
