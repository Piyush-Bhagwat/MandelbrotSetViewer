// The user's spots, sign-in, pictures and the Gallery window.
// Signed out: spots live in localStorage ('mySpots', see data.js). Signed in: in Firestore
// (cloud.js, `window.cloud`), and on every sign-in any local spot not yet uploaded to that
// account is copied there once. `locations` (data.js) = built-ins + the current user's spots;
// drawNames reads it. Every spot has a `key`: 'b:<i>' built-in, 'l:<i>' local, 'c:<id>' cloud.
//
// Gallery window (`#galleryModal`): three tabs of picture cards: My spots (with Publish,
// Rename, Delete), Featured (the built-ins) and Explore (published spots of everyone, from
// Firestore, 30 at a time), plus a formula filter. Clicking a card flies there.
//
// Pictures (`thumb`): made when a spot is saved (if the view stays there until it is sharp)
// or, failing that, when it is first published. Cloud spots: 640 × 360 JPEG on Cloudinary
// (https URL). Local spots: 320 × 180 JPEG data URL in localStorage, uploaded on sign-in.
// Built-ins: static files thumbs/[<formula>-]<slug>.jpg (formula prefix unless Mandelbrot; 480 × 270, rendered once in the app; see progress.md).

let localSpots = readLocalSpots();  // on this device
let cloudSpots = [];                // signed-in user's, from Firestore
let cloudUser = null;               // {uid, name, photo} or null
let cloudState = 'connecting';      // 'connecting' | 'ready' | 'unavailable'

BUILTIN_SPOTS.forEach((s, i) => {
  s.key = 'b:' + i; s.source = 'builtin';
  s.thumb = 'thumbs/' + (s.formula && s.formula !== 'mandelbrot' ? s.formula + '-' : '') + spotSlug(s.name) + '.jpg';
});

function spotSlug(name) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'spot';
}

function mySpots() { return cloudUser ? cloudSpots : localSpots; }

function rebuildLocations() {
  localSpots.forEach((s, i) => { s.key = 'l:' + i; s.source = 'local'; });
  cloudSpots.forEach(s => { s.key = 'c:' + s.id; s.source = 'cloud'; });
  locations = [...BUILTIN_SPOTS, ...mySpots()];
  if (typeof requestFrame === 'function') requestFrame(); // names on screen
  refreshGallery();
}

function writeLocalSpots() {
  const plain = localSpots.map(({ key, source, ...s }) => s);
  try {
    localStorage.setItem('mySpots', JSON.stringify(plain));
  } catch (e) {
    // Storage full (pictures): keep the spots, drop the oldest pictures.
    for (const s of plain) {
      if (!s.thumb) continue;
      delete s.thumb;
      try { localStorage.setItem('mySpots', JSON.stringify(plain)); return; } catch (e2) { /* go on */ }
    }
    toast('This browser has no room left to save spots', 3500);
  }
}

function cloudFail(what, e) {
  console.error(what, e);
  const code = e && e.code ? ` (${e.code.replace(/^.*\//, '')})` : '';
  toast(`${what} failed${code}`, 3500);
}

// ─── Saving, renaming, deleting, publishing ──────────────────────────────────
async function saveLocation() {
  const name = (prompt('Name this spot:') || '').trim().slice(0, 60);
  if (!name) return;
  const spot = { ...getLocation(), name, formula: currentFormula, palette: currentColor };
  if (cloudUser) {
    try {
      spot.id = await window.cloud.add(spot);
      spot.public = false;
      spot.createdAt = Date.now();
      cloudSpots.push(spot);
    } catch (e) { return cloudFail('Saving', e); }
  } else {
    spot.createdAt = Date.now();
    localSpots.push(spot);
    writeLocalSpots();
  }
  rebuildLocations();
  toast(cloudUser ? `Saved “${name}” to your account` : `Saved “${name}” on this device`);
  // The picture: only if the view stays here until it is sharp (no flying back).
  try {
    await attachPicture(spot, false);
  } catch (e) {
    console.info('No picture for this spot yet:', e.message);
  }
}

// Make a spot's picture and store it with the spot. fly: go there first if needed.
async function attachPicture(s, fly) {
  const canvas = await renderSpotPicture(s, fly);
  if (s.source === 'cloud') {
    const blob = await canvasBlob(canvas);
    const url = await window.cloud.uploadThumb(blob);
    await window.cloud.update(s.id, { thumb: url });
    s.thumb = url;
  } else if (s.source === 'local' && localSpots.includes(s)) {
    s.thumb = smallDataUrl(canvas);
    writeLocalSpots();
  }
  refreshGallery();
  return s.thumb;
}

