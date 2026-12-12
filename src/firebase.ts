import { initializeApp } from 'firebase/app';
import { 
  initializeAuth, 
  indexedDBLocalPersistence, 
  browserLocalPersistence, 
  signInWithCredential, 
  signInWithPopup,
  GoogleAuthProvider, 
  User 
} from 'firebase/auth';
import { 
  getFirestore, 
  doc, 
  getDoc, 
  setDoc, 
  updateDoc,
  deleteDoc,
  collection,
  serverTimestamp,
  getDocs,
  query,
  where,
  runTransaction,
  writeBatch,
  deleteField
} from 'firebase/firestore';
import { ADULT_DOMAINS, IS_EXTENSION } from './constants';
import { ensureAppCheckInitialized } from './ai/appCheck';
import firebaseConfig from '../firebase-applet-config.json';

export const FIREBASE_ENABLED = true;

export const app = initializeApp(firebaseConfig);
ensureAppCheckInitialized(app);
export const auth = initializeAuth(app, {
  persistence: IS_EXTENSION ? indexedDBLocalPersistence : browserLocalPersistence
});
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId || '(default)');

function getChromeAuthToken(interactive: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (tokenResult: any) => {
      const token = typeof tokenResult === 'string' ? tokenResult : tokenResult?.token;
      if (chrome.runtime.lastError || !token) {
        reject(chrome.runtime.lastError || new Error('Failed to get auth token'));
        return;
      }
      resolve(token);
    });
  });
}

function removeChromeCachedAuthToken(token: string): Promise<void> {
  return new Promise((resolve) => {
    if (typeof chrome !== 'undefined' && chrome.identity?.removeCachedAuthToken) {
      chrome.identity.removeCachedAuthToken({ token }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } else {
      resolve();
    }
  });
}

async function invalidateLeaderboardCache(uid?: string) {
  if (!uid || typeof chrome === 'undefined' || !chrome.storage?.local) return;
  try {
    await chrome.storage.local.remove(`leaderboardCache_${uid}`);
  } catch {
    // Ignore storage cache clear errors
  }
}

export const signIn = async () => {
  if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.identity) {
    const token = await getChromeAuthToken(true);
    try {
      const credential = GoogleAuthProvider.credential(null, token);
      return await signInWithCredential(auth, credential);
    } catch (err) {
      console.warn('Firebase Auth credential error, clearing cached token and retrying once:', err);
      await removeChromeCachedAuthToken(token);
      const freshToken = await getChromeAuthToken(true);
      const freshCredential = GoogleAuthProvider.credential(null, freshToken);
      return await signInWithCredential(auth, freshCredential);
    }
  } else {
    const provider = new GoogleAuthProvider();
    return signInWithPopup(auth, provider);
  }
};

export const signOut = async () => {
  const uid = auth.currentUser?.uid;
  if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.identity) {
    try {
      const token = await getChromeAuthToken(false).catch(() => null);
      if (token) {
        await new Promise<void>((res) =>
          chrome.runtime.sendMessage({ type: 'REVOKE_TOKEN', token }, () => {
            void chrome.runtime.lastError;
            res();
          })
        );
        await removeChromeCachedAuthToken(token);
      }
    } catch (e) {
      console.error('Error revoking token', e);
    }
  }
  await invalidateLeaderboardCache(uid);
  return auth.signOut();
};

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Global Stats Sync (Anonymous Daily Aggregation)
export const submitAnonymousDailyUsage = async (
  sites: { domain: string, seconds: number }[], 
  totalSeconds: number,
  syncId: string,
  shouldIncrementUser: boolean,
  customAdultDomains?: string[]
) => {
  // Disabled due to scaling concerns and high resource consumption for global aggregates.
  // Using seed data instead until backend aggregation via Cloud Functions is implemented.
  return Promise.resolve();
};

