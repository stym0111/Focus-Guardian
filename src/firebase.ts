import { initializeApp } from 'firebase/app';
import { 
  initializeAuth, 
  indexedDBLocalPersistence, 
  browserLocalPersistence, 
  signInWithCredential, 
  signInAnonymously, 
  GoogleAuthProvider, 
  User 
} from 'firebase/auth';
import { 
  getFirestore, 
  doc, 
  getDoc, 
  setDoc, 
  updateDoc,
  collection,
  serverTimestamp,
  getDocs,
  query,
  where,
  runTransaction,
  writeBatch,
  addDoc,
  increment,
  limit,
  deleteField
} from 'firebase/firestore';
import { ADULT_DOMAINS, IS_EXTENSION } from './constants';
import firebaseConfig from '../firebase-applet-config.json';

export const FIREBASE_ENABLED = true;

export const app = initializeApp(firebaseConfig);
export const auth = initializeAuth(app, {
  persistence: IS_EXTENSION ? indexedDBLocalPersistence : browserLocalPersistence
});
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId || '(default)');

export const signIn = () => {
  if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.identity) {
    return new Promise((resolve, reject) => {
      chrome.identity.getAuthToken({ interactive: true }, async function(token: any) {
        if (chrome.runtime.lastError || !token) {
          console.error("Auth Token Error:", chrome.runtime.lastError);
          reject(chrome.runtime.lastError || new Error("Failed to get auth token"));
          return;
        }
        try {
          // Use the access token to authenticate with Firebase
          const credential = GoogleAuthProvider.credential(null, token as string);
          const result = await signInWithCredential(auth, credential);
          resolve(result);
        } catch (err) {
          console.error("Firebase Auth Error:", err);
          // Expired or revoked cached tokens trigger credential failures.
          // Immediately remove the bad token from Chrome's cache to prevent lockouts.
          if (typeof chrome !== 'undefined' && chrome.identity && chrome.identity.removeCachedAuthToken) {
            chrome.identity.removeCachedAuthToken({ token: token as string }, () => {
              if (chrome.runtime.lastError) {
                console.error("Error clearing cached token:", chrome.runtime.lastError);
              } else {
                console.log("Stale cached OAuth token cleared successfully.");
              }
            });
          }
          reject(err);
        }
      });
    });
  } else {
    // Web context fallback for development/preview on AI Studio
    return signInAnonymously(auth);
  }
};

export const signOut = async () => {
  if (IS_EXTENSION && typeof chrome !== 'undefined' && chrome.identity) {
    return new Promise<void>((resolve, reject) => {
      chrome.identity.getAuthToken({ interactive: false }, async function(token: any) {
        try {
          if (token) {
            await new Promise<void>(res => chrome.runtime.sendMessage({ type: 'REVOKE_TOKEN', token: token as string }, () => res()));
            await new Promise<void>(res => chrome.identity.removeCachedAuthToken({ token: token as string }, () => res()));
          }
        } catch(e) {
          console.error("Error revoking token", e);
        }
        try {
          await auth.signOut();
          resolve();
        } catch(e) {
          reject(e);
        }
      });
    });
  } else {
    return auth.signOut();
  }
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
    email: string | null | undefined;
  }
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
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
  const userRef = doc(db, 'users', auth.currentUser.uid);
  try {
    let namePart = (auth.currentUser.displayName || 'USER').replace(/[^a-zA-Z]/g, '').substring(0, 5).toUpperCase();
    if (!namePart) namePart = 'USER';
    const randomPart = Math.random().toString(36).substring(2, 6).toUpperCase();
    const inviteCode = `${namePart}_${randomPart}`;
    const inviteCodeExpiresAt = Date.now() + durationInMs;
    
    await updateDoc(userRef, { inviteCode, inviteCodeExpiresAt });
    return { inviteCode, inviteCodeExpiresAt };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${auth.currentUser.uid}`);
    return null;
  }
};

export const revokeInviteCode = async () => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const userRef = doc(db, 'users', auth.currentUser.uid);
  try {
    await updateDoc(userRef, { inviteCode: deleteField(), inviteCodeExpiresAt: deleteField() });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${auth.currentUser.uid}`);
  }
};