async function renameSpot(s) {
  if (!s || s.source === 'builtin') return;
  const name = (prompt('New name:', s.name) || '').trim().slice(0, 60);
  if (!name || name === s.name) return;
  if (s.source === 'cloud') {
    try { await window.cloud.update(s.id, { name }); } catch (e) { return cloudFail('Renaming', e); }
  }
  s.name = name;
  if (s.source === 'local') writeLocalSpots();
  rebuildLocations();
}

async function deleteSpot(s) {
  if (!s || s.source === 'builtin') return;
  const where = s.source === 'cloud' ? (s.public ? 'your account and from Explore' : 'your account') : 'this device';
  if (!confirm(`Delete “${s.name}” from ${where}? This can't be undone.`)) return;
  if (s.source === 'cloud') {
    try { await window.cloud.remove(s.id); } catch (e) { return cloudFail('Deleting', e); }
    cloudSpots = cloudSpots.filter(x => x !== s);
  } else {
    localSpots = localSpots.filter(x => x !== s);
    writeLocalSpots();
  }
  rebuildLocations();
  toast(`Deleted “${s.name}”`);
}

let busySpot = null; // the spot being published, re-pictured or replaced

async function togglePublish(s) {
  if (!s || s.source !== 'cloud' || busySpot) return;
  const pub = !s.public;
  busySpot = s;
  refreshGallery();
  try {
    // A published spot needs a picture: make one now if saving didn't (flies there).
    if (pub && !s.thumb) {
      closeGallery();
      toast('Making a picture for Explore…', 2500);
      try {
        await attachPicture(s, true);
      } catch (e) {
        console.warn('Picture', e);
        toast(`No picture (${e.message}); publishing without one`, 3500);
      }
    }
    await window.cloud.update(s.id, { public: pub });
    s.public = pub;
    if (pubList.loaded) pubList.loaded = false; // the Explore tab reloads next time
    toast(pub ? `“${s.name}” is now in Explore` : `“${s.name}” removed from Explore`);
  } catch (e) {
    cloudFail(pub ? 'Publishing' : 'Unpublishing', e);
  } finally {
    busySpot = null;
    refreshGallery();
  }
}

// Retake the picture (e.g. after changing palette or Detail): fly there, render, store.
// The old Cloudinary picture stays in the account (deleting needs the API secret).
async function retakePicture(s) {
  if (!s || s.source === 'builtin' || busySpot) return;
  busySpot = s;
  closeGallery();
  toast('Taking a new picture…', 2500);
  try {
    await attachPicture(s, true);
    toast(`New picture for “${s.name}”`);
  } catch (e) {
    cloudFail('The picture', e);
  } finally {
    busySpot = null;
    refreshGallery();
  }
}

// Move a spot to the current view (formula, place, zoom, Detail, colours) and retake its picture.
async function replaceSpot(s) {
  if (!s || s.source === 'builtin' || busySpot) return;
  const extra = s.public ? ' It is published, so Explore changes too.' : '';
  if (!confirm(`Replace “${s.name}” with the current view?${extra}`)) return;
  const fields = { ...getLocation(), formula: currentFormula, palette: currentColor };
  busySpot = s;
  refreshGallery();
  try {
    if (s.source === 'cloud') await window.cloud.update(s.id, fields);
    Object.assign(s, fields);
    locPoints.delete(s);                       // app.js caches parsed coordinates per spot
    if (s.source === 'local') {
      delete s.thumb;
      writeLocalSpots();
    }
    rebuildLocations();
    toast(`“${s.name}” now points here`);
    try {
      await attachPicture(s, false);
    } catch (e) {
      toast('The picture is still the old one: use ⋯ → Retake picture', 3500);
    }
  } catch (e) {
    cloudFail('Replacing', e);
  } finally {
    busySpot = null;
    refreshGallery();
  }
}

