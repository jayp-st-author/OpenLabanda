/** The parts of the Firebase library that are used. Only `client.ts` loads this, and only where an online studio is set up. */
export { initializeApp } from 'firebase/app';
export {
  browserLocalPersistence, browserPopupRedirectResolver, connectAuthEmulator, createUserWithEmailAndPassword, EmailAuthProvider, GoogleAuthProvider, initializeAuth, onAuthStateChanged,
  reauthenticateWithCredential, reauthenticateWithPopup, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut,
} from 'firebase/auth';
export { getDatabase, goOffline, goOnline, limitToLast, onDisconnect, onValue, orderByChild, orderByKey, query, ref, remove, serverTimestamp, startAt, update } from 'firebase/database';