// =========================================================
// Users
// =========================================================
export const syncUserProfile = async (user: User) => {
  if (!FIREBASE_ENABLED) return;
  const userRef = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        displayName: user.displayName || 'Focus User',
        photoURL: user.photoURL || '',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        sharingPreferences: { shareTopSite: true, isPublic: true }
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${user.uid}`);
  }
};

export const generateInviteCode = async (durationInMs: number = 259200000) => { // 3 days default
  if (!FIREBASE_ENABLED || !auth.currentUser) return null;
  const uid = auth.currentUser.uid;
  const userRef = doc(db, 'users', uid);
  try {
    const existingSnap = await getDoc(userRef);
    const oldInviteCode = existingSnap.exists() ? existingSnap.data()?.inviteCode : null;

    let namePart = (auth.currentUser.displayName || 'USER').replace(/[^a-zA-Z]/g, '').substring(0, 5).toUpperCase();
    if (!namePart) namePart = 'USER';
    const randomPart = Math.random().toString(36).substring(2, 6).toUpperCase();
    const inviteCode = `${namePart}_${randomPart}`;
    const inviteCodeExpiresAt = Date.now() + durationInMs;

    await setDoc(doc(db, 'inviteCodes', inviteCode), {
      uid,
      displayName: auth.currentUser.displayName || 'Focus User',
      photoURL: auth.currentUser.photoURL || '',
      expiresAt: inviteCodeExpiresAt,
    });
    await updateDoc(userRef, { inviteCode, inviteCodeExpiresAt });

    if (oldInviteCode && oldInviteCode !== inviteCode) {
      await deleteDoc(doc(db, 'inviteCodes', oldInviteCode)).catch(() => {});
    }
    return { inviteCode, inviteCodeExpiresAt };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
    return null;
  }
};

export const revokeInviteCode = async () => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const uid = auth.currentUser.uid;
  const userRef = doc(db, 'users', uid);
  try {
    const existingSnap = await getDoc(userRef);
    const oldInviteCode = existingSnap.exists() ? existingSnap.data()?.inviteCode : null;
    await updateDoc(userRef, { inviteCode: deleteField(), inviteCodeExpiresAt: deleteField() });
    if (oldInviteCode) {
      await deleteDoc(doc(db, 'inviteCodes', oldInviteCode)).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
};

export const getUserProfile = async (uid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) return snap.data();
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${uid}`);
    return null;
  }
};

export const getUserByInviteCode = async (inviteCode: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return null;
  const normalizedCode = inviteCode.trim().toUpperCase();
  if (!normalizedCode) return null;
  try {
    const codeSnap = await getDoc(doc(db, 'inviteCodes', normalizedCode));
    if (codeSnap.exists()) {
      const data = codeSnap.data();
      if (data.expiresAt && Date.now() > data.expiresAt) {
        return null; // Expired
      }
      return { ...data, uid: data.uid };
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `inviteCodes/${normalizedCode}`);
    return null;
  }
};

export const updateSharingPreferences = async (shareTopSite: boolean, isPublic: boolean) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const uid = auth.currentUser.uid;
  const userRef = doc(db, 'users', uid);
  try {
    await updateDoc(userRef, {
      sharingPreferences: { shareTopSite, isPublic }
    });
    if (!isPublic) {
      const dateUTC = new Date().toISOString().split('T')[0];
      await deleteDoc(doc(db, 'dailyStats', `${uid}_${dateUTC}`)).catch(() => {});
    } else if (!shareTopSite) {
      const dateUTC = new Date().toISOString().split('T')[0];
      await updateDoc(doc(db, 'dailyStats', `${uid}_${dateUTC}`), { topSite: deleteField() }).catch(() => {});
    }
    await invalidateLeaderboardCache(uid);
  } catch(error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

// =========================================================
// Friends & Invitations
// =========================================================
export const acceptFriendInvite = async (friendUid: string, isPremiumVal: boolean = false) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) throw new Error("Not authenticated");
  const myUid = auth.currentUser.uid;
  if (myUid === friendUid) return; // Can't add self

  try {
    // Check friend limit
    const friendsRef = collection(db, `users/${myUid}/friends`);
    const q = query(friendsRef, where("status", "in", ["active", "restricted", "blocked"]));
    const snap = await getDocs(q);
    const isAlreadyAdded = snap.docs.some(doc => doc.id === friendUid);
    const limitVal = isPremiumVal ? 150 : 10;
    if (!isAlreadyAdded && snap.size >= limitVal) {
      throw new Error(`Friend limit of ${limitVal} reached.`);
    }

    await runTransaction(db, async (transaction) => {
      const myFriendRef = doc(db, `users/${myUid}/friends/${friendUid}`);
      const theirFriendRef = doc(db, `users/${friendUid}/friends/${myUid}`);

      await transaction.get(myFriendRef);
      const theirFriendSnap = await transaction.get(theirFriendRef);
      if (theirFriendSnap.exists() && theirFriendSnap.data()?.status === 'blocked') {
        throw new Error("You cannot add this user.");
      }

      transaction.set(myFriendRef, { status: 'active', addedAt: serverTimestamp() }, { merge: true });
      transaction.set(theirFriendRef, { status: 'active', addedAt: serverTimestamp() }, { merge: true });
    });
    await invalidateLeaderboardCache(myUid);
  } catch (error) {
    if (error instanceof Error && (error.message.includes("limit of") || error.message === "You cannot add this user.")) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, `users/${myUid}/friends`);
  }
};

