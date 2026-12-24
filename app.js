const $ = (id) => document.getElementById(id);
let mode = "public", code = "", playerId = "", playerAvatar = "", roomState = null, previousChatCount = 0, previousChatKey = "", isMyTurn = false, typingSequence = 0, stateRevision = -1, polling = false;
let typingRequestInFlight = false, pendingTypingDraft = null;
const PROFILE_PREFERENCES_KEY = "wordfuse-profile-preferences";
const SOUND_VOLUME_KEY = "wordfuse-sound-volume";
let soundVolume = 50;
try {
  const storedVolume = localStorage.getItem(SOUND_VOLUME_KEY);
  const savedVolume = Number(storedVolume);
  if (storedVolume !== null && Number.isFinite(savedVolume) && savedVolume >= 0 && savedVolume <= 100) soundVolume = savedVolume;
} catch {}
const COLORS = ["#e89a72", "#87a9c8", "#c294c5", "#8fbd9c", "#ddbd71", "#da8291", "#70b7b4", "#b6a486", "#c18f73", "#8e9bc6"];
const ALPHABET = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].filter((letter) => !"YQJX".includes(letter));
let alphabetRenderKey = "", localLetters = [...ALPHABET], letterCycle = 0, alphabetStorageKey = "", currentGameId = null, lifeRewardInFlight = false, lastSoundEventId = -1, activeTickTurn = null, soundsUnlocked = false;
let lastRankedPlayerIds = [];
let winnerPresentation = null;
let roundRestartPresentation = null;
const ROUND_RESTART_TRANSITION_DURATION = 650;
let gameStartReveal = null;
const GAME_START_REVEAL_DURATION = 650;
let syllableSettingsDirty = false;
let syllableSettingsSaveTimer = null;
let syllableSettingsSavePromise = null;
let syllableSettingsEditVersion = 0;
const roomScoreAnimations = new Map();
const wordSuccessAnimations = new Map();
const handledSubmissionCheckmarks = new Set();
const handledSubmissionAnimations = new Set();
const lifeImpactAnimations = new Map();
const avatarMarkAnimations = new Map();
const eliminationFadeAnimations = new Map();
const WORD_SUCCESS_DURATION = 400;
const LIFE_IMPACT_DURATION = 620;
const effectSounds = {
  explosion: new Audio("/sounds/Explosion.mp3"),
  getlive: new Audio("/sounds/GetLive.mp3"),
  locked: new Audio("/sounds/Locked.mp3"),
  won: new Audio("/sounds/Won.mp3"),
  wrong: new Audio("/sounds/Wrong.mp3")
};
const tickingSound = new Audio("/sounds/Ticking.mp3");
tickingSound.loop = true;
for (const sound of [...Object.values(effectSounds), tickingSound]) sound.preload = "auto";
function setSoundVolume(value, persist = true) {
  soundVolume = Math.max(0, Math.min(100, Number(value) || 0));
  for (const sound of [...Object.values(effectSounds), tickingSound]) sound.volume = soundVolume / 100;
  const slider = $("soundVolume");
  if (slider) {
    slider.value = String(soundVolume);
    slider.style.setProperty("--volume-progress", `${soundVolume}%`);
  }
  if (persist) {
    try { localStorage.setItem(SOUND_VOLUME_KEY, String(soundVolume)); } catch {}
  }
}
setSoundVolume(soundVolume, false);
$("soundVolume")?.addEventListener("input", (event) => setSoundVolume(event.currentTarget.value));
document.addEventListener("pointerdown", unlockSounds, { once: true });
document.addEventListener("keydown", unlockSounds, { once: true });

function unlockSounds() {
  if (soundsUnlocked) return;
  soundsUnlocked = true;
  for (const sound of [...Object.values(effectSounds), tickingSound]) {
    const muted = sound.muted;
    sound.muted = true;
    const started = sound.play();
    if (started?.then) started.then(() => {
      sound.pause(); sound.currentTime = 0; sound.muted = muted;
    }).catch(() => { sound.muted = muted; });
  }
}
function playEffect(name) {
  const sound = effectSounds[name];
  if (!sound) return;
  sound.currentTime = 0;
  sound.play().catch(() => {});
}
function syncTicking(state) {
  const bomb = $("bomb");
  if (state.phase !== "playing") {
    tickingSound.pause();
    tickingSound.currentTime = 0;
    activeTickTurn = null;
    bomb?.classList.remove("is-ticking");
    return;
  }
  bomb?.classList.add("is-ticking");
  if (activeTickTurn !== state.turnId) {
    activeTickTurn = state.turnId;
    tickingSound.pause();
    tickingSound.currentTime = 0;
    tickingSound.play().catch(() => { activeTickTurn = null; });
  }
}
function formatScore(value, exact = false) {
  const score = Number(value) || 0;
  return new Intl.NumberFormat("de-DE").format(exact ? Math.round(score) : Math.round(score / 100) * 100);
}
function formatSeconds(value) { return Number(value).toFixed(1).replace(".", ","); }
function willEarnLife(word) {
  const lives = roomState?.players.find((player) => player.id === playerId)?.lives || 0;
  const lifeRules = roomState?.roundLifeSettings || roomState?.lifeSettings || {};
  if (lifeRules.noNewLives || !localLetters.length || lives >= (lifeRules.maxLives || 5)) return false;
  const used = new Set([...word.toLocaleUpperCase("de-DE")]);
  return localLetters.every((letter) => used.has(letter));
}

