// Firebase web config. These values are public by design (every web app ships them);
// what protects the data are the Firestore security rules in firestore.rules.
// To move to another Firebase project, replace this object only.
export const firebaseConfig = {
  apiKey: "AIzaSyBqHFw0HH5IM-2ze_nETGzhJDJNh68h3F0",
  authDomain: "chatapp-6853b.firebaseapp.com",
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