export const removeFriend = async (friendUid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const myUid = auth.currentUser.uid;
  try {
     await deleteDoc(doc(db, `users/${myUid}/friends/${friendUid}`));
     await deleteDoc(doc(db, `users/${friendUid}/friends/${myUid}`)).catch(() => {});
     await invalidateLeaderboardCache(myUid);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${myUid}/friends/${friendUid}`);
  }
};

export const blockFriend = async (friendUid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const myUid = auth.currentUser.uid;
  try {
     await setDoc(doc(db, `users/${myUid}/friends/${friendUid}`), { status: 'blocked', addedAt: serverTimestamp() }, { merge: true });
     // Remove from the blocked person's list so we become invisible
     await deleteDoc(doc(db, `users/${friendUid}/friends/${myUid}`)).catch(() => {});
     await invalidateLeaderboardCache(myUid);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${myUid}/friends/${friendUid}`);
  }
};

export const restrictFriend = async (friendUid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const myUid = auth.currentUser.uid;
  try {
     // One-sided restriction: friend can no longer read our dailyStats via Firestore rules
     await updateDoc(doc(db, `users/${myUid}/friends/${friendUid}`), { status: 'restricted' });
     await invalidateLeaderboardCache(myUid);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${myUid}/friends/${friendUid}`);
  }
};

export const unrestrictFriend = async (friendUid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const myUid = auth.currentUser.uid;
  try {
     await updateDoc(doc(db, `users/${myUid}/friends/${friendUid}`), { status: 'active' });
     await invalidateLeaderboardCache(myUid);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${myUid}/friends/${friendUid}`);
  }
};

export const unblockFriend = async (friendUid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const myUid = auth.currentUser.uid;
  try {
     const batch = writeBatch(db);
     batch.update(doc(db, `users/${myUid}/friends/${friendUid}`), { status: 'active' });
     // Restore my presence on their side as active
     batch.set(doc(db, `users/${friendUid}/friends/${myUid}`), { status: 'active', addedAt: serverTimestamp() }, { merge: true });
     await batch.commit();
     await invalidateLeaderboardCache(myUid);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${myUid}/friends/${friendUid}`);
  }
};

// =========================================================
// Daily Stats Sync & Fetch
// =========================================================
export const uploadDailySync = async (totalFocusTime: number, topSiteDomain: string = '', deepWorkMinutes: number = 0, friendCount: number = 0) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  
  const now = new Date();
  const dateUTC = now.toISOString().split('T')[0]; 
  const localDateStr = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split('T')[0];
  
  const uid = auth.currentUser.uid;
  const statId = `${uid}_${dateUTC}`;
  
  // Set expiration to 30 days
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 30);

  const statsRef = doc(db, 'dailyStats', statId);
  try {
    // Fetch preferences first to decide topSite
    const userRef = doc(db, 'users', uid);
    const userSnap = await getDoc(userRef);
    const shareTopSite = Boolean(userSnap.exists() && userSnap.data()?.sharingPreferences?.shareTopSite);

    const data: any = {
      uid,
      dateUTC,
      dateLocal: localDateStr,
      totalFocusTime: Math.min(totalFocusTime, 1440), // max daily minutes
      deepWorkMinutes: Math.min(deepWorkMinutes, 1440),
      friendCount,
      expiresAt
    };

    if (shareTopSite && topSiteDomain) {
      const isAdult = ADULT_DOMAINS.some(d => topSiteDomain.toLowerCase().includes(d));
      data.topSite = isAdult ? '[Hidden Area]' : topSiteDomain;
    } else {
      data.topSite = deleteField();
    }

    await setDoc(statsRef, data, { merge: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `dailyStats/${statId}`);
  }
};

export interface LeaderboardEntry {
  uid: string;
  displayName: string;
  photoURL: string;
  totalFocusTime: number;
  deepWorkMinutes?: number;
  friendCount?: number;
  topSite?: string;
  isMe: boolean;
  status: string;
}

export const getFriends = async (): Promise<{uid: string, status: string}[]> => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return [];
  const myUid = auth.currentUser.uid;
  try {
    const friendsRef = collection(db, `users/${myUid}/friends`);
    const q = query(friendsRef, where("status", "in", ["active", "restricted", "blocked"]));
    const snap = await getDocs(q);
    return snap.docs.map(doc => ({ uid: doc.id, status: doc.data().status }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${myUid}/friends`);
    return [];
  }
};

