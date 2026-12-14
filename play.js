// Google Play listing for Nimbo (com.kristian.nimbo).
//
// Nimbo is live on Google Play. The landing page has the official
// "Get it on Google Play" badge linking to PLAY_URL written directly in
// index.html, so it works without JavaScript too. This script only makes the
// two places agree: every [data-play] slot gets the badge linking to PLAY_URL.
// See the README.
const PLAY_URL = "https://play.google.com/store/apps/details?id=com.kristian.nimbo";
const PLAY_LIVE = true;

(function () {
  if (!PLAY_LIVE) return;
  document.querySelectorAll("[data-play]").forEach((el) => {
    const a = document.createElement("a");
    a.href = PLAY_URL;
    a.className = "play-badge";
    a.rel = "noopener noreferrer";
    a.setAttribute("aria-label", "Get it on Google Play");
    const img = document.createElement("img");
    img.src = "badges/google-play-badge.png";
    img.alt = "Get it on Google Play";
    img.width = 155;
    img.height = 60;
    img.decoding = "async";
    a.appendChild(img);
    el.replaceChildren(a);
  });
})();
