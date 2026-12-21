// Firebase web config. These values are public by design (every web app ships them);
// what protects the data are the Firestore security rules in firestore.rules.
// To move to another Firebase project, replace this object only.
// Sign-in pages: on the published site they are served from the site's own domain (vercel.json
// passes /__/auth/* through to chatapp-6853b.firebaseapp.com). With the Firebase domain instead,
// browsers that block third-party storage (Chrome 115+, Firefox, Safari) never hand the
// signed-in user back to the page: the account is chosen, then nothing happens.
// Needs https://<host>/__/auth/handler in the OAuth client's authorized redirect URIs.
const PROXIED_AUTH_HOSTS = ['mandelbrot-set-viewer.vercel.app'];

export const firebaseConfig = {
  apiKey: "AIzaSyBqHFw0HH5IM-2ze_nETGzhJDJNh68h3F0",
  authDomain: PROXIED_AUTH_HOSTS.includes(location.hostname) ? location.hostname : "chatapp-6853b.firebaseapp.com",
  projectId: "chatapp-6853b",
  storageBucket: "chatapp-6853b.firebasestorage.app",
  messagingSenderId: "433878747221",
  appId: "1:433878747221:web:113cd4396df67f57766cdc",
};

// Cloudinary, for the Explore thumbnails. Uploads use an *unsigned* upload preset, so no
// API secret is needed (never put the API secret in this repo: the site is public).
// The preset (Cloudinary console → Settings → Upload) limits folder, formats and size.
// firestore.rules only accepts thumbnail URLs from this cloud name: change both together.
export const cloudinaryConfig = {
  cloudName: "dsdqo228u",
  uploadPreset: "mandelbrotViewer",
};