export const fetchLeaderboard = async (
  friends: {uid: string, status: string}[],
  allowWhenPrivate: boolean = false
): Promise<LeaderboardEntry[]> => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return [];
  const myUid = auth.currentUser.uid;

  if (typeof chrome !== 'undefined' && chrome.storage) {
     const cacheKey = 'leaderboardCache_' + myUid;
     const cached = await chrome.storage.local.get(cacheKey);
     const cacheVal = cached && cached[cacheKey] as any;
     if (cacheVal && cacheVal.timestamp > Date.now() - 5 * 60 * 1000) {
         return cacheVal.data;
     }
  }

  // Check if current user is public first
  const userRef = doc(db, 'users', myUid);
  const userSnap = await getDoc(userRef);
  const isPublic = userSnap.exists() && userSnap.data()?.sharingPreferences?.isPublic;

  if (!isPublic && !allowWhenPrivate) return [];
  
  const now = new Date();
  const dateUTC = now.toISOString().split('T')[0]; 
  
  const friendUids = friends.map(f => f.uid);
  const allUids = [myUid, ...friendUids];
  
  // Only fetch stats for active friends to save reads
  const activeFriendUids = friends.filter(f => f.status === 'active').map(f => f.uid);
  const statsUids = [myUid, ...activeFriendUids];
  
  const entries: LeaderboardEntry[] = [];
  
  try {
    const [statsSnaps, profileSnaps] = await Promise.all([
      Promise.all(statsUids.map(uid => getDoc(doc(db, 'dailyStats', `${uid}_${dateUTC}`)).catch(() => null))),
      Promise.all(allUids.map(uid => getDoc(doc(db, 'users', uid)).catch(() => null))),
    ]);

    const profilesMap = new Map<string, {name: string, photo: string}>();
    profileSnaps.forEach(snap => {
      if (snap && snap.exists()) {
        profilesMap.set(snap.id, {
          name: snap.data().displayName || 'Anonymous',
          photo: snap.data().photoURL || ''
        });
      }
    });

    const statsMap = new Map<string, any>();
    statsSnaps.forEach(snap => {
      if (snap && snap.exists()) {
        const data = snap.data();
        if (data?.uid) statsMap.set(data.uid, data);
      }
    });

    allUids.forEach(uid => {
      const p = profilesMap.get(uid);
      const s = statsMap.get(uid);
      const fStatus = uid === myUid ? 'active' : (friends.find(f => f.uid === uid)?.status || 'active');
      const isRestricted = fStatus === 'restricted';
      
      if (p) {
        entries.push({
          uid,
          displayName: p.name,
          photoURL: p.photo,
          totalFocusTime: (!isRestricted && s) ? s.totalFocusTime : 0,
          deepWorkMinutes: (!isRestricted && s) ? s.deepWorkMinutes : 0,
          friendCount: (!isRestricted && s) ? s.friendCount : 0,
          topSite: (!isRestricted && s) ? s.topSite : undefined,
          isMe: uid === myUid,
          status: fStatus
        });
      }
    });

    const sortedEntries = entries.sort((a, b) => b.totalFocusTime - a.totalFocusTime);
    
    if (typeof chrome !== 'undefined' && chrome.storage) {
        chrome.storage.local.set({ ['leaderboardCache_' + myUid]: { data: sortedEntries, timestamp: Date.now() } });
    }

    return sortedEntries;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'dailyStats');
    return [];
  }
};