export const getUserProfile = async (uid: string) => {
  if (!FIREBASE_ENABLED) return null;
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
  if (!FIREBASE_ENABLED) return null;
  try {
    const q = query(collection(db, 'users'), where('inviteCode', '==', inviteCode), limit(1));
    const querySnapshot = await getDocs(q);
    if (!querySnapshot.empty) {
      const doc = querySnapshot.docs[0];
      const data = doc.data();
      if (data.inviteCodeExpiresAt && Date.now() > data.inviteCodeExpiresAt) {
        return null; // Expired
      }
      return { ...data, uid: doc.id };
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/inviteCode/${inviteCode}`);
    return null;
  }
};

export const updateSharingPreferences = async (shareTopSite: boolean, isPublic: boolean) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const userRef = doc(db, 'users', auth.currentUser.uid);
  try {
    await updateDoc(userRef, {
      sharingPreferences: { shareTopSite, isPublic }
    });
  } catch(error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${auth.currentUser.uid}`);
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
    const limit = isPremiumVal ? 150 : 10;
    if (!isAlreadyAdded && snap.size >= limit) {
      throw new Error(`Friend limit of ${limit} reached.`);
    }

    await runTransaction(db, async (transaction) => {
      const myFriendRef = doc(db, `users/${myUid}/friends/${friendUid}`);
      const theirFriendRef = doc(db, `users/${friendUid}/friends/${myUid}`);

      const myFriendSnap = await transaction.get(myFriendRef);
      const theirFriendSnap = await transaction.get(theirFriendRef);
      if (theirFriendSnap.exists() && theirFriendSnap.data()?.status === 'blocked') {
        throw new Error("You cannot add this user.");
      }

      transaction.set(myFriendRef, { status: 'active', addedAt: serverTimestamp() }, { merge: true });
      transaction.set(theirFriendRef, { status: 'active', addedAt: serverTimestamp() }, { merge: true });
    });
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
     const batch = writeBatch(db);
     batch.delete(doc(db, `users/${myUid}/friends/${friendUid}`));
     batch.delete(doc(db, `users/${friendUid}/friends/${myUid}`));
     await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${myUid}/friends/${friendUid}`);
  }
};

export const blockFriend = async (friendUid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const myUid = auth.currentUser.uid;
  try {
     const batch = writeBatch(db);
     batch.update(doc(db, `users/${myUid}/friends/${friendUid}`), { status: 'blocked' });
     // remove from friend list of the blocked person so we become invisible
     batch.delete(doc(db, `users/${friendUid}/friends/${myUid}`));
     await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${myUid}/friends/${friendUid}`);
  }
};

export const restrictFriend = async (friendUid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const myUid = auth.currentUser.uid;
  try {
     const batch = writeBatch(db);
     batch.update(doc(db, `users/${myUid}/friends/${friendUid}`), { status: 'restricted' });
     // restrict their access to us as well
     batch.update(doc(db, `users/${friendUid}/friends/${myUid}`), { status: 'restricted' });
     await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${myUid}/friends/${friendUid}`);
  }
};

export const unrestrictFriend = async (friendUid: string) => {
  if (!FIREBASE_ENABLED || !auth.currentUser) return;
  const myUid = auth.currentUser.uid;
  try {
     const batch = writeBatch(db);
     batch.update(doc(db, `users/${myUid}/friends/${friendUid}`), { status: 'active' });
     batch.update(doc(db, `users/${friendUid}/friends/${myUid}`), { status: 'active' });
     await batch.commit();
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
    const data: any = {
      uid,
      dateUTC,
      dateLocal: localDateStr,
      totalFocusTime: Math.min(totalFocusTime, 1440), // max daily minutes
      deepWorkMinutes: Math.min(deepWorkMinutes, 1440),
      friendCount,
      expiresAt
    };
    
    // Fetch preferences first to decide topSite
    const userRef = doc(db, 'users', uid);
    const userSnap = await getDoc(userRef);
    if (userSnap.exists() && userSnap.data()?.sharingPreferences?.shareTopSite) {
      if (topSiteDomain) {
        // filter out adult domains for public sharing
        const isAdult = ADULT_DOMAINS.some(d => topSiteDomain.toLowerCase().includes(d));
        data.topSite = isAdult ? '[Hidden Area]' : topSiteDomain;
      }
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

export const fetchLeaderboard = async (friends: {uid: string, status: string}[]): Promise<LeaderboardEntry[]> => {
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

  if (!isPublic) return [];
  
  const now = new Date();
  const dateUTC = now.toISOString().split('T')[0]; 
  
  const friendUids = friends.map(f => f.uid);
  const allUids = [myUid, ...friendUids];
  
  // Only fetch stats for active friends to save reads
  const activeFriendUids = friends.filter(f => f.status === 'active').map(f => f.uid);
  const statsUids = [myUid, ...activeFriendUids];
  
  const entries: LeaderboardEntry[] = [];
  
  try {
    // Chunk UIDs into batches of 10 maximum due to Firestore `in` limitation
    const statsBatches = [];
    for (let i = 0; i < statsUids.length; i += 10) {
      statsBatches.push(statsUids.slice(i, i + 10));
    }
    
    const statsPromises = statsBatches.map(batchUids => {
      const q = query(
        collection(db, 'dailyStats'),
        where('dateUTC', '==', dateUTC),
        where('uid', 'in', batchUids)
      );
      return getDocs(q);
    });

    const profileBatches = [];
    for (let i = 0; i < allUids.length; i += 10) {
      profileBatches.push(allUids.slice(i, i + 10));
    }

    const profilesPromises = profileBatches.map(batchUids => {
      const q = query(
        collection(db, 'users'),
        where('__name__', 'in', batchUids)
      );
      return getDocs(q);
    });

    const [statsResults, profilesResults] = await Promise.all([
      Promise.all(statsPromises),
      Promise.all(profilesPromises)
    ]);

    // Map profiles
    const profilesMap = new Map<string, {name: string, photo: string}>();
    profilesResults.forEach(snap => {
      snap.docs.forEach(doc => {
        profilesMap.set(doc.id, {
          name: doc.data().displayName || 'Anonymous',
          photo: doc.data().photoURL || ''
        });
      });
    });

    // Match stats to profiles
    const rawStats: any[] = [];
    statsResults.forEach(snap => {
      snap.docs.forEach(doc => {
        rawStats.push(doc.data());
      });
    });

    allUids.forEach(uid => {
      const p = profilesMap.get(uid);
      const s = rawStats.find(r => r.uid === uid);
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

    // Sort descending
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