// Link for a spot: published spots get #spot=<id> (opens with its name and author for
// anyone); the rest a plain view link with formula, place, zoom, Detail and colours.
function spotLink(s) {
  const base = location.origin + location.pathname;
  if (s.id && (s.public || s.source === undefined)) return base + '#spot=' + encodeURIComponent(s.id);
  const z = Number(s.zoom).toPrecision(6).replace('e+', 'e');
  let h = `f=${s.formula || 'mandelbrot'}&z=${z}&x=${s.centerX}&y=${s.centerY}`;
  const d = iterFactorFor(s);
  if (Math.abs(d - 1) > 0.01) h += `&d=${d.toFixed(2)}`;
  if (s.palette && PALETTES[s.palette]) h += `&p=${s.palette}`;
  return base + '#' + h;
}

function copySpotLink(s) {
  const privateCloud = s.source === 'cloud' && !s.public;
  copyText(spotLink(s), privateCloud ? 'Link to this view copied (the spot itself is private)' : 'Link copied');
}

// Open a #spot=<id> link: wait for Firebase, read the spot, fly there in its colours.
async function openSpotLink(id) {
  if (!window.cloud) {
    if (cloudState === 'connecting') {
      window.addEventListener('cloud:ready', () => openSpotLink(id), { once: true });
    } else {
      toast('Could not open the spot: no connection to Firebase', 3500);
    }
    return;
  }
  try {
    const s = await window.cloud.getSpot(id);
    if (!s) return toast('That spot is private or was deleted', 3500);
    flyToSpot(s, true);
    toast(`“${s.name}” by ${s.ownerName}`, 3000);
  } catch (e) {
    cloudFail('Opening the spot', e);
  }
}

// ─── Pictures ────────────────────────────────────────────────────────────────
const THUMB_W = 640, THUMB_H = 360;

// Wait until the view is sharp at spot s, then render it 640 × 360 with 2 × 2 smoothing in
// the current palette (the spot's width, 4 / zoom, across the picture). fly: fly there first
// if the view isn't there; otherwise give up as soon as the view leaves the spot.
async function renderSpotPicture(s, fly) {
  if (fly && !(s.formula === currentFormula && atSpot(s))) flyToSpot(s);
  const t0 = performance.now();
  await new Promise((resolve, reject) => {
    const check = () => {
      if (!fly && !(s.formula === currentFormula && atSpot(s)) && !flight) return reject(new Error('the view moved away'));
      if (viewSettled() && performance.now() - t0 > 300) return resolve();
      if (performance.now() - t0 > 60000) return reject(new Error('the view took too long to render'));
      requestFrame();
      setTimeout(check, 100);
    };
    check();
  });
  return screenPicture();
}

// The picture is a copy of the screen (the view is sharp there): no extra GPU work, so it can't
// overload the GPU like a separate render could, and it shows exactly what was on screen (stars,
// Dream style, colours). Centre crop to 16:9; the overlay (names, orbit) is a separate canvas.
function screenPicture() {
  renderer.draw(view);                       // drawn now, so the canvas still holds it below
  const src = renderer.gl.canvas, sw = src.width, sh = src.height;
  let cw = sw, ch = Math.round(sw * THUMB_H / THUMB_W);
  if (ch > sh) { ch = sh; cw = Math.round(sh * THUMB_W / THUMB_H); }
  const c = document.createElement('canvas');
  c.width = THUMB_W; c.height = THUMB_H;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, THUMB_W, THUMB_H);
  return c;
}

async function canvasBlob(canvas) {
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
  if (!blob) throw new Error('could not encode the picture');
  return blob;
}

function smallDataUrl(canvas) {
  const c = document.createElement('canvas');
  c.width = THUMB_W / 2; c.height = THUMB_H / 2;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}

// Is the view at the spot (same zoom within 5 %, centre within 2 % of the view width)?
function atSpot(s) {
  if (Math.abs(Math.log(view.zoom / s.zoom)) > 0.05) return false;
  const w = 4 / view.zoom;
  try {
    const p = locPoint(s);
    return Math.abs(fxNum(p.cx - view.cx)) < 0.02 * w && Math.abs(fxNum(p.cy - view.cy)) < 0.02 * w;
  } catch (e) { return false; }
}

// Picture URL for a card. Cloudinary delivers a resized copy when the transformation is put
// after /upload/; data URLs and the static built-in files are used as they are.
function thumbUrl(url, w, h) {
  if (!url) return '';
  if (url.startsWith('https://res.cloudinary.com/')) {
    return url.replace('/image/upload/', `/image/upload/c_fill,w_${w},h_${h},f_auto,q_auto/`);
  }
  return url;
}