async function request(path, data) {
  const response = await fetch(`/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "Das hat gerade nicht geklappt.");
    error.payload = result;
    throw error;
  }
  return result;
}
function sendLatestTypingDraft() {
  if (typingRequestInFlight || !pendingTypingDraft) return;
  const draft = pendingTypingDraft;
  pendingTypingDraft = null;
  typingRequestInFlight = true;
  request("typing", { code, playerId, text: draft.text, sequence: ++typingSequence, turnId: draft.turnId })
    .catch(() => {})
    .finally(() => {
      typingRequestInFlight = false;
      if (pendingTypingDraft) sendLatestTypingDraft();
    });
}
function updatePrivateButton() {
  if (mode === "private") $("enterButton").textContent = $("roomCode").value.trim() ? "Beitreten" : "Privaten Raum erstellen";
}
function setMode(next) {
  mode = next;
  $("publicMode").classList.toggle("active", mode === "public");
  $("privateMode").classList.toggle("active", mode === "private");
  $("roomField").classList.toggle("is-open", mode === "private");
  $("publicRooms").classList.toggle("hidden", mode !== "public");
  $("enterButton").textContent = mode === "public" ? "Öffentlichen Raum erstellen" : "Raum erstellen";
  updatePrivateButton();
  $("setupError").textContent = "";
  if (mode === "public") refreshPublicRooms();
}
let publicRoomsLoading = false, publicRoomsSignature = "";
async function refreshPublicRooms() {
  if (mode !== "public" || publicRoomsLoading) return;
  publicRoomsLoading = true;
  const list = $("publicRoomList");
  if (!publicRoomsSignature) list.textContent = "Räume werden geladen …";
  try {
    const response = await fetch("/api/public-rooms", { cache: "no-store" });
    if (!response.ok) throw new Error();
    const { rooms } = await response.json();
    if (mode !== "public") return;
    const signature = JSON.stringify(rooms);
    if (signature === publicRoomsSignature) return;
    publicRoomsSignature = signature;
    list.replaceChildren();
    if (!rooms.length) {
      list.textContent = "Aktuell gibt es keine öffentlichen Räume.";
      return;
    }
    for (const room of rooms) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "public-room-row";
      row.disabled = room.members >= room.capacity;
      row.setAttribute("aria-label", `${room.name || "Raum"}, ${room.members} von ${room.capacity} Spielern, ${row.disabled ? "voll" : room.phase === "playing" ? "zuschauen" : "beitreten"}`);
      const details = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = room.name || `Raum ${room.code}`;
      const status = document.createElement("small");
      status.textContent = `${room.members}/${room.capacity} Spieler · ${room.phase === "playing" ? "Läuft" : "Lobby"}`;
      details.append(title, status);
      row.addEventListener("click", () => enterRoom("join", room.code));
      row.append(details);
      list.append(row);
    }
  } catch {
    if (mode === "public") {
      publicRoomsSignature = "";
      list.textContent = "Raumliste konnte nicht geladen werden.";
    }
  } finally { publicRoomsLoading = false; }
}
setInterval(() => { if (!document.hidden) refreshPublicRooms(); }, 5000);
function updateAvatarPreview() {
  const preview = $("avatarPreview");
  preview.replaceChildren();
  if (playerAvatar) {
    const image = document.createElement("img");
    image.src = playerAvatar;
    image.alt = "Vorschau des Spieler-Icons";
    preview.append(image);
    $("removeAvatar").classList.remove("hidden");
  } else {
    preview.textContent = $("playerName").value.trim().charAt(0).toUpperCase() || "?";
    $("removeAvatar").classList.add("hidden");
  }
}
function saveProfilePreferences() {
  try {
    localStorage.setItem(PROFILE_PREFERENCES_KEY, JSON.stringify({ name: $("playerName").value.trim(), avatar: playerAvatar }));
  } catch { }
}
try {
  const savedProfile = JSON.parse(localStorage.getItem(PROFILE_PREFERENCES_KEY) || "null");
  if (savedProfile && typeof savedProfile === "object") {
    $("playerName").value = typeof savedProfile.name === "string" ? savedProfile.name.slice(0, 20) : "";
    playerAvatar = typeof savedProfile.avatar === "string" && savedProfile.avatar.startsWith("data:image/") ? savedProfile.avatar : "";
  }
} catch { }
updateAvatarPreview();
$("playerName").addEventListener("input", () => { updateAvatarPreview(); saveProfilePreferences(); });
$("avatarPick").onclick = () => $("avatarFile").click();
async function leaveGameFromLogo(event) {
  if ($("game").classList.contains("hidden")) return;
  event.preventDefault();
  try { await request("leave", { code, playerId }); } catch { }
  sessionStorage.removeItem("bomb-player");
  code = ""; playerId = ""; stateRevision = -1;
  document.body.classList.remove("in-game");
  location.assign("/");
}
$("brandHome").onclick = leaveGameFromLogo;
$("leaveRoundButton").onclick = leaveGameFromLogo;
$("startButtonBottom").onclick = async () => {
  try { await saveSyllableSettingsNow(); await request("start", { code, playerId }); await poll(); }
  catch (error) { if (error?.message) $("settingsSaveStatus").textContent = error.message; }
};
window.addEventListener("pagehide", () => {
  if (!code || !playerId) return;
  const payload = new Blob([JSON.stringify({ code, playerId })], { type: "application/json" });
  navigator.sendBeacon("/api/leave", payload);
});
$("removeAvatar").onclick = () => { playerAvatar = ""; $("avatarFile").value = ""; $("avatarError").textContent = ""; updateAvatarPreview(); saveProfilePreferences(); };
$("avatarFile").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  $("avatarError").textContent = "";
  if (!file.type.startsWith("image/") || file.size > 12 * 1024 * 1024) {
    $("avatarError").textContent = "Bitte wähle ein Bild unter 12 MB aus.";
    event.target.value = "";
    return;
  }
  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = source; });
    const canvas = document.createElement("canvas"), context = canvas.getContext("2d");
    let result = "";
    for (const size of [256, 224, 192, 160]) {
      canvas.width = size; canvas.height = size;
      context.fillStyle = "#f3f1ec"; context.fillRect(0, 0, size, size);
      const scale = Math.min(size / image.width, size / image.height);
      const width = image.width * scale, height = image.height * scale;
      context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
      for (const quality of [0.78, 0.62, 0.48]) {
        result = canvas.toDataURL("image/jpeg", quality);
        if (result.length <= 95000) break;
      }
      if (result.length <= 95000) break;
    }
    if (result.length > 95000) throw new Error("Das Bild konnte nicht klein genug verkleinert werden.");
    playerAvatar = result;
    updateAvatarPreview();
    saveProfilePreferences();
  } catch {
    $("avatarError").textContent = "Das Bild konnte nicht geladen werden.";
    playerAvatar = "";
    updateAvatarPreview();
  } finally {
    URL.revokeObjectURL(source);
    event.target.value = "";
  }
});
$("privateMode").onclick = () => setMode("private");
$("publicMode").onclick = () => setMode("public");
$("roomCode").oninput = (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""); updatePrivateButton(); };
let enteringRoom = false;
async function enterRoom(action, targetCode = "", isPublic = false) {
  if (enteringRoom) return;
  $("setupError").textContent = "";
  let name = $("playerName").value.trim();
  if (!name) {
    const digits = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
    name = `User ${digits.toString().padStart(6, "0")}`;
    $("playerName").value = name;
    updateAvatarPreview();
    saveProfilePreferences();
  }
  enteringRoom = true;
  $("enterButton").disabled = true;
  try {
    const result = action === "create" ? await request("create", { name, avatar: playerAvatar, isPublic, roomName: isPublic ? $("publicRoomName").value.trim() : "" }) : await request("join", { name, code: targetCode, avatar: playerAvatar });
    if (isPublic && $("publicRoomDialog").open) $("publicRoomDialog").close();
    code = result.code; playerId = result.playerId;
    loadAlphabetProgress();
    sessionStorage.setItem("bomb-player", JSON.stringify({ code, playerId, name }));
    $("setup").classList.add("hidden"); $("game").classList.remove("hidden"); $("topActions").classList.remove("hidden"); $("shownCode").textContent = code;
    document.body.classList.add("in-game");
    poll();
  } catch (error) {
    if (isPublic && $("publicRoomDialog").open) $("publicRoomNameError").textContent = error.message;
    else $("setupError").textContent = error.message;
    if (mode === "public") refreshPublicRooms();
  }
  finally { enteringRoom = false; $("enterButton").disabled = false; }
}
const publicRoomDialog = $("publicRoomDialog");
$("enterButton").onclick = () => {
  if (mode === "public") {
    $("publicRoomName").value = "";
    $("publicRoomNameError").textContent = "";
    publicRoomDialog.showModal();
    $("publicRoomName").focus();
  } else if (mode === "private" && $("roomCode").value.trim()) {
    if ($("roomCode").value.length !== 4) {
      $("setupError").textContent = "Bitte gib einen vierstelligen Raumcode ein.";
      $("roomCode").focus();
      return;
    }
    enterRoom("join", $("roomCode").value);
  }
  else enterRoom("create");
};
$("cancelPublicRoom").onclick = () => { if (!enteringRoom) publicRoomDialog.close(); };
publicRoomDialog.addEventListener("cancel", (event) => { if (enteringRoom) event.preventDefault(); });
$("publicRoomForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (enteringRoom) return;
  $("publicRoomNameError").textContent = "";
  if (!$("publicRoomName").value.trim()) {
    $("publicRoomNameError").textContent = "Bitte gib einen Raumnamen ein.";
    $("publicRoomName").focus();
    return;
  }
  $("confirmPublicRoom").disabled = true;
  $("cancelPublicRoom").disabled = true;
  try { await enterRoom("create", "", true); }
  finally { $("confirmPublicRoom").disabled = false; $("cancelPublicRoom").disabled = false; }
});
setMode("public");
function animateSetupCardSize() {
  const card = document.querySelector(".setup-card");
  const content = card?.querySelector(".setup-card-content");
  if (!content || !window.ResizeObserver) return;
  let animation = null;
  let previousHeight = card.getBoundingClientRect().height;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const observer = new ResizeObserver(() => {
    if (!card.getClientRects().length) return;
    const style = getComputedStyle(card);
    const edges = ["paddingTop", "paddingBottom", "borderTopWidth", "borderBottomWidth"]
      .reduce((sum, key) => sum + (parseFloat(style[key]) || 0), 0);
    const targetHeight = content.getBoundingClientRect().height + edges;
    if (Math.abs(targetHeight - previousHeight) < 0.5) return;
    const startHeight = animation ? card.getBoundingClientRect().height : previousHeight;
    previousHeight = targetHeight;
    if (animation) animation.cancel();
    animation = null;
    card.classList.remove("is-resizing");
    if (reducedMotion.matches || Math.abs(targetHeight - startHeight) < 0.5) return;
    card.classList.add("is-resizing");
    const current = card.animate([{ height: `${startHeight}px` }, { height: `${targetHeight}px` }], {
      duration: 380, easing: "cubic-bezier(.22,.75,.22,1)"
    });
    animation = current;
    current.onfinish = () => {
      if (animation !== current) return;
      animation = null;
      card.classList.remove("is-resizing");
    };
  });
  observer.observe(content);
}
animateSetupCardSize();
$("copyCode").onclick = async () => { try { await navigator.clipboard.writeText(code); const button = $("copyCode"); button.classList.add("copied"); button.title = "Raumcode kopiert"; setTimeout(() => { button.classList.remove("copied"); button.removeAttribute("title"); }, 1600); } catch { } };
const settingsBackdrop = $("settingsBackdrop");
let settingsCloseTimer = null;
const neonSettingSelects = new Map();
function refreshNeonSelect(select, ui) {
  const selected = [...select.options].find((option) => option.value === select.value);
  if (!selected) return;
  ui.trigger.textContent = selected.textContent;
  ui.trigger.disabled = select.disabled;
  for (const optionButton of ui.options) {
    const isSelected = optionButton.dataset.value === select.value;
    optionButton.classList.toggle("is-selected", isSelected);
    optionButton.setAttribute("aria-selected", String(isSelected));
    optionButton.disabled = select.disabled;
  }
}
function refreshNeonSelects() {
  for (const [select, ui] of neonSettingSelects) refreshNeonSelect(select, ui);
}
function closeNeonSelects(except = null) {
  for (const ui of neonSettingSelects.values()) {
    if (ui.wrapper === except) continue;
    ui.wrapper.classList.remove("is-open");
    ui.menu.classList.add("hidden");
    ui.trigger.setAttribute("aria-expanded", "false");
  }
}
function setupNeonSelects() {
  for (const select of $("syllableSettingsForm").querySelectorAll("select")) {
    const label = document.querySelector(`label[for="${select.id}"]`);
    if (!label) continue;
    const wrapper = document.createElement("div");
    wrapper.className = "neon-select";
    select.parentNode.insertBefore(wrapper, select);
    wrapper.appendChild(select);
    select.classList.add("neon-select-source");
    select.tabIndex = -1;

    if (!label.id) label.id = `${select.id}-label`;
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.id = `${select.id}-custom-trigger`;
    trigger.className = "neon-select-trigger";
    trigger.setAttribute("aria-labelledby", label.id);
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    const menu = document.createElement("div");
    menu.className = "neon-select-menu hidden";
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-labelledby", label.id);
    const optionButtons = [...select.options].map((option) => {
      const optionButton = document.createElement("button");
      optionButton.type = "button";
      optionButton.className = "neon-select-option";
      optionButton.dataset.value = option.value;
      optionButton.textContent = option.textContent;
      optionButton.setAttribute("role", "option");
      optionButton.addEventListener("click", () => {
        select.value = option.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
        refreshNeonSelect(select, ui);
        closeNeonSelects();
        trigger.focus();
      });
      menu.appendChild(optionButton);
      return optionButton;
    });
    wrapper.append(trigger, menu);
    label.htmlFor = trigger.id;
    const ui = { wrapper, trigger, menu, options: optionButtons };
    neonSettingSelects.set(select, ui);

    trigger.addEventListener("click", () => {
      if (select.disabled) return;
      const shouldOpen = menu.classList.contains("hidden");
      closeNeonSelects(wrapper);
      menu.classList.toggle("hidden", !shouldOpen);
      wrapper.classList.toggle("is-open", shouldOpen);
      trigger.setAttribute("aria-expanded", String(shouldOpen));
      if (shouldOpen) optionButtons.find((button) => button.dataset.value === select.value)?.focus();
    });
    trigger.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      if (menu.classList.contains("hidden")) trigger.click();
      const selectedIndex = optionButtons.findIndex((button) => button.dataset.value === select.value);
      optionButtons[Math.max(0, selectedIndex)]?.focus();
    });
    menu.addEventListener("keydown", (event) => {
      const currentIndex = optionButtons.indexOf(document.activeElement);
      let nextIndex = null;
      if (event.key === "ArrowDown") nextIndex = Math.min(optionButtons.length - 1, currentIndex + 1);
      else if (event.key === "ArrowUp") nextIndex = Math.max(0, currentIndex - 1);
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = optionButtons.length - 1;
      else if (event.key === "Escape") {
        event.preventDefault();
        closeNeonSelects();
        trigger.focus();
      }
      if (nextIndex !== null) {
        event.preventDefault();
        optionButtons[nextIndex]?.focus();
      }
    });
    refreshNeonSelect(select, ui);
  }
}
setupNeonSelects();
document.addEventListener("click", (event) => {
  if (![...neonSettingSelects.values()].some((ui) => ui.wrapper.contains(event.target))) closeNeonSelects();
});
function closeSettings() {
  if (settingsBackdrop.classList.contains("hidden") || settingsBackdrop.classList.contains("is-closing")) return;
  settingsBackdrop.classList.add("is-closing");
  settingsBackdrop.setAttribute("aria-hidden", "true");
  clearTimeout(settingsCloseTimer);
  settingsCloseTimer = setTimeout(() => {
    settingsBackdrop.classList.add("hidden");
    settingsBackdrop.classList.remove("is-closing");
    settingsCloseTimer = null;
    $("openSettings").focus();
  }, 200);
}
$("openSettings").onclick = () => {
  clearTimeout(settingsCloseTimer);
  settingsCloseTimer = null;
  settingsBackdrop.classList.remove("is-closing");
  settingsBackdrop.classList.remove("hidden");
  settingsBackdrop.setAttribute("aria-hidden", "false");
  $("closeSettings").focus();
};
$("closeSettings").onclick = closeSettings;
settingsBackdrop.addEventListener("click", (event) => { if (event.target === settingsBackdrop) closeSettings(); });
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !settingsBackdrop.classList.contains("hidden")) closeSettings();
});
function syncSyllableSettings(settings, isHost) {
  const form = $("syllableSettingsForm");
  if (!form) return;
  for (const control of form.querySelectorAll("input,select,button")) control.disabled = !isHost;
  if (!syllableSettingsDirty && settings) {
    $("syllableMode").value = settings.mode || "static";
    const legacyDifficulties = { easy: "200", medium: "200", hard: "400", extreme: "400" };
    const difficultyOptions = [...$("syllableDifficulty").options].map((option) => Number(option.value));
    const savedDifficulty = legacyDifficulties[settings.difficulty] || settings.difficulty || "800";
    const numericDifficulty = Number(savedDifficulty);
    $("syllableDifficulty").value = String(difficultyOptions.includes(numericDifficulty)
      ? numericDifficulty
      : difficultyOptions.find((value) => value >= numericDifficulty) ?? difficultyOptions.at(-1) ?? 800);
    $("syllablesPerTurn").value = settings.additionsPerTurn || 1;
    $("syllableNoRepeat").checked = Boolean(settings.noRepeat);
    const lifeSettings = roomState?.lifeSettings || {};
    $("lifeNoNewLives").checked = Boolean(lifeSettings.noNewLives);
    $("startLives").value = lifeSettings.startLives || 3;
    $("maxLives").value = lifeSettings.maxLives || 5;
    $("maxLives").min = String(lifeSettings.startLives || 3);
    const speedSettings = roomState?.speedSettings || {};
    $("speedMode").value = speedSettings.mode || "static";
    $("staticBombDuration").value = `${formatSettingDecimal(Number(speedSettings.duration ?? 7))}s`;
    $("startBombDuration").value = `${formatSettingDecimal(Number(speedSettings.startDuration ?? 7))}s`;
    $("minimumBombDuration").value = `${formatSettingDecimal(Number(speedSettings.minimumDuration ?? 1))}s`;
    $("speedDecrementPercent").value = `${formatSettingDecimal(Number(speedSettings.decrementPercent ?? 10))}%`;
    $("settingsSaveStatus").textContent = "";
  }
  refreshNeonSelects();
  $("syllableGrowthRow").classList.toggle("hidden", $("syllableMode").value !== "dynamic");
  $("staticDurationRow").classList.toggle("hidden", $("speedMode").value !== "static");
  $("dynamicStartDurationRow").classList.toggle("hidden", $("speedMode").value !== "dynamic");
  $("dynamicDurationSettings").classList.toggle("hidden", $("speedMode").value !== "dynamic");
}
function readSyllableSettingsForm() {
  return {
    mode: $("syllableMode").value,
    difficulty: $("syllableDifficulty").value,
    additionsPerTurn: Number($("syllablesPerTurn").value),
    noRepeat: $("syllableNoRepeat").checked
  };
}
function readLifeSettingsForm() {
  return {
    noNewLives: $("lifeNoNewLives").checked,
    startLives: Number($("startLives").value),
    maxLives: Number($("maxLives").value)
  };
}
function readSpeedNumber(id) {
  const value = $(id).value.trim().replace(/\s*[s%]\s*$/i, "").replace(",", ".");
  return Number(value);
}
function formatSettingDecimal(value) { return Number(value).toFixed(2).replace(".", ","); }
function readSpeedSettingsForm() {
  return {
    mode: $("speedMode").value,
    duration: readSpeedNumber("staticBombDuration"),
    startDuration: readSpeedNumber("startBombDuration"),
    minimumDuration: readSpeedNumber("minimumBombDuration"),
    decrementPercent: readSpeedNumber("speedDecrementPercent")
  };
}
function lifeSettingsInputsValid() {
  const start = Number($("startLives").value);
  const max = Number($("maxLives").value);
  return Number.isInteger(start) && start >= 1 && start <= 10
    && Number.isInteger(max) && max >= start && max <= 10;
}
function speedSettingsInputsValid() {
  const speed = readSpeedSettingsForm();
  return [speed.duration, speed.startDuration, speed.minimumDuration, speed.decrementPercent]
    .every((value) => Number.isFinite(value) && Math.abs(Math.round(value * 100) - value * 100) < 1e-7)
    && speed.duration >= 1 && speed.startDuration >= 1 && speed.minimumDuration >= 1
    && speed.minimumDuration <= speed.startDuration && speed.decrementPercent > 0 && speed.decrementPercent <= 100;
}
function normalizeLifeSettingsInputs() {
  const startInput = $("startLives"), maxInput = $("maxLives");
  const rawStart = Number(startInput.value);
  const start = Number.isFinite(rawStart) && startInput.value.trim() !== ""
    ? Math.min(10, Math.max(1, Math.round(rawStart)))
    : 1;
  const rawMax = Number(maxInput.value);
  const max = Number.isFinite(rawMax) && maxInput.value.trim() !== ""
    ? Math.min(10, Math.max(start, Math.round(rawMax)))
    : start;
  const changed = startInput.value !== String(start) || maxInput.value !== String(max);
  startInput.value = String(start);
  maxInput.value = String(max);
  maxInput.min = String(start);
  return changed;
}
function normalizeSpeedSettingsInputs() {
  const wasValid = speedSettingsInputsValid();
  const durationInput = $("staticBombDuration"), startInput = $("startBombDuration");
  const minimumInput = $("minimumBombDuration"), percentInput = $("speedDecrementPercent");
  const normalizeTime = (input, fallback) => {
    const value = readSpeedNumber(input.id);
    return Number.isFinite(value) && input.value.trim() !== "" ? Math.max(1, Math.round(value * 100) / 100) : fallback;
  };
  const duration = normalizeTime(durationInput, 1);
  const start = normalizeTime(startInput, 1);
  const minimum = Math.min(start, normalizeTime(minimumInput, 1));
  const rawPercent = readSpeedNumber("speedDecrementPercent");
  const percent = Number.isFinite(rawPercent) && percentInput.value.trim() !== ""
    ? Math.min(100, Math.max(.01, Math.round(rawPercent * 100) / 100))
    : .01;
  durationInput.value = `${formatSettingDecimal(duration)}s`;
  startInput.value = `${formatSettingDecimal(start)}s`;
  minimumInput.value = `${formatSettingDecimal(minimum)}s`;
  percentInput.value = `${formatSettingDecimal(percent)}%`;
  return !wasValid;
}
function finishNumberSettingsEdit() {
  const correctedLife = normalizeLifeSettingsInputs();
  const correctedSpeed = normalizeSpeedSettingsInputs();
  const corrected = correctedLife || correctedSpeed;
  if (corrected) markSyllableSettingsDirty();
  else if (syllableSettingsDirty && lifeSettingsInputsValid() && speedSettingsInputsValid()) {
    clearTimeout(syllableSettingsSaveTimer);
    syllableSettingsSaveTimer = setTimeout(() => saveSyllableSettingsNow().catch(() => {}), 80);
  }
}
async function saveSyllableSettingsNow() {
  clearTimeout(syllableSettingsSaveTimer);
  syllableSettingsSaveTimer = null;
  if (syllableSettingsSavePromise) await syllableSettingsSavePromise.catch(() => {});
  if (!syllableSettingsDirty) return;
  const version = syllableSettingsEditVersion;
  $("settingsSaveStatus").textContent = "Speichere …";
  const savePromise = request("settings", { code, playerId, syllableSettings: readSyllableSettingsForm(), lifeSettings: readLifeSettingsForm(), speedSettings: readSpeedSettingsForm() })
    .then(() => {
      if (version === syllableSettingsEditVersion) {
        syllableSettingsDirty = false;
        $("settingsSaveStatus").textContent = "Gespeichert · gilt ab nächster Runde";
      }
    })
    .catch((error) => {
      $("settingsSaveStatus").textContent = error.message || "Speichern fehlgeschlagen";
      throw error;
    });
  syllableSettingsSavePromise = savePromise;
  try { await savePromise; }
  finally { if (syllableSettingsSavePromise === savePromise) syllableSettingsSavePromise = null; }
  if (syllableSettingsDirty) return saveSyllableSettingsNow();
}
function markSyllableSettingsDirty() {
  syllableSettingsDirty = true;
  syllableSettingsEditVersion += 1;
  $("settingsSaveStatus").textContent = "Änderung erkannt · wird gespeichert …";
  $("syllableGrowthRow").classList.toggle("hidden", $("syllableMode").value !== "dynamic");
  $("staticDurationRow").classList.toggle("hidden", $("speedMode").value !== "static");
  $("dynamicStartDurationRow").classList.toggle("hidden", $("speedMode").value !== "dynamic");
  $("dynamicDurationSettings").classList.toggle("hidden", $("speedMode").value !== "dynamic");
  clearTimeout(syllableSettingsSaveTimer);
  syllableSettingsSaveTimer = setTimeout(() => {
    const numericFields = [$("startLives"), $("maxLives"), $("staticBombDuration"), $("startBombDuration"), $("minimumBombDuration"), $("speedDecrementPercent")];
    const valid = lifeSettingsInputsValid() && speedSettingsInputsValid();
    if (numericFields.includes(document.activeElement)) {
      $("settingsSaveStatus").textContent = "Wird nach Verlassen des Zahlenfelds gespeichert";
      return;
    }
    if (!valid) {
      normalizeLifeSettingsInputs();
      normalizeSpeedSettingsInputs();
    }
    saveSyllableSettingsNow().catch(() => {});
  }, 350);
}
$("syllableSettingsForm").addEventListener("input", markSyllableSettingsDirty);
$("syllableSettingsForm").addEventListener("change", markSyllableSettingsDirty);
for (const id of ["startLives", "maxLives", "staticBombDuration", "startBombDuration", "minimumBombDuration", "speedDecrementPercent"]) {
  $(id).addEventListener("blur", finishNumberSettingsEdit);
}
for (const id of ["staticBombDuration", "startBombDuration", "minimumBombDuration", "speedDecrementPercent"]) {
  $(id).addEventListener("focus", () => { $(id).value = $(id).value.replace(/\s*[s%]\s*$/i, "").trim(); });
}
$("syllableSettingsForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  saveSyllableSettingsNow().catch(() => {});
});
$("wordInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); $("wordForm").requestSubmit(); }
});
$("wordInput").addEventListener("input", () => {
  const value = $("wordInput").value.replace(/\s+/g, " ").slice(0, 44);
  if (value) {
    document.querySelectorAll(`.score-overlay[data-player-id="${CSS.escape(playerId)}"]`).forEach((overlay) => {
      overlay.classList.add("score-overlay-out");
      setTimeout(() => overlay.remove(), 190);
    });
  }
  renderLocalDraft(value);
  if (isMyTurn && roomState) {
    pendingTypingDraft = { text: value, turnId: roomState.turnId };
    sendLatestTypingDraft();
  }
});
$("wordForm").onsubmit = async (event) => {
  event.preventDefault(); const input = $("wordInput"), word = input.value.trim(); if (!word) return;
  input.value = "";
  pendingTypingDraft = null;
  try {
    const result = await request("word", { code, playerId, word, lifeEarned: willEarnLife(word), eventSince: Math.max(0, lastSoundEventId) });
    consumeLocalLetters(word);
    if (result.state) applyRoomState(result.state);
    else await poll();
    if (result.submissionEvent) playSubmissionEvent(result.submissionEvent);
  } catch (error) {
    if (error.payload?.state) applyRoomState(error.payload.state);
    else await poll();
  }
};
$("chatImageButton").onclick = () => $("chatImageFile").click();
$("chatImageFile").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  const button = $("chatImageButton");
  button.disabled = true;
  try {
    const image = await compressChatImage(file);
    await request("chat", { code, playerId, message: "", image });
    await poll();
    button.title = "Bild gesendet";
  } catch (error) {
    button.title = error.message || "Das Bild konnte nicht gesendet werden.";
  } finally {
    event.target.value = "";
    button.disabled = false;
  }
});
async function compressChatImage(file) {
  if (!file.type.startsWith("image/") || file.size > 12 * 1024 * 1024) throw new Error("Bitte wähle ein Bild unter 12 MB aus.");
  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = source; });
    const canvas = document.createElement("canvas"), context = canvas.getContext("2d");
    let result = "";
    for (const size of [512, 448, 384, 320, 256]) {
      canvas.width = size; canvas.height = size;
      context.fillStyle = "#191b25"; context.fillRect(0, 0, size, size);
      const scale = Math.min(size / image.width, size / image.height);
      const width = image.width * scale, height = image.height * scale;
      context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
      for (const quality of [0.78, 0.64, 0.5, 0.38]) {
        result = canvas.toDataURL("image/jpeg", quality);
        if (result.length <= 93000) break;
      }
      if (result.length <= 93000) break;
    }
    if (result.length > 93000) throw new Error("Das Bild ließ sich nicht klein genug komprimieren.");
    return result;
  } finally { URL.revokeObjectURL(source); }
}
$("chatInput").addEventListener("input", () => $("chatInput").setCustomValidity(""));
$("chatForm").onsubmit = async (event) => {
  event.preventDefault();
  const input = $("chatInput"), message = input.value.trim();
  if (!message) return;
  if (message.split(/\s+/u).filter(Boolean).length > 200) {
    input.setCustomValidity("Pro Chatnachricht sind höchstens 200 Wörter erlaubt.");
    input.reportValidity();
    return;
  }
  try { await request("chat", { code, playerId, message }); input.value = ""; await poll(); }
  catch (error) { input.setCustomValidity(error.message || "Die Nachricht konnte nicht gesendet werden."); input.reportValidity(); }
};
async function poll() {
  if (polling || !code) return;
  polling = true;
  let succeeded = false;
  try {
    const revisionQuery = stateRevision < 0 ? "" : `&since=${stateRevision}`;
    const eventQuery = `&eventSince=${Math.max(0, lastSoundEventId)}`;
    const playerQuery = `&playerId=${encodeURIComponent(playerId)}`;
    const response = await fetch(`/api/state?code=${encodeURIComponent(code)}${playerQuery}${revisionQuery}${eventQuery}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Die Verbindung zum Raum ist verloren gegangen.");
    const state = await response.json();
    applyRoomState(state);
    succeeded = true;
  } catch { }
  finally {
    polling = false;
    if (code) setTimeout(poll, succeeded ? 0 : 500);
  }
}
function applyRoomState(state) {
  const revision = Number(state.revision ?? -1);
  if (revision <= stateRevision) return;
  if (isDraftOnlyUpdate(roomState, state)) {
    stateRevision = revision;
    roomState = state;
    const current = state.players.find((player) => player.id === state.current);
    if (current) {
      const text = current.id === playerId && isMyTurn ? $("wordInput").value : (current.draft || current.displayText || "");
      renderPlayerDraft(current.id, text, state.syllable);
    }
    return;
  }
  stateRevision = revision;
  render(state);
}
function isDraftOnlyUpdate(previous, next) {
  if (!previous || previous.phase !== "playing" || next.phase !== "playing") return false;
  const snapshot = (state) => {
    const { revision, secondsLeft, soundEvents, players, ...stable } = state;
    return {
      ...stable,
      players: players.map(({ draft, displayText, ...player }) => player)
    };
  };
  return JSON.stringify(snapshot(previous)) === JSON.stringify(snapshot(next));
}
function playSubmissionEvent(event, includeScoreAnimation = true) {
  const eventId = Number(event?.id);
  const details = event?.score;
  if (!eventId || !details?.playerId) return;
  const eventKey = `${code}:${eventId}`;
  if (!handledSubmissionCheckmarks.has(eventKey)) {
    handledSubmissionCheckmarks.add(eventKey);
    trimHandledSubmissionEvents(handledSubmissionCheckmarks);
    animateCorrectWord(details.playerId);
  }
  if (!includeScoreAnimation || handledSubmissionAnimations.has(eventKey)) return;
  handledSubmissionAnimations.add(eventKey);
  trimHandledSubmissionEvents(handledSubmissionAnimations);
  wordSuccessAnimations.set(details.playerId, { wordLength: details.wordLength, startedAt: performance.now() });
  animateProfileScore(details);
  animateRoomScore(details);
  animateSubmittedWord(details);
  showScoreAnimation(details);
}
function trimHandledSubmissionEvents(events) {
  while (events.size > 200) events.delete(events.values().next().value);
}
function render(state) {
  const nextGameId = Number(state.gameId) || 0;
  const previousState = roomState;
  if (previousState?.phase === "lobby" && previousState.winnerId && state.phase === "playing"
      && nextGameId !== Number(previousState.gameId)) {
    roundRestartPresentation = {
      gameId: nextGameId,
      winnerId: previousState.winnerId,
      revivedIds: new Set(previousState.players.filter((player) => player.lives <= 0).map((player) => player.id)),
      eliminatedIds: new Set(previousState.players.filter((player) => player.lives <= 0 && !player.spectatorSpawn).map((player) => player.id)),
      startedAt: performance.now(),
    };
  }
  if (roundRestartPresentation && (roundRestartPresentation.gameId !== nextGameId
      || performance.now() - roundRestartPresentation.startedAt >= ROUND_RESTART_TRANSITION_DURATION)) {
    roundRestartPresentation = null;
  }
  if (currentGameId === null) currentGameId = nextGameId;
  else if (nextGameId !== currentGameId) {
    currentGameId = nextGameId;
    avatarMarkAnimations.clear();
    eliminationFadeAnimations.clear();
    localLetters = [...ALPHABET];
    letterCycle = 0;
    alphabetRenderKey = "";
    saveAlphabetProgress();
  }
  if (state.phase === "playing" && gameStartReveal?.gameId !== nextGameId) {
    gameStartReveal = { gameId: nextGameId, startedAt: performance.now() };
  } else if (state.phase !== "playing") {
    gameStartReveal = null;
  }
  const gameStartElapsed = state.phase === "playing" && gameStartReveal?.gameId === nextGameId
    ? performance.now() - gameStartReveal.startedAt
    : Infinity;
  const newSubmissionEvents = [];
  const lostLifePlayers = [];
  const wrongWordPlayers = [];
  const lockedWordPlayers = [];
  if (lastSoundEventId < 0) {
    lastSoundEventId = state.soundEventId || 0;
  } else {
    for (const event of state.soundEvents || []) {
      if (event.id > lastSoundEventId) {
        playEffect(event.sound);
        if (event.sound === "explosion") {
          playBombExplosion();
          const impactedPlayerId = event.playerId || event.score?.playerId;
          if (impactedPlayerId) lostLifePlayers.push(impactedPlayerId);
        }
        if (event.sound === "wrong") {
          const wrongPlayerId = event.playerId || event.score?.playerId;
          if (wrongPlayerId) wrongWordPlayers.push(wrongPlayerId);
        }
        if (event.sound === "locked") {
          const lockedPlayerId = event.playerId || event.score?.playerId;
          if (lockedPlayerId) lockedWordPlayers.push(lockedPlayerId);
        }
        if ((event.sound === "won" || event.sound === "getlive") && event.score?.playerId) {
          const scoreOwner = state.players.find((player) => player.id === event.score.playerId);
          const eventAge = event.at ? Date.now() / 1000 - event.at : Infinity;
          const showScore = scoreOwner && scoreOwner.score === event.score.scoreAfter && eventAge >= 0 && eventAge < 3;
          newSubmissionEvents.push({ event, showScore });
        }
      }
    }
    lastSoundEventId = Math.max(lastSoundEventId, state.soundEventId || 0);
  }
  syncTicking(state);
  roomState = state;
  const active = state.players.find((p) => p.id === state.current);
  const mine = state.current === playerId && state.phase === "playing";
  const gainedTurn = mine && !isMyTurn;
  if (!mine && isMyTurn) $("wordInput").value = "";
  if (gainedTurn) typingSequence = 0;
  const winner = state.phase === "lobby" && state.winnerId
    ? state.players.find((player) => player.id === state.winnerId)
    : null;
  $("syllable").textContent = state.syllable || "···";
  $("bomb").classList.toggle("winner-bomb", Boolean(winner));
  const hostId = state.hostId ?? state.players[0]?.id;
  const isHost = hostId === playerId;
  $("openSettings").classList.remove("hidden");
  syncSyllableSettings(state.syllableSettings, isHost);
  const lifeRules = state.phase === "playing" ? state.roundLifeSettings : state.lifeSettings;
  const noNewLives = Boolean(lifeRules?.noNewLives);
  $("alphabetLetters").classList.toggle("hidden", noNewLives);
  $("lobbyWaiting").closest(".board-panel").classList.toggle("lobby-active", state.phase === "lobby");
  $("lobbyWaiting").classList.toggle("hidden", state.phase !== "lobby");
  $("lobbyWaiting").classList.remove("lobby-returning");
  $("lobbyWaiting").querySelector(".lobby-waiting-text").classList.toggle("hidden", isHost);
  $("startButtonBottom").classList.toggle("hidden", state.phase !== "lobby" || state.players.length < 2 || !isHost);
  $("wordInput").disabled = !mine;
  $("wordForm").classList.toggle("inactive", !mine);
  if (gainedTurn) requestAnimationFrame(() => $("wordInput").focus());
  isMyTurn = mine;
  for (const lostPlayerId of lostLifePlayers) {
    if (state.players.find((player) => player.id === lostPlayerId)?.lives === 0) {
      eliminationFadeAnimations.set(lostPlayerId, { startedAt: performance.now() });
    }
  }
  for (const { event, showScore } of newSubmissionEvents) {
    const eventKey = `${code}:${Number(event.id)}`;
    if (showScore && !handledSubmissionAnimations.has(eventKey)) {
      wordSuccessAnimations.set(event.score.playerId, { wordLength: event.score.wordLength, startedAt: performance.now() });
    }
  }
  renderSeats(state.players, active?.id, state.syllable,
    winner?.id || null, roundRestartPresentation);
  for (const lostPlayerId of lostLifePlayers) {
    const lostPlayer = state.players.find((player) => player.id === lostPlayerId);
    animateLifeLost(lostPlayerId, lostPlayer?.lives === 0);
  }
  for (const wrongPlayerId of wrongWordPlayers) animateWrongWord(wrongPlayerId);
  for (const lockedPlayerId of lockedWordPlayers) animateLockedWord(lockedPlayerId);
  for (const { event, showScore } of newSubmissionEvents) {
    playSubmissionEvent(event, showScore);
  }
  const mineState = state.players.find((p) => p.id === playerId);
  if (mineState && !noNewLives) {
    const earned = Number(mineState.lifeRewards || 0);
    if (earned > letterCycle) { letterCycle = earned; saveAlphabetProgress(); }
    if (earned < letterCycle) claimLifeReward(earned + 1);
  }
  renderAlphabet(localLetters);
  renderRankedPlayers(state.players, state.phase, gameStartElapsed, hostId);
  const latestChat = state.chat[state.chat.length - 1];
  const latestChatKey = latestChat ? `${latestChat.at}:${latestChat.name}:${latestChat.imageId || ""}` : "";
  if (state.chat.length !== previousChatCount || latestChatKey !== previousChatKey) { const box = $("chatMessages"); box.innerHTML = state.chat.map((item) => `<div class="chat-message"><strong>${escapeHtml(item.name)}</strong>${item.message ? `<p>${linkifyChatText(item.message)}</p>` : ""}${item.imageId ? `<img class="chat-image" src="/api/chat-image?code=${encodeURIComponent(code)}&imageId=${encodeURIComponent(item.imageId)}" alt="Bild von ${escapeHtml(item.name)}" loading="lazy">` : ""}</div>`).join(""); box.scrollTop = box.scrollHeight; previousChatCount = state.chat.length; previousChatKey = latestChatKey; }
}
function renderRankedPlayers(players, phase = "lobby", startElapsed = Infinity, hostId = players[0]?.id) {
  const container = $("playersList");
  const ordered = players
    .map((player, originalIndex) => ({ player, originalIndex }))
    .sort((a, b) => (Number(b.player.score) || 0) - (Number(a.player.score) || 0) || a.originalIndex - b.originalIndex);
  const nextIds = ordered.map(({ player }) => player.id);
  const orderChanged = lastRankedPlayerIds.length > 0 && (
    nextIds.length !== lastRankedPlayerIds.length || nextIds.some((id, index) => id !== lastRankedPlayerIds[index])
  );
  const existingRows = new Map([...container.children].map((row) => [row.dataset.playerId, row]));
  if (orderChanged) {
    for (const row of existingRows.values()) row.rankAnimation?.cancel();
  }
  const firstPositions = orderChanged
    ? new Map([...existingRows].map(([id, row]) => [id, row.getBoundingClientRect().top]))
    : new Map();
  const rows = ordered.map(({ player, originalIndex }, index) => {
    const rank = index + 1;
    let row = existingRows.get(player.id);
    if (!row) {
      row = document.createElement("div");
      row.className = "player-row";
      row.dataset.playerId = player.id;
    }
    const scoreAnimation = roomScoreAnimations.get(player.id);
    let roomScore = player.score;
    if (scoreAnimation) {
      const progress = Math.min(1, (performance.now() - scoreAnimation.startedAt) / SCORE_COUNTUP_DURATION);
      if (progress < 1) {
        const eased = 1 - Math.pow(1 - progress, 3);
        roomScore = scoreAnimation.scoreBefore + (scoreAnimation.scoreAfter - scoreAnimation.scoreBefore) * eased;
      } else {
        roomScoreAnimations.delete(player.id);
      }
    }
    const scoreText = scoreAnimation && roomScoreAnimations.has(player.id) ? formatScore(roomScore, true) : formatScore(player.score);
    const statClass = phase !== "playing" ? " lobby-stat-hidden" : startElapsed < GAME_START_REVEAL_DURATION ? " game-stat-entering" : "";
    const statStyle = statClass.includes("game-stat-entering") ? ` style="--game-stat-delay:-${startElapsed}ms"` : "";
    const markup = `<span class="rank-number${rank === 1 ? " rank-first" : ""}" aria-label="Platz ${rank}">${rank}</span>${avatarMarkup(player, "mini-avatar", originalIndex)}<div class="player-info"><div class="player-heading"><span class="player-name${player.id === playerId ? " own-player-name" : ""}">${escapeHtml(player.name)}</span>${player.id === hostId ? "<small class=\"player-host\">Host</small>" : ""}</div><small class="player-score${statClass}"${statStyle}>${scoreText}</small></div>`;
    if (row.dataset.renderedMarkup !== markup) {
      row.innerHTML = markup;
      row.dataset.renderedMarkup = markup;
    }
    row.dataset.playerId = player.id;
    return row;
  });
  if (orderChanged || rows.length !== container.children.length) container.replaceChildren(...rows);
  if (orderChanged) {
    for (const row of rows) {
      const oldTop = firstPositions.get(row.dataset.playerId);
      if (oldTop === undefined) continue;
      const deltaY = oldTop - row.getBoundingClientRect().top;
      if (Math.abs(deltaY) < 1) continue;
      row.rankAnimation = row.animate(
        [{ transform: `translateY(${deltaY}px)` }, { transform: "translateY(0)" }],
        { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)" }
      );
      row.rankAnimation.onfinish = () => { row.rankAnimation = null; };
    }
  }
  lastRankedPlayerIds = nextIds;
}
function renderSeats(players, currentId, currentSyllable, winnerId = null, restartPresentation = null) {
  const orbit = $("orbit"), board = $("board"), center = 50, count = players.length;
  const winnerKey = winnerId && roomState?.phase === "lobby" ? `${roomState?.code ?? code}:${roomState?.gameId ?? 0}:${winnerId}` : null;
  if (!winnerKey) winnerPresentation = null;
  else if (winnerPresentation?.key !== winnerKey) {
    winnerPresentation = { key: winnerKey, startedAt: performance.now() };
  }
  const winnerElapsed = winnerPresentation ? performance.now() - winnerPresentation.startedAt : Infinity;
  const winnerTransitioning = Boolean(winnerId && winnerPresentation && winnerElapsed < 900);
  const winnerRestoring = Boolean(restartPresentation && restartPresentation.gameId === roomState?.gameId
    && performance.now() - restartPresentation.startedAt < ROUND_RESTART_TRANSITION_DURATION);
  const revealGameStats = roomState?.phase === "playing" && gameStartReveal?.gameId === roomState.gameId
    && performance.now() - gameStartReveal.startedAt < GAME_START_REVEAL_DURATION;
  const gameStatsClass = roomState?.phase !== "playing" && !winnerId
    ? " game-stats-hidden"
    : revealGameStats ? " game-stats-entering" : "";
  const gameStatsDelay = revealGameStats
    ? `--game-stat-delay:-${performance.now() - gameStartReveal.startedAt}ms;`
    : "";
  const restartElapsed = restartPresentation ? performance.now() - restartPresentation.startedAt : 0;
  const winnerDelay = winnerId && winnerPresentation
    ? `--winner-delay:-${winnerElapsed}ms;`
    : winnerRestoring ? `--round-restart-delay:-${restartElapsed}ms;`
    : "";
  const compact = window.innerWidth <= 790;
  const seatWidth = compact ? (window.innerWidth <= 520 ? 120 : 170) : 245;
  const seatHeight = compact ? (window.innerWidth <= 520 ? 105 : 145) : 180;
  const bomb = $("bomb");
  const bombWidth = bomb.offsetWidth, bombHeight = bomb.offsetHeight;
  let seatScale = count > 3 ? Math.max(.65, 1 - (count - 3) * .06) : 1;
  const gap = 18;
  const fitScale = Math.min((board.clientWidth - bombWidth - gap * 2 - 12) / seatWidth,
    (board.clientHeight - bombHeight - gap * 2 - 12) / (seatHeight * 2));
  seatScale = Math.min(seatScale, Math.max(.48, fitScale));
  const scaledWidth = seatWidth * seatScale, scaledHeight = seatHeight * seatScale;
  const bombClearance = Math.max(bombWidth / 2 + scaledWidth / 2 + gap, bombHeight / 2 + scaledHeight / 2 + gap);
  const spacingRadius = count > 2 ? (scaledWidth + 22) / (2 * Math.sin(Math.PI / count)) : 0;
  const wantedRadius = Math.max(bombClearance + 40 + Math.max(0, count - 2) * 24,
    spacingRadius, 160 + Math.max(0, count - 2) * 24);
  const angleOffset = count <= 2 ? 0 : -Math.PI / 2;
  const horizontalRadius = Math.max(0, Math.min(...players.map((_, i) => {
    const angle = (2 * Math.PI * i / count) + angleOffset;
    const dx = Math.abs(Math.cos(angle));
    return dx < .001 ? Infinity : (board.clientWidth / 2 - scaledWidth / 2 - 6) / dx;
  })));
  const verticalRadius = Math.max(0, Math.min(...players.map((_, i) => {
    const angle = (2 * Math.PI * i / count) + angleOffset;
    const dy = Math.abs(Math.sin(angle));
    return dy < .001 ? Infinity : (board.clientHeight / 2 - scaledHeight / 2 - 6) / dy;
  })));
  const radiusX = count <= 2
    ? Math.min(horizontalRadius, Math.max(bombClearance + 10, board.clientWidth * .22))
    : Math.min(horizontalRadius, Math.max(wantedRadius, board.clientWidth * .38));
  const radiusY = Math.min(verticalRadius, wantedRadius);
  board.classList.toggle("many-players", count > 2);
  board.style.setProperty("--seat-scale", seatScale);
  const radiusXPercent = radiusX / board.clientWidth * 100;
  const radiusYPercent = radiusY / board.clientHeight * 100;
  orbit.innerHTML = players.map((p, i) => {
    const angle = (2 * Math.PI * i / count) + angleOffset;
    const x = center + radiusXPercent * Math.cos(angle);
    const topSeatLift = count >= 3 && i === 0 ? Math.min(70, board.clientHeight * .14) : 0;
    const y = center + radiusYPercent * Math.sin(angle) - topSeatLift / board.clientHeight * 100;
    const typedText = p.id === currentId && p.id === playerId && isMyTurn ? $("wordInput").value : "";
    const hasNewDraft = Boolean(typedText || p.draft);
    const clearProfileWord = (winnerRestoring && p.id === restartPresentation?.winnerId) || (roomState?.phase === "lobby" && !winnerId);
    const seatText = clearProfileWord ? "" : (typedText || p.draft || p.displayText || "").replace(/\s+/g, " ").slice(0, 44);
    const seatSyllable = p.id === currentId && hasNewDraft ? currentSyllable : p.displaySyllable;
    const success = wordSuccessAnimations.get(p.id);
    const isCurrentWord = (p.id === currentId && hasNewDraft) || Boolean(success);
    const impact = lifeImpactAnimations.get(p.id);
    const impactElapsed = impact ? performance.now() - impact.startedAt : LIFE_IMPACT_DURATION;
    const impactActive = impact && impactElapsed < LIFE_IMPACT_DURATION;
    if (impact && !impactActive) lifeImpactAnimations.delete(p.id);
    const impactNameClass = impactActive && !impact.avatarOnly ? " impact-shake" : "";
    const impactAvatarClass = impactActive ? " impact-shake" : "";
    const impactDelay = impactActive ? `;--impact-delay:-${impactElapsed / 1000}s` : "";
    const avatarMark = avatarMarkAnimations.get(p.id);
    const markElapsed = avatarMark ? performance.now() - avatarMark.startedAt : Infinity;
    const markActive = avatarMark && (avatarMark.persistent || markElapsed < 850);
    const markStatic = Boolean(avatarMark?.type === "skull" && avatarMark.persistent && markElapsed >= 500);
    if (avatarMark && !markActive) avatarMarkAnimations.delete(p.id);
    const markStyle = `style="--wrong-mark-delay:-${markElapsed / 1000}s"`;
    const eliminationFade = eliminationFadeAnimations.get(p.id);
    const eliminationElapsed = eliminationFade ? performance.now() - eliminationFade.startedAt : Infinity;
    const eliminationFading = p.lives === 0 && eliminationFade && eliminationElapsed < 700 && !winnerRestoring;
    if (eliminationFade && !eliminationFading) eliminationFadeAnimations.delete(p.id);
    const isRestartRevived = Boolean(winnerRestoring && restartPresentation?.revivedIds.has(p.id));
    const isRestartDead = Boolean(winnerRestoring && restartPresentation?.eliminatedIds.has(p.id));
    const shouldShowEliminated = p.lives === 0 && !winnerRestoring && !(roomState?.phase === "lobby" && !winnerId);
    const eliminatedClass = shouldShowEliminated
      ? ` eliminated${eliminationFading ? " elimination-fade" : ""}`
      : "";
    const eliminatedSeatClass = shouldShowEliminated
      ? ` eliminated-player${eliminationFading ? " elimination-fade" : ""}`
      : "";
    const eliminationDelay = eliminationFading ? `;--elimination-delay:-${eliminationElapsed}ms` : "";
    const skullFadeClass = isRestartDead ? " round-restart-skull-fading" : "";
    const markType = isRestartDead ? "skull" : avatarMark?.type;
    const markHtml = markActive || isRestartDead
      ? markType === "locked"
        ? `<span class="locked-mark" ${markStyle} aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15" r="1"/><path d="M12 16v2"/></svg></span>`
        : markType === "skull"
          ? `<span class="skull-mark${skullFadeClass}${markStatic ? " skull-static" : ""}" style="--wrong-mark-delay:-${markElapsed / 1000}s" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3a8 8 0 0 0-5 14.25V21h10v-3.75A8 8 0 0 0 12 3Z"/><circle cx="9" cy="10" r="1.4"/><circle cx="15" cy="10" r="1.4"/><path d="M10 16h4M9 20v1m3-1v1m3-1v1"/></svg></span>`
            : `<span class="wrong-mark" ${markStyle} aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5 5 19"/></svg></span>`
      : "";
    const isWinner = p.id === winnerId;
    const winnerClass = isWinner ? ` winner-seat${winnerTransitioning ? " winner-reveal" : " winner-settled"}${winnerRestoring ? " winner-restoring" : ""}` : "";
    const livesClass = isWinner
      ? winnerRestoring ? " winner-return-detail" : winnerTransitioning ? " winner-detail-fading" : " winner-detail-hidden"
      : "";
    const nameClass = isWinner
      ? winnerRestoring ? " winner-return-detail" : winnerTransitioning ? " winner-detail-fading" : " winner-detail-hidden"
      : "";
    const crown = isWinner ? `<span class="winner-crown" aria-label="Siegerkrone"><svg viewBox="0 0 40 30" aria-hidden="true"><path d="M3 7 11 13 19 3 27 13 37 7 33 24H7L3 7Z"/><path d="M8 27h24"/></svg></span>` : "";
    const winnerMarkupStyle = `${winnerDelay}${impactDelay.slice(1)}${eliminationDelay}`;
    const winnerWordClass = winnerTransitioning ? " winner-detail-fading" : " winner-detail-hidden";
    const otherWordWinnerClass = winnerId
      ? winnerTransitioning ? " winner-input-fading" : " winner-input-hidden"
      : "";
    const restartAvatarClass = isRestartRevived ? " round-restart-avatar" : "";
    return `<div class="player-seat${p.id === currentId ? " current" : ""}${eliminatedSeatClass}${winnerClass}" data-player-id="${escapeHtml(p.id)}" style="left:${x}%;top:${y}%;${winnerMarkupStyle}${gameStatsDelay}"><span class="seat-lives${livesClass}${gameStatsClass}">${"♥".repeat(p.lives)}</span><span class="seat-name${nameClass}${impactNameClass}${p.id === playerId ? " own-player-name" : ""}">${escapeHtml(p.name)}</span>${avatarMarkup(p, `avatar${impactAvatarClass}${eliminatedClass}${restartAvatarClass}${isWinner ? " winner-avatar" : ""}`, i, `${markHtml}${crown}`)}<span class="seat-metrics${gameStatsClass}"><span class="seat-score">${formatScore(p.score)}</span></span>${isWinner ? `<span class="winner-word${winnerWordClass}">${escapeHtml(seatText)}</span>` : renderSeatWord(seatText, seatSyllable, isCurrentWord, success, otherWordWinnerClass)}</div>`;
  }).join("");

  if (count >= 4) {
    const topSeat = [...orbit.querySelectorAll(".player-seat")].reduce((highest, seat) => {
      const avatar = seat.querySelector(".avatar");
      const highestAvatar = highest?.querySelector(".avatar");
      return !highestAvatar || (avatar && avatar.getBoundingClientRect().top < highestAvatar.getBoundingClientRect().top)
        ? seat
        : highest;
    }, null);
    const topAvatar = topSeat?.querySelector(".avatar");
    if (topSeat && topAvatar) {
      const bombRect = bomb.getBoundingClientRect();
      const bombCenterX = bombRect.left + bombRect.width / 2;
      const avatarRect = topAvatar.getBoundingClientRect();
      const avatarCenterX = avatarRect.left + avatarRect.width / 2;
      const currentLeft = Number.parseFloat(getComputedStyle(topSeat).left) || 0;
      topSeat.style.left = `${currentLeft + bombCenterX - avatarCenterX}px`;
    }
  }

}
function loadAlphabetProgress() {
  alphabetStorageKey = `bomb-alphabet:${code}:${playerId}`;
  try {
    const saved = JSON.parse(localStorage.getItem(alphabetStorageKey) || "null");
    const remaining = Array.isArray(saved?.remaining) ? new Set(saved.remaining) : new Set(ALPHABET);
    localLetters = ALPHABET.filter((letter) => remaining.has(letter));
    letterCycle = Math.max(0, Number(saved?.cycle) || 0);
  } catch {
    localLetters = [...ALPHABET];
    letterCycle = 0;
  }
}
function saveAlphabetProgress() {
  if (!alphabetStorageKey) return;
  try { localStorage.setItem(alphabetStorageKey, JSON.stringify({ remaining: localLetters, cycle: letterCycle })); } catch { }
}
function consumeLocalLetters(word) {
  if (roomState?.roundLifeSettings?.noNewLives) return;
  const used = new Set([...word.toLocaleUpperCase("de-DE")]);
  localLetters = localLetters.filter((letter) => !used.has(letter));
  if (localLetters.length === 0) {
    localLetters = [...ALPHABET];
    letterCycle += 1;
    claimLifeReward(letterCycle);
  }
  saveAlphabetProgress();
  renderAlphabet(localLetters);
}
function claimLifeReward(rewardId) {
  if (roomState?.roundLifeSettings?.noNewLives) return;
  if (lifeRewardInFlight) return;
  lifeRewardInFlight = true;
  request("life", { code, playerId, rewardId }).then(() => poll()).catch(() => {
    setTimeout(() => claimLifeReward(rewardId), 1200);
  }).finally(() => { lifeRewardInFlight = false; });
}
function animateProfileScore(details) {
  const duration = SCORE_COUNTUP_DURATION;
  const started = performance.now();
  const findScore = () => [...document.querySelectorAll(".player-seat")]
    .find((seat) => seat.dataset.playerId === details.playerId)?.querySelector(".seat-score");
  const score = findScore();
  if (score) score.textContent = formatScore(details.scoreBefore);
  const tick = (now) => {
    const progress = Math.min(1, (now - started) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = findScore();
    if (current) current.textContent = formatScore(details.scoreBefore + (details.scoreAfter - details.scoreBefore) * eased, true);
    if (progress < 1) {
      requestAnimationFrame(tick);
    } else if (current) {
      current.textContent = formatScore(details.scoreAfter);
      current.classList.add("countup-punch");
      setTimeout(() => current.classList.remove("countup-punch"), 340);
    }
  };
  requestAnimationFrame(tick);
}
const SCORE_COUNTUP_DURATION = 1250;
function animateRoomScore(details) {
  const animation = {
    scoreBefore: details.scoreBefore,
    scoreAfter: details.scoreAfter,
    startedAt: performance.now()
  };
  roomScoreAnimations.set(details.playerId, animation);
  const findScore = () => [...document.querySelectorAll(".player-row")]
    .find((row) => row.dataset.playerId === details.playerId)?.querySelector(".player-score");
  const score = findScore();
  if (score) score.textContent = formatScore(details.scoreBefore, true);
  const tick = (now) => {
    if (roomScoreAnimations.get(details.playerId) !== animation) return;
    const progress = Math.min(1, (now - animation.startedAt) / SCORE_COUNTUP_DURATION);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = findScore();
    if (current) current.textContent = formatScore(animation.scoreBefore + (animation.scoreAfter - animation.scoreBefore) * eased, true);
    if (progress < 1) requestAnimationFrame(tick);
    else {
      if (current) current.textContent = formatScore(animation.scoreAfter);
      roomScoreAnimations.delete(details.playerId);
    }
  };
  requestAnimationFrame(tick);
}
function showScoreAnimation(details) {
  const seat = [...document.querySelectorAll(".player-seat")].find((item) => item.dataset.playerId === details.playerId);
  const word = seat?.querySelector(".seat-word");
  const board = $("board");
  if (!word || !board) return;
  const wordRect = word.getBoundingClientRect();
  const boardRect = board.getBoundingClientRect();
  const centerX = wordRect.left + wordRect.width / 2 - boardRect.left;
  const overlay = document.createElement("div");
  overlay.className = "score-overlay";
  overlay.dataset.playerId = details.playerId;
  const metrics = [
    { from: details.comboBefore, to: details.comboAfter, duration: 1050, format: (number) => `${Math.round(number)}x`, position: "left", baseSize: 23, closeness: Math.min(1, details.comboAfter / 50) },
    { from: 0, to: details.wordLength, duration: 650, format: (number) => `${Math.round(number)}`, position: "right", baseSize: 27, closeness: Math.min(1, details.wordLength / 25) },
    { from: 0, to: details.elapsedSeconds, duration: 850, format: (number) => `${formatSeconds(number)}s`, position: "below", baseSize: 20, closeness: 1 / (1 + Math.max(0, details.elapsedSeconds) / 2) },
  ];
  const context = document.createElement("canvas").getContext("2d");
  for (const metric of metrics) {
    metric.fontSize = metric.baseSize * (1 + .4 * metric.closeness);
    context.font = `750 ${metric.fontSize}px monospace`;
    metric.width = context.measureText(metric.format(metric.to)).width * 1.18 + 12;
  }
  const boardWidth = board.clientWidth;
  const maxMetricWidth = Math.max(...metrics.map((metric) => metric.width));
  const edgeLimit = Math.min(centerX - 12 - maxMetricWidth / 2, boardWidth - 12 - centerX - maxMetricWidth / 2);
  const slotGap = Math.max(wordRect.width / 3, maxMetricWidth + 18);
  const spacing = Math.min(slotGap, Math.max(0, edgeLimit));
  const verticalStep = Math.max(...metrics.map((metric) => metric.fontSize)) + 14;
  const useSeparateRows = edgeLimit < slotGap;
  const slots = [-spacing, 0, spacing];
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  metrics.forEach((metric, i) => {
    metric.x = centerX + slots[i];
    metric.y = wordRect.bottom - boardRect.top + 10 + (useSeparateRows ? i * verticalStep : 0);
    metric.rotation = Math.round((Math.random() * 16 - 8) * 10) / 10;
  });
  for (const metric of metrics) {
    const float = document.createElement("span");
    float.className = `score-float score-${metric.position}`;
    float.style.left = `${metric.x}px`;
    float.style.top = `${metric.y}px`;
    float.style.setProperty("--metric-size", `${metric.fontSize}px`);
    float.style.setProperty("--metric-rotation", `${metric.rotation}deg`);
    float.style.setProperty("--metric-grow-duration", `${metric.duration}ms`);
    const value = document.createElement("span");
    value.className = "countup-value";
    float.append(value);
    overlay.append(float);
    animateCount(value, metric.from, metric.to, metric.duration, metric.format);
  }
  board.append(overlay);
  setTimeout(() => overlay.remove(), 2300);
}
function playBombExplosion() {
  const bomb = $("bomb");
  const fire = $("fireEffect");
  if (!bomb || !fire) return;
  bomb.classList.remove("exploding");
  fire.classList.remove("active");
  void bomb.offsetWidth;
  bomb.classList.add("exploding");
  fire.classList.add("active");
  setTimeout(() => {
    bomb.classList.remove("exploding");
    fire.classList.remove("active");
  }, 850);
}
function animateCount(element, from, to, duration, format) {
  const started = performance.now();
  const tick = (now) => {
    const progress = Math.min(1, (now - started) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    element.textContent = format(from + (to - from) * eased);
    if (progress < 1) {
      requestAnimationFrame(tick);
    } else {
      element.textContent = format(to);
    }
  };
  requestAnimationFrame(tick);
}
function animateLifeImpact(playerId, avatarOnly = false) {
  const impact = { startedAt: performance.now(), avatarOnly };
  lifeImpactAnimations.set(playerId, impact);
  const seat = [...document.querySelectorAll(".player-seat")]
    .find((item) => item.dataset.playerId === playerId);
  const targets = avatarOnly
    ? [seat?.querySelector(".avatar")].filter(Boolean)
    : [seat?.querySelector(".avatar"), seat?.querySelector(".seat-name")].filter(Boolean);
  seat?.style.setProperty("--impact-delay", "0s");
  for (const target of targets) {
    target.classList.remove("impact-shake");
    void target.offsetWidth;
    target.classList.add("impact-shake");
  }
  setTimeout(() => {
    if (lifeImpactAnimations.get(playerId) !== impact) return;
    lifeImpactAnimations.delete(playerId);
    const currentSeat = [...document.querySelectorAll(".player-seat")]
      .find((item) => item.dataset.playerId === playerId);
    currentSeat?.style.removeProperty("--impact-delay");
    currentSeat?.querySelector(".avatar")?.classList.remove("impact-shake");
    if (!avatarOnly) currentSeat?.querySelector(".seat-name")?.classList.remove("impact-shake");
  }, LIFE_IMPACT_DURATION);
}
function animateWrongWord(playerId) {
  animateAvatarMark(playerId, "wrong");
}
function animateLifeLost(playerId, allLivesLost) {
  animateLifeImpact(playerId);
  animateAvatarMark(playerId, "skull", allLivesLost);
}
function animateLockedWord(playerId) {
  animateAvatarMark(playerId, "locked");
}
function animateCorrectWord(playerId) {
  const avatar = [...document.querySelectorAll(".player-seat")]
    .find((seat) => seat.dataset.playerId === playerId)?.querySelector(".avatar");
  if (!avatar) return;
  const pulseToken = (Number(avatar.dataset.correctPulseToken) || 0) + 1;
  avatar.dataset.correctPulseToken = String(pulseToken);
  avatar.classList.remove("correct-pulse");
  void avatar.offsetWidth;
  avatar.classList.add("correct-pulse");
  avatar.querySelector(".correct-mark")?.remove();
  const mark = document.createElement("span");
  mark.className = "correct-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.innerHTML = `<svg viewBox="0 0 24 24"><path d="m4.5 12.5 5 5L19.5 6.5"/></svg>`;
  mark.style.setProperty("--wrong-mark-delay", "0s");
  avatar.append(mark);
  setTimeout(() => {
    if (avatar.dataset.correctPulseToken === String(pulseToken)) {
      avatar.classList.remove("correct-pulse");
      avatar.querySelector(".correct-mark")?.remove();
    }
  }, 500);
}
function animateAvatarMark(playerId, type, persistent = false) {
  if (type === "wrong" || type === "locked") animateLifeImpact(playerId, true);
  const animation = { startedAt: performance.now(), type, persistent };
  avatarMarkAnimations.set(playerId, animation);
  const avatar = [...document.querySelectorAll(".player-seat")]
    .find((seat) => seat.dataset.playerId === playerId)?.querySelector(".avatar");
  if (avatar) {
    avatar.querySelector(".wrong-mark, .locked-mark, .skull-mark")?.remove();
    const mark = document.createElement("span");
    mark.className = type === "locked" ? "locked-mark" : type === "skull" ? "skull-mark" : "wrong-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.style.setProperty("--wrong-mark-delay", "0s");
    if (type === "locked") {
      mark.innerHTML = `<svg viewBox="0 0 24 24"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15" r="1"/><path d="M12 16v2"/></svg>`;
    } else if (type === "skull") {
      mark.innerHTML = `<svg viewBox="0 0 24 24"><path d="M12 3a8 8 0 0 0-5 14.25V21h10v-3.75A8 8 0 0 0 12 3Z"/><circle cx="9" cy="10" r="1.4"/><circle cx="15" cy="10" r="1.4"/><path d="M10 16h4M9 20v1m3-1v1m3-1v1"/></svg>`;
    } else mark.innerHTML = `<svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5 5 19"/></svg>`;
    avatar.append(mark);
  }
  setTimeout(() => {
    if (avatarMarkAnimations.get(playerId) !== animation) return;
    if (animation.persistent) return;
    avatarMarkAnimations.delete(playerId);
    [...document.querySelectorAll(".player-seat")]
      .find((seat) => seat.dataset.playerId === playerId)?.querySelector(".wrong-mark, .locked-mark, .skull-mark")?.remove();
  }, 850);
}
function renderAlphabet(availableLetters) {
  const key = availableLetters.join("");
  if (key === alphabetRenderKey) return;
  alphabetRenderKey = key;
  const available = new Set(availableLetters);
  $("alphabetLetters").innerHTML = ALPHABET.map((letter) =>
    `<div class="alphabet-letter${available.has(letter) ? "" : " used"}">${letter}</div>`
  ).join("");
}
function renderLocalDraft(value) {
  if (!roomState || roomState.current !== playerId) return;
  renderPlayerDraft(playerId, value, roomState.syllable);
}
function renderPlayerDraft(targetPlayerId, value, syllable) {
  const seat = [...document.querySelectorAll(".player-seat")]
    .find((item) => item.dataset.playerId === targetPlayerId);
  const word = seat?.querySelector(".seat-word");
  const textNode = word?.querySelector(".seat-word-text");
  if (!word || !textNode) return;
  const text = String(value ?? "").replace(/\s+/g, " ").slice(0, 44);
  const shakeLevel = Math.max(0, Math.min(1, (text.length - 3) / 12));
  const sparkCount = Math.min(44, text.length);
  textNode.innerHTML = highlightFirstSyllable(text, syllable);
  const wasShaking = word.classList.contains("is-shaking");
  word.classList.toggle("is-shaking", shakeLevel > 0);
  const shakeX = .25 + shakeLevel * 2.65;
  const shakeY = .15 + shakeLevel * 1.65;
  const shakeAngle = .08 + shakeLevel * 1.2;
  const shakeDuration = 1.05 - shakeLevel * .58;
  word.style.setProperty("--shake-x", `${shakeX}px`);
  word.style.setProperty("--shake-x-negative", `${-shakeX}px`);
  word.style.setProperty("--shake-y", `${shakeY}px`);
  word.style.setProperty("--shake-y-negative", `${-shakeY}px`);
  word.style.setProperty("--shake-angle", `${shakeAngle}deg`);
  word.style.setProperty("--shake-angle-negative", `${-shakeAngle}deg`);
  if (shakeLevel > 0 && !wasShaking) word.style.setProperty("--shake-duration", `${shakeDuration}s`);
  else if (!shakeLevel) word.style.removeProperty("--shake-duration");
  let sparks = word.querySelector(".word-sparks");
  if (sparkCount && !sparks) {
    sparks = document.createElement("span");
    sparks.className = "word-sparks";
    sparks.setAttribute("aria-hidden", "true");
    word.prepend(sparks);
  }
  if (!sparkCount) sparks?.remove();
  else {
    while (sparks.children.length > sparkCount) sparks.lastElementChild.remove();
    for (let i = sparks.children.length; i < sparkCount; i++) {
      const spark = document.createElement("i");
      spark.setAttribute("style", wordSparkStyle(i));
      sparks.append(spark);
    }
  }
}
function wordSparkStyle(index) {
  const left = 3 + ((index * 37 + 19) % 94);
  const top = 10 + ((index * 29 + 7) % 72);
  const delay = -(index % 7) * .19;
  const drift = ((index * 13) % 17) - 8;
  return `left:${left}%;top:${top}%;--spark-drift:${drift}px;animation-delay:${delay}s`;
}
function renderSeatWord(value, syllable, isCurrent = false, success = null, winnerClass = "") {
  const text = String(value ?? "").replace(/\s+/g, " ").slice(0, 44);
  const shakeLevel = isCurrent ? Math.max(0, Math.min(1, (text.length - 3) / 12)) : 0;
  const sparkCount = isCurrent ? Math.min(44, text.length) : 0;
  const sparks = Array.from({ length: sparkCount }, (_, i) => `<i style="${wordSparkStyle(i)}"></i>`).join("");
  const shakeX = .25 + shakeLevel * 2.65;
  const shakeY = .15 + shakeLevel * 1.65;
  const shakeAngle = .08 + shakeLevel * 1.2;
  const shakeDuration = 1.05 - shakeLevel * .58;
  const successStyle = success ? getWordSuccessStyle(success) : "";
  const motionStyle = isCurrent || success ? `style="${isCurrent ? `--shake-x:${shakeX}px;--shake-x-negative:-${shakeX}px;--shake-y:${shakeY}px;--shake-y-negative:-${shakeY}px;--shake-angle:${shakeAngle}deg;--shake-angle-negative:-${shakeAngle}deg;--shake-duration:${shakeDuration}s` : ""}${successStyle}"` : "";
  return `<span class="seat-word${shakeLevel > 0 ? " is-shaking" : ""}${success ? " word-success" : ""}${winnerClass}" ${motionStyle}>${sparkCount ? `<span class="word-sparks" aria-hidden="true">${sparks}</span>` : ""}<span class="seat-word-text">${highlightFirstSyllable(text, syllable)}</span></span>`;
}
function getWordSuccessStyle(success) {
  const elapsed = Math.max(0, (performance.now() - success.startedAt) / 1000);
  return `;--word-success-scale:1.3;--word-success-delay:-${elapsed}s;--word-success-duration:${WORD_SUCCESS_DURATION}ms`;
}
function animateSubmittedWord(details) {
  const success = { wordLength: details.wordLength, startedAt: performance.now() };
  wordSuccessAnimations.set(details.playerId, success);
  const word = [...document.querySelectorAll(".player-seat")]
    .find((seat) => seat.dataset.playerId === details.playerId)?.querySelector(".seat-word");
  if (word) {
    word.classList.add("word-success");
    word.style.cssText += getWordSuccessStyle(success);
    const shakeLevel = Math.max(0, Math.min(1, (Number(details.wordLength) - 3) / 12));
    const shakeX = .25 + shakeLevel * 2.65, shakeY = .15 + shakeLevel * 1.65;
    const shakeAngle = .08 + shakeLevel * 1.2;
    word.classList.add("is-shaking");
    word.style.setProperty("--shake-x", `${shakeX}px`);
    word.style.setProperty("--shake-x-negative", `${-shakeX}px`);
    word.style.setProperty("--shake-y", `${shakeY}px`);
    word.style.setProperty("--shake-y-negative", `${-shakeY}px`);
    word.style.setProperty("--shake-angle", `${shakeAngle}deg`);
    word.style.setProperty("--shake-angle-negative", `${-shakeAngle}deg`);
    word.style.setProperty("--shake-duration", `${1.05 - shakeLevel * .58}s`);
  }
  setTimeout(() => {
    if (wordSuccessAnimations.get(details.playerId) === success) wordSuccessAnimations.delete(details.playerId);
    const currentWord = [...document.querySelectorAll(".player-seat")]
      .find((seat) => seat.dataset.playerId === details.playerId)?.querySelector(".seat-word");
    currentWord?.classList.remove("word-success");
    currentWord?.classList.remove("is-shaking");
    currentWord?.style.removeProperty("--word-success-overshoot");
    currentWord?.style.removeProperty("--word-success-angle");
    currentWord?.style.removeProperty("--word-success-angle-negative");
    currentWord?.style.removeProperty("--word-success-delay");
    currentWord?.style.removeProperty("--word-success-duration");
    currentWord?.style.removeProperty("--shake-x");
    currentWord?.style.removeProperty("--shake-x-negative");
    currentWord?.style.removeProperty("--shake-y");
    currentWord?.style.removeProperty("--shake-y-negative");
    currentWord?.style.removeProperty("--shake-angle");
    currentWord?.style.removeProperty("--shake-angle-negative");
    currentWord?.style.removeProperty("--shake-duration");
  }, WORD_SUCCESS_DURATION + 30);
}
function highlightFirstSyllable(text, syllable) {
  const value = String(text ?? "");
  const needle = String(syllable ?? "");
  if (!needle) return escapeHtml(value);
  const index = value.toLocaleLowerCase("de-DE").indexOf(needle.toLocaleLowerCase("de-DE"));
  if (index < 0) return escapeHtml(value);
  return `${escapeHtml(value.slice(0, index))}<span class="syllable-match">${escapeHtml(value.slice(index, index + needle.length))}</span>${escapeHtml(value.slice(index + needle.length))}`;
}
function avatarMarkup(player, className, index, extraContent = "") {
  const content = player.hasAvatar
    ? `<img src="/api/avatar?code=${encodeURIComponent(code)}&playerId=${encodeURIComponent(player.id)}" alt="" loading="lazy">`
    : `<span class="avatar-initial">${escapeHtml(player.name.charAt(0).toUpperCase())}</span>`;
  return `<div class="${className}" style="color:${COLORS[index % COLORS.length]}">${content}${extraContent}</div>`;
}
function linkifyChatText(value) {
  return String(value).split(/(https?:\/\/[^\s]+)/gi).map((part) => {
    if (!/^https?:\/\//i.test(part)) return escapeHtml(part);
    let url = part, trailing = "";
    while (/[.,!?;:)\]]$/.test(url)) { trailing = url.slice(-1) + trailing; url = url.slice(0, -1); }
    try {
      const safeUrl = new URL(url);
      if (!/^https?:$/.test(safeUrl.protocol)) return escapeHtml(part);
      return `<a href="${escapeHtml(safeUrl.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>${escapeHtml(trailing)}`;
    } catch { return escapeHtml(part); }
  }).join("");
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]); }
