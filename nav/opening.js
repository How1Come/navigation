// Play one original clip per tab, then release its decoder and network connection.
export function startOpening(showGate) {
  const entry = document.querySelector("#entryScreen");
  const opening = document.querySelector("#opening");
  const video = document.querySelector("#introVideo");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const clip = Math.random() < 0.5 ? "hutao" : "raiden";
  entry.style.setProperty("--entry-poster", `url("bg_video/${clip}.webp")`);

  let timer;
  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    motion.removeEventListener("change", motionChanged);
    opening.hidden = true;
    video.pause();
    if (video.hasAttribute("src")) {
      video.removeAttribute("src");
      video.load();
    }
    try { sessionStorage.setItem("nav.introSeen", "1"); } catch { /* Storage is optional. */ }
    showGate();
  }
  function motionChanged(event) {
    if (event.matches) finish();
  }
  function allowPlaybackTime() {
    clearTimeout(timer);
    timer = setTimeout(finish, 6000);
  }

  let alreadySeen = false;
  try { alreadySeen = sessionStorage.getItem("nav.introSeen") === "1"; } catch { /* Private browsing. */ }
  if (alreadySeen || motion.matches || navigator.connection?.saveData) {
    finish();
    return;
  }

  document.querySelector("#skipIntro").addEventListener("click", finish, { once: true });
  motion.addEventListener("change", motionChanged);
  video.addEventListener("ended", finish, { once: true });
  video.addEventListener("error", finish, { once: true });
  // Even if playback starts, a stalled stream must still lead to the password.
  video.addEventListener("timeupdate", () => { if (!finished) allowPlaybackTime(); });
  video.addEventListener("playing", () => opening.classList.add("is-playing"), { once: true });
  allowPlaybackTime();
  video.src = `bg_video/${clip}-intro.mp4`;
  video.play().catch(finish);
}