// ─── Account ─────────────────────────────────────────────────────────────────
function renderAccount() {
  const el = document.getElementById('account');
  if (!el) return;
  el.innerHTML = '';
  if (cloudUser) {
    if (cloudUser.photo) {
      const img = document.createElement('img');
      img.className = 'avatar';
      img.src = cloudUser.photo;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      el.appendChild(img);
    }
    const name = document.createElement('span');
    name.className = 'account-name';
    name.textContent = cloudUser.name;
    el.appendChild(name);
    const out = document.createElement('button');
    out.className = 'link-btn';
    out.textContent = 'sign out';
    out.onclick = () => window.cloud.signOut();
    el.appendChild(out);
  } else {
    const btn = document.createElement('button');
    btn.className = 'btn signin-btn';
    btn.disabled = cloudState !== 'ready';
    btn.textContent = cloudState === 'ready' ? 'Sign in with Google'
      : cloudState === 'connecting' ? 'Connecting…' : 'Sign-in unavailable';
    btn.title = 'Keep your spots in your account and publish them to Explore';
    btn.onclick = signIn;
    el.appendChild(btn);
  }
}

async function signIn() {
  if (!window.cloud) return;
  try {
    await window.cloud.signIn();
  } catch (e) {
    if (e.quiet) { console.warn('Sign-in', e); toast('Sign-in window closed before it finished. Try again?', 4000); }
    else cloudFail('Sign-in', e);
  }
}

// Copy local spots that this account hasn't received yet (once per spot per account).
// Their pictures (data URLs) are uploaded to Cloudinary on the way; a failed one is dropped.
async function migrateLocalSpots(uid) {
  const flagKey = 'pushed:' + uid;
  const sig = s => [s.formula || 'mandelbrot', s.centerX, s.centerY, s.zoom, s.name].join('|');
  const done = new Set(JSON.parse(localStorage.getItem(flagKey) || '[]'));
  const todo = localSpots.filter(l => !done.has(sig(l)) && !cloudSpots.some(c => sameSpot(c, l)));
  if (todo.length) {
    const spots = [];
    for (const { key, source, ...s } of todo) {
      const out = { ...s, formula: s.formula || 'mandelbrot' };
      delete out.thumb;
      if (s.thumb && s.thumb.startsWith('data:')) {
        try { out.thumb = await window.cloud.uploadThumb(await (await fetch(s.thumb)).blob()); } catch (e) { /* no picture */ }
      }
      spots.push(out);
    }
    const ids = await window.cloud.addMany(spots);
    spots.forEach((s, i) => cloudSpots.push({ ...s, id: ids[i], public: false, createdAt: s.createdAt || Date.now() }));
    toast(`Moved ${todo.length} spot${todo.length > 1 ? 's' : ''} from this device to your account`, 3500);
  }
  localSpots.forEach(l => done.add(sig(l)));
  localStorage.setItem(flagKey, JSON.stringify([...done]));
}

async function onCloudUser(user) {
  const was = cloudUser && cloudUser.uid;
  cloudUser = user;
  renderAccount();
  if (!user) {
    cloudSpots = [];
    if (was) toast('Signed out: showing the spots saved on this device');
  } else if (user.uid !== was) {
    try {
      cloudSpots = await window.cloud.listMine();
      await migrateLocalSpots(user.uid);
    } catch (e) { cloudFail('Loading your spots', e); }
  }
  pubList.loaded = false; // "you" labels change
  rebuildLocations();
}

window.addEventListener('cloud:ready', () => { cloudState = 'ready'; renderAccount(); refreshGallery(); });
window.addEventListener('cloud:user', e => onCloudUser(e.detail));
window.addEventListener('cloud:error', e => cloudFail('Sign-in', e.detail));
setTimeout(() => {
  if (cloudState === 'connecting') { cloudState = 'unavailable'; renderAccount(); refreshGallery(); }
}, 10000);

// ─── Gallery window ──────────────────────────────────────────────────────────
const galleryState = { tab: null, formula: '', colours: localStorage.getItem('spotColours') !== '0' };

function setSpotColours(on) {
  galleryState.colours = !!on;
  localStorage.setItem('spotColours', on ? '1' : '0');
}
const pubList = { items: [], cursor: null, loading: false, loaded: false, error: '', formula: null };

function galleryEl(id) { return document.getElementById(id); }
function galleryIsOpen() { return galleryEl('galleryModal').classList.contains('show'); }

