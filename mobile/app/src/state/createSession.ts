import { Platform } from 'react-native';
import { openExpoDb } from '../data/expoDb';
import { Repo } from '../data/repo';
import { nativeLibrary } from '../media/nativeLibrary';
import { PlaceService } from '../media/places';
import { deviceCountry } from '../core/photoMeta';
import { SimilarController } from '../similar/controller';
import { nativeImageSource } from '../similar/imageSource';
import { SessionController } from './session';
import { nativeVault } from '../media/nativeVault';
import { VaultController } from './vault';

export type AppControllers = { session: SessionController; similar: SimilarController; places: PlaceService; vault: VaultController };

export async function createSession(): Promise<AppControllers> {
  const db = await openExpoDb();
  const repo = new Repo(db, Platform.OS === 'ios' ? 'ios' : 'android');
  const session = new SessionController(repo, nativeLibrary);
  return {
    session,
    similar: new SimilarController(repo, nativeLibrary, nativeImageSource, session),
    vault: new VaultController(repo, nativeVault, session),
    places: new PlaceService(nativeLibrary, deviceCountry()),
  };
}
