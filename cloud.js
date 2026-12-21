// Firebase: Google sign-in and the `spots` collection in Firestore.
// Loaded as an ES module from Google's CDN (no build step). It only talks to Firebase and
// exposes `window.cloud`; the gallery/Explore UI lives in spots.js. If this file or the CDN
// fails to load, the app keeps working with spots in localStorage only.
//
// Firestore: one collection `spots/{id}`:
//   ownerUid, ownerName, name, formula, zoom (number), centerX, centerY (decimal strings,
//   up to ~100 digits, so deep spots keep their precision), iteration, detail (the Detail
//   slider's multiplier, 0.5–8; missing on older spots), palette,
//   public (bool), createdAt, updatedAt (server time).
//   thumb: URL of a small picture on Cloudinary (set when the spot is first published).
// Rules: firestore.rules. Indexes: firestore.indexes.json (Explore's queries need two).
import { firebaseConfig, cloudinaryConfig } from './firebase-config.js?v=56';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, signOut,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, collection, doc, query, where, orderBy, limit, startAfter,
  getDoc, getDocs, addDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const spotsCol = collection(db, 'spots');
const FIELDS = ['name', 'formula', 'zoom', 'centerX', 'centerY', 'iteration', 'detail', 'palette', 'thumb'];

function fromDoc(d) {
  const x = d.data();
  return {
    id: d.id,
    ownerUid: x.ownerUid, ownerName: x.ownerName || 'someone',
    name: x.name, formula: x.formula, zoom: x.zoom, detail: x.detail,
    centerX: x.centerX, centerY: x.centerY, iteration: x.iteration, palette: x.palette,
    public: !!x.public,
    thumb: x.thumb || null,
    createdAt: x.createdAt?.toMillis?.() ?? Date.now(),
  };
}

// Only the fields the rules allow, in the types they expect.
function clean(spot) {
  const out = {};
  for (const k of FIELDS) if (spot[k] !== undefined && spot[k] !== null) out[k] = spot[k];
  out.name = String(out.name || 'Unnamed').slice(0, 60);
  out.centerX = String(out.centerX);
  out.centerY = String(out.centerY);
  out.zoom = Number(out.zoom);
  out.iteration = Math.max(1, Math.round(Number(out.iteration) || 200));
  if (out.palette) out.palette = String(out.palette).slice(0, 20);
  if (out.detail !== undefined) {
    const d = Number(out.detail);
    if (d > 0) out.detail = Math.min(8, Math.max(0.5, d)); else delete out.detail;
  }
  if (!(typeof out.thumb === 'string' && out.thumb.startsWith('https://res.cloudinary.com/'))) delete out.thumb;
  return out;
}

function me() {
  const u = auth.currentUser;
  if (!u) throw new Error('Not signed in');
  return u;
}

function newDocData(spot, u) {
  return {
    ...clean(spot),
    ownerUid: u.uid,
    ownerName: (u.displayName || 'someone').slice(0, 80),
    public: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

const cloud = {
  user: null,

  async signIn() {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await signInWithPopup(auth, provider);
    } catch (e) {
      // Popups blocked (some phones / in-app browsers): go through a redirect instead.
      if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
        await signInWithRedirect(auth, provider);
      } else if (e.code === 'auth/popup-closed-by-user') {
        // Also what a lost hand-back looks like, so say something instead of nothing.
        throw Object.assign(new Error('The sign-in window closed before it finished'), { code: e.code, quiet: true });
      } else if (e.code !== 'auth/cancelled-popup-request') {
        throw e;
      }
    }
  },

  signOut() { return signOut(auth); },

  // The signed-in user's spots, oldest first.
  async listMine() {
    const u = me();
    const snap = await getDocs(query(spotsCol, where('ownerUid', '==', u.uid)));
    return snap.docs.map(fromDoc).sort((a, b) => a.createdAt - b.createdAt);
  },

  async add(spot) {
    const u = me();
    const ref = await addDoc(spotsCol, newDocData(spot, u));
    return ref.id;
  },

  // Several spots in batches of 400 (Firestore allows 500 writes per batch). Returns the ids.
  async addMany(spots) {
    const u = me();
    const ids = [];
    for (let i = 0; i < spots.length; i += 400) {
      const batch = writeBatch(db);
      for (const s of spots.slice(i, i + 400)) {
        const ref = doc(spotsCol);
        batch.set(ref, newDocData(s, u));
        ids.push(ref.id);
      }
      await batch.commit();
    }
    return ids;
  },

  // fields: any of the spot fields (name, formula, zoom, centerX, centerY, iteration, detail,
  // palette, thumb) and public. Only the ones given change.
  update(id, fields) {
    me();
    const c = clean({ name: 'x', centerX: '0', centerY: '0', zoom: 1, iteration: 1, ...fields });
    const f = { updatedAt: serverTimestamp() };
    for (const k of FIELDS) if (k in fields && k in c) f[k] = c[k];
    if ('public' in fields) f.public = !!fields.public;
    return updateDoc(doc(spotsCol, id), f);
  },

  // One spot by id (a public one, or one of your own); null if missing or not allowed.
  async getSpot(id) {
    try {
      const d = await getDoc(doc(spotsCol, String(id)));
      return d.exists() ? fromDoc(d) : null;
    } catch (e) {
      if (e.code === 'permission-denied') return null;
      throw e;
    }
  },

  // Upload a picture (Blob) to Cloudinary through the unsigned preset; returns its https URL.
  async uploadThumb(blob) {
    me();
    const form = new FormData();
    form.append('file', blob, 'thumb.jpg');
    form.append('upload_preset', cloudinaryConfig.uploadPreset);
    const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudinaryConfig.cloudName}/image/upload`,
      { method: 'POST', body: form });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.secure_url) {
      const err = new Error(out.error?.message || `upload failed (${res.status})`);
      err.code = 'cloudinary/' + res.status;
      throw err;
    }
    return out.secure_url;
  },

  remove(id) { me(); return deleteDoc(doc(spotsCol, id)); },

  // Published spots, newest first, a page at a time. Pass the returned cursor for the next page.
  async listPublic({ formula = '', after = null, pageSize = 30 } = {}) {
    const parts = [where('public', '==', true)];
    if (formula) parts.push(where('formula', '==', formula));
    parts.push(orderBy('createdAt', 'desc'));
    if (after) parts.push(startAfter(after));
    parts.push(limit(pageSize));
    const snap = await getDocs(query(spotsCol, ...parts));
    return {
      items: snap.docs.map(fromDoc),
      cursor: snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null,
    };
  },
};

window.cloud = cloud;
getRedirectResult(auth).catch(e => window.dispatchEvent(new CustomEvent('cloud:error', { detail: e })));
onAuthStateChanged(auth, u => {
  cloud.user = u ? { uid: u.uid, name: u.displayName || u.email || 'You', photo: u.photoURL } : null;
  window.dispatchEvent(new CustomEvent('cloud:user', { detail: cloud.user }));
});
window.dispatchEvent(new CustomEvent('cloud:ready'));
