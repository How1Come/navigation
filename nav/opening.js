// Download only the selected original. A blob URL keeps playback independent of network speed.
export function startOpening(showGate, clip) {
  const opening = document.querySelector("#opening");
  const video = document.querySelector("#introVideo");
  const status = document.querySelector("#openingStatus");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const download = new XMLHttpRequest();
  let timer;
  let objectUrl;
  let finished = false;

  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    motion.removeEventListener("change", motionChanged);
    download.abort();
    opening.hidden = true;
    video.pause();
    if (objectUrl) {
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(objectUrl);
    }
    showGate();
  }

  function motionChanged(event) {
    if (event.matches) finish();
  }

  function watchForStall(delay) {
    clearTimeout(timer);
    timer = setTimeout(finish, delay);
  }

  if (motion.matches || navigator.connection?.saveData) {
    finish();
    return;
  }

  document.querySelector("#skipIntro").addEventListener("click", finish, { once: true });
  motion.addEventListener("change", motionChanged);
  video.addEventListener("ended", finish, { once: true });
  video.addEventListener("error", finish, { once: true });
  video.addEventListener("timeupdate", () => { if (!finished) watchForStall(10000); });
  video.addEventListener("playing", () => {
    opening.classList.add("is-playing");
    status.textContent = document.title;
  }, { once: true });

  download.open("GET", clip === "hutao" ? "bg_video/hutao.mp4?v=2" : "bg_video/raiden.mp4");
  download.responseType = "blob";
  download.onerror = finish;
  download.onprogress = event => {
    if (finished) return;
    watchForStall(45000);
    if (event.lengthComputable && event.total > 0) {
      status.textContent = "正在载入片头 " + Math.floor(100 * event.loaded / event.total) + "%";
    }
  };
  download.onload = () => {
    if (finished) return;
    if (download.status !== 200 || !download.response?.size) { finish(); return; }
    objectUrl = URL.createObjectURL(download.response);
    video.src = objectUrl;
    watchForStall(10000);
    video.play().catch(finish);
  };
  watchForStall(45000);
  download.send();
}
