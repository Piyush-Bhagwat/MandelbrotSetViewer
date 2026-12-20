const stay = document.getElementById("stay");
let currentFormula = 'mandelbrot';
const info = document.getElementById("info");

let isMute = true;
let navOpen = true;

// Saving spots, sign-in and the Gallery window are in spots.js.

function muteAudio() {
  const muteBtn = document.getElementById("muteBtn");
  if (isMute) {
    // STAY.mp3 is not in the repo (see .gitignore), so it may be missing.
    stay.play().then(() => {
      isMute = false;
      muteBtn.innerHTML = 'Music off';
    }).catch(() => {
      muteBtn.innerHTML = 'No music';
      muteBtn.disabled = true;
    });
  } else {
    stay.pause();
    isMute = true;
    muteBtn.innerHTML = 'Music';

  }
}

function toggleNav(open) {
  const panel = document.getElementById('panel');
  navOpen = typeof open === 'boolean' ? open : panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !navOpen);
  document.getElementById('navBtn').classList.toggle('hidden', navOpen);
}
// Phones start with the panel closed, so the fractal gets the whole screen.
if (window.matchMedia('(max-width: 600px)').matches) toggleNav(false);
else toggleNav(true);
// in controls.js
document.getElementById('panel').addEventListener('click', e => e.stopPropagation());
function toggleInfo() {
  document
    .getElementById("infoModal")
    .classList
    .toggle("show");
}
document.addEventListener("click", (e) => {

  const modal =
    document.getElementById("infoModal");

  if (
    e.target === modal
  ) {
    modal.classList.remove("show");
  }

});

// After a choice, let go of the dropdown's focus: keyboard shortcuts work again at once, and
// the panel numbers (frozen while a dropdown has focus, see updateStats) update again.
document.querySelectorAll('#panel select').forEach(sel => sel.addEventListener('change', () => sel.blur()));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') document.getElementById('infoModal').classList.remove('show');
});
