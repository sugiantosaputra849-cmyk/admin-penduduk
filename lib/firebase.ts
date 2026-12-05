import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const configWithDb = firebaseConfig as typeof firebaseConfig & { firestoreDatabaseId?: string };

// Initialize Firebase App
const app = getApps().length > 0 ? getApp() : initializeApp(configWithDb);

// Initialize Firestore with specific database ID when present
export const db = configWithDb.firestoreDatabaseId
  ? getFirestore(app, configWithDb.firestoreDatabaseId)
  : getFirestore(app);

export const auth = getAuth(app);

export const firebaseMetadata = {
  projectId: configWithDb.projectId,
  databaseId: configWithDb.firestoreDatabaseId || '(default)',
};

export async function testConnection(): Promise<{ ok: boolean; errorMessage?: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return { ok: false, errorMessage: msg };
  }
}