function openGallery(tab) {
  galleryState.tab = tab || galleryState.tab || (mySpots().length ? 'mine' : 'featured');
  galleryEl('galleryModal').classList.add('show');
  galleryEl('spotColours').checked = galleryState.colours;
  refreshGallery();
}

function closeGallery() {
  closeSpotMenu();
  galleryEl('galleryModal').classList.remove('show');
}

// The ⋯ menu on a card. Returns true if one was open.
function closeSpotMenu() {
  const open = document.querySelectorAll('.spot-menu:not([hidden])');
  open.forEach(m => { m.hidden = true; });
  return open.length > 0;
}
document.addEventListener('click', e => { if (!e.target.closest('.spot-menu, .spot-more')) closeSpotMenu(); });

function setGalleryTab(tab) {
  galleryState.tab = tab;
  document.querySelector('#galleryModal .modal-content').scrollTop = 0;
  refreshGallery();
}

function setGalleryFormula(f) {
  galleryState.formula = f;
  refreshGallery();
}

function formulaLabel(f) {
  const o = document.querySelector(`#formulaSelect option[value="${f}"]`);
  return o ? o.textContent : f;
}

function fitsFilter(s) {
  return !galleryState.formula || (s.formula || 'mandelbrot') === galleryState.formula;
}

// Redraw the open window (cheap; does nothing while it is closed).
function refreshGallery() {
  const modal = galleryEl('galleryModal');
  if (!modal || !modal.classList.contains('show')) return;
  const tab = galleryState.tab;
  document.querySelectorAll('#galleryTabs .tab').forEach(b => {
    b.classList.toggle('on', b.dataset.tab === tab);
    b.setAttribute('aria-selected', b.dataset.tab === tab);
  });
  galleryEl('galleryMineCount').textContent = mySpots().length ? mySpots().length : '';
  const list = galleryEl('galleryList'), msg = galleryEl('galleryMsg'), more = galleryEl('galleryMore');
  const note = galleryEl('galleryNote');
  list.innerHTML = '';
  more.hidden = true;
  note.innerHTML = '';

  if (tab === 'mine') {
    const spots = mySpots().filter(fitsFilter).slice().reverse(); // newest first
    spots.forEach(s => list.appendChild(spotCard(s)));
    if (!cloudUser) {
      note.append('Saved on this device. ');
      if (cloudState === 'ready') {
        const b = document.createElement('button');
        b.className = 'link-btn';
        b.textContent = 'Sign in';
        b.onclick = signIn;
        note.append(b, ' to keep them in your account and publish them to Explore.');
      }
    }
    msg.textContent = spots.length ? ''
      : mySpots().length ? 'None of your spots use this formula.'
      : 'No saved spots yet. Find a place you like and press Save spot.';
  } else if (tab === 'featured') {
    BUILTIN_SPOTS.filter(fitsFilter).forEach(s => list.appendChild(spotCard(s)));
    msg.textContent = list.children.length ? '' : 'No featured spots for this formula yet.';
  } else {
    if (!pubList.loaded || pubList.formula !== galleryState.formula) loadExplore(true);
    pubList.items.forEach(s => list.appendChild(spotCard(s)));
    msg.textContent = pubList.loading ? 'Loading…' : pubList.error
      || (pubList.items.length ? '' : 'Nothing published yet. Save a spot, then press Publish on it in My spots.');
    more.hidden = pubList.loading || !pubList.cursor;
  }
}

async function loadExplore(fresh) {
  if (pubList.loading) return;
  if (fresh) { pubList.items = []; pubList.cursor = null; }
  pubList.formula = galleryState.formula;
  pubList.loaded = true;
  pubList.error = '';
  if (!window.cloud) {
    pubList.error = cloudState === 'connecting' ? 'Connecting…' : 'Explore needs a connection to Firebase.';
    if (cloudState === 'connecting') pubList.loaded = false; // retry on cloud:ready
    return;
  }
  pubList.loading = true;
  setTimeout(refreshGallery, 0);
  try {
    const { items, cursor } = await window.cloud.listPublic({ formula: pubList.formula, after: pubList.cursor });
    pubList.items.push(...items);
    pubList.cursor = cursor;
  } catch (e) {
    console.error('Explore', e);
    pubList.error = e.code === 'failed-precondition'
      ? 'The database index for this list is missing or still building (see the console for the link).'
      : `Couldn't load published spots (${e.code || e.message}).`;
  }
  pubList.loading = false;
  refreshGallery();
}

function spotCard(s) {
  const li = document.createElement('li');
  li.className = 'spot-card';
  const open = document.createElement('button');
  open.className = 'spot-open';
  open.title = 'Fly there';
  const pic = document.createElement('div');
  pic.className = 'spot-thumb';
  if (s.thumb) {
    const img = document.createElement('img');
    img.src = thumbUrl(s.thumb, 400, 225);
    img.alt = '';
    img.loading = 'lazy';
    img.onerror = () => img.remove();
    pic.appendChild(img);
  }
  if (s.public && s.source === 'cloud') {
    const badge = document.createElement('span');
    badge.className = 'spot-badge';
    badge.textContent = 'Public';
    pic.appendChild(badge);
  }
  const name = document.createElement('span');
  name.className = 'spot-name';
  name.textContent = s.name;
  const meta = document.createElement('span');
  meta.className = 'spot-meta';
  const bits = [];
  if (s.ownerName && s.source === undefined) bits.push(cloudUser && s.ownerUid === cloudUser.uid ? 'you' : s.ownerName);
  bits.push(formulaLabel(s.formula || 'mandelbrot'), 'zoom ' + fmtZoom(s.zoom));
  if (s.detail && Math.abs(s.detail - 1) > 0.01) bits.push('detail ×' + (+Number(s.detail).toFixed(s.detail < 10 ? 1 : 0)));
  if (s.createdAt && s.source !== 'builtin') bits.push(new Date(s.createdAt).toLocaleDateString());
  meta.textContent = bits.join(' · ');
  open.append(pic, name, meta);
  open.onclick = () => { closeGallery(); flyToSpot(s); };
  li.appendChild(open);

  const link = document.createElement('button');
  link.className = 'spot-link';
  link.title = 'Copy a link to this spot';
  link.setAttribute('aria-label', 'Copy a link to ' + s.name);
  link.textContent = '🔗';
  link.onclick = e => { e.stopPropagation(); copySpotLink(s); };
  li.appendChild(link);

  if (s.source === 'local' || s.source === 'cloud') {
    const row = document.createElement('div');
    row.className = 'spot-actions';
    const busy = !!busySpot;
    const button = (label, title, fn, disabled) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.title = title;
      b.disabled = !!disabled;
      b.onclick = e => { e.stopPropagation(); closeSpotMenu(); fn(s); };
      return b;
    };
    if (s.source === 'cloud') {
      row.appendChild(button(busySpot === s ? '…' : s.public ? 'Unpublish' : 'Publish',
        s.public ? 'Remove it from Explore' : 'Show it to everyone in Explore', togglePublish, busy));
    } else {
      row.appendChild(button('Publish', 'Sign in to publish your spots', () => {}, true));
    }
    row.appendChild(button('Rename', 'Rename', renameSpot));
    const more = button('⋯', 'More', () => {});
    more.className = 'spot-more';
    const menu = document.createElement('div');
    menu.className = 'spot-menu';
    menu.hidden = true;
    menu.append(
      button('Retake picture', 'Fly there and take a new picture (current colours and Detail)', retakePicture, busy),
      button('Replace with current view', 'Move this spot to what is on screen now', replaceSpot, busy),
      button('Delete', 'Delete this spot', deleteSpot, busy),
    );
    more.onclick = e => {
      e.stopPropagation();
      const wasOpen = !menu.hidden;
      closeSpotMenu();
      menu.hidden = wasOpen;
    };
    row.appendChild(more);
    li.append(row, menu);
  }
  return li;
}

function fmtZoom(z) {
  z = Number(z);
  return z < 1e5 ? String(+z.toPrecision(3)) : z.toExponential(1).replace('e+', 'e');
}

// Fly to any spot, switching formula first if needed, and to its colours when it has them and
// the gallery's "Their colours" switch is on (always for #spot links: colours = true).
function flyToSpot(s, colours = galleryState.colours) {
  if (colours && s.palette && PALETTES[s.palette] && s.palette !== currentColor) setPalette(s.palette);
  if (s.formula && s.formula !== currentFormula && FORMULA_IDS[s.formula] !== undefined) {
    document.getElementById('formulaSelect').value = s.formula;
    setFormula(s.formula);
  }
  try { setActualLocation(s); } catch (e) { toast('That spot has bad coordinates'); }
}

rebuildLocations();
renderAccount();
