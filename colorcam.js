// ColorCam web version.
// Same color matrices and daltonize logic as src/color_corrector.py.

const PROTANOPIA = [
  [0.0, 1.05118294, -0.05116099],
  [0.0, 1.0, 0.0],
  [0.0, 0.0, 1.0],
];

const DEUTERANOPIA = [
  [1.0, 0.0, 0.0],
  [0.9513092, 0.0, 0.0486992],
  [0.0, 0.0, 1.0],
];

const TRITANOPIA = [
  [1.0, 0.0, 0.0],
  [0.0, 1.0, 0.0],
  [-0.86744736, 1.86727089, 0.0],
];

const DEFICIENCY_MATRIX = {
  protanopia: PROTANOPIA,
  deuteranopia: DEUTERANOPIA,
  tritanopia: TRITANOPIA,
};

const MODES = {
  normal: null,
  prot_sim: { kind: "sim", deficiency: "protanopia" },
  deut_sim: { kind: "sim", deficiency: "deuteranopia" },
  trit_sim: { kind: "sim", deficiency: "tritanopia" },
  prot_fix: { kind: "fix", deficiency: "protanopia" },
  deut_fix: { kind: "fix", deficiency: "deuteranopia" },
  trit_fix: { kind: "fix", deficiency: "tritanopia" },
};

// Apply a 3x3 matrix to RGBA pixel data.
// Returns a new Uint8ClampedArray with RGB clipped to 0..255.
function applyMatrix(data, matrix) {
  const out = new Uint8ClampedArray(data.length);
  const m00 = matrix[0][0], m01 = matrix[0][1], m02 = matrix[0][2];
  const m10 = matrix[1][0], m11 = matrix[1][1], m12 = matrix[1][2];
  const m20 = matrix[2][0], m21 = matrix[2][1], m22 = matrix[2][2];
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    out[i] = m00 * r + m01 * g + m02 * b;
    out[i + 1] = m10 * r + m11 * g + m12 * b;
    out[i + 2] = m20 * r + m21 * g + m22 * b;
    out[i + 3] = data[i + 3];
  }
  return out;
}

function simulate(data, deficiency) {
  return applyMatrix(data, DEFICIENCY_MATRIX[deficiency]);
}

function daltonize(data, deficiency) {
  const sim = simulate(data, deficiency);
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const er = r - sim[i];
    const eg = g - sim[i + 1];
    const eb = b - sim[i + 2];
    let cr = 0, cg = 0, cb = 0;
    if (deficiency === "protanopia") {
      cg = er * 0.7;
      cb = er * 0.7;
    } else if (deficiency === "deuteranopia") {
      cr = eg * 0.7;
      cb = eg * 0.7;
    } else if (deficiency === "tritanopia") {
      cr = eb * 0.7;
      cg = eb * 0.7;
    } else {
      throw new Error("Invalid deficiency type");
    }
    out[i] = r + cr;
    out[i + 1] = g + cg;
    out[i + 2] = b + cb;
    out[i + 3] = data[i + 3];
  }
  return out;
}

// Blend original and corrected pixels: out = (1 - alpha) * original + alpha * fixed
function blend(original, fixed, alpha) {
  if (alpha >= 1) return fixed;
  const out = new Uint8ClampedArray(original.length);
  for (let i = 0; i < original.length; i += 4) {
    out[i] = (1 - alpha) * original[i] + alpha * fixed[i];
    out[i + 1] = (1 - alpha) * original[i + 1] + alpha * fixed[i + 1];
    out[i + 2] = (1 - alpha) * original[i + 2] + alpha * fixed[i + 2];
    out[i + 3] = original[i + 3];
  }
  return out;
}

// Process one RGBA frame according to the current mode and strength.
function processFrame(imageData, modeKey, strength) {
  const mode = MODES[modeKey];
  if (!mode) return imageData;
  const data = imageData.data;
  if (mode.kind === "sim") {
    return new ImageData(simulate(data, mode.deficiency), imageData.width, imageData.height);
  }
  const fixed = daltonize(data, mode.deficiency);
  return new ImageData(blend(data, fixed, strength), imageData.width, imageData.height);
}

// ---------- App wiring ----------

const video = document.createElement("video");
video.playsInline = true;
video.muted = true;
video.autoplay = true;

const canvas = document.getElementById("view");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const statusEl = document.getElementById("status");
const overlay = document.getElementById("overlay");
const overlayText = document.getElementById("overlayText");
const retryBtn = document.getElementById("retryBtn");
const snapBtn = document.getElementById("snapBtn");
const strengthEl = document.getElementById("strength");
const strengthOut = document.getElementById("strengthOut");
const sliderRow = document.querySelector(".slider-row");
const cameraSelect = document.getElementById("cameraSelect");
const modeButtons = Array.from(document.querySelectorAll(".btn.mode"));

let stream = null;
let currentMode = "normal";
let strength = 1;
let running = false;
let lastTime = 0;
let fps = 0;
let frameHandle = 0;

function showOverlay(text, showButton) {
  overlayText.textContent = text;
  retryBtn.style.display = showButton ? "" : "none";
  overlay.classList.remove("hidden");
}

function hideOverlay() {
  overlay.classList.add("hidden");
}

function updateSliderDim() {
  const isFix = currentMode.endsWith("_fix");
  sliderRow.classList.toggle("dimmed", !isFix && currentMode !== "normal");
}

function setMode(modeKey) {
  if (!(modeKey in MODES)) return;
  currentMode = modeKey;
  for (const btn of modeButtons) {
    btn.classList.toggle("active", btn.dataset.mode === modeKey);
  }
  updateSliderDim();
}

async function listCameras() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput");
    const currentId = stream ? stream.getVideoTracks()[0]?.getSettings().deviceId : null;
    cameraSelect.innerHTML = "";
    cams.forEach((cam, index) => {
      const opt = document.createElement("option");
      opt.value = cam.deviceId;
      opt.textContent = cam.label || `Camera ${index + 1}`;
      if (cam.deviceId === currentId) opt.selected = true;
      cameraSelect.appendChild(opt);
    });
  } catch (err) {
    // Listing cameras is optional; ignore failures.
  }
}

async function startCamera(deviceId) {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  const constraints = {
    audio: false,
    video: deviceId
      ? { deviceId: { exact: deviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
      : { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
  };
  stream = await navigator.mediaDevices.getUserMedia(constraints);
  video.srcObject = stream;
  await video.play();
  const track = stream.getVideoTracks()[0];
  const settings = track.getSettings();
  canvas.width = settings.width || video.videoWidth || 640;
  canvas.height = settings.height || video.videoHeight || 480;
  // Match the camera box to the real camera aspect ratio.
  const stage = document.querySelector(".stage");
  stage.style.setProperty("--cam-ratio", `${canvas.width} / ${canvas.height}`);
  stage.style.setProperty("--cam-ratio-num", String(canvas.width / canvas.height));
  hideOverlay();
  await listCameras();
  if (!running) {
    running = true;
    lastTime = performance.now();
    frameHandle = requestAnimationFrame(renderLoop);
  }
}

function renderLoop(now) {
  if (!running) return;
  if (video.readyState >= 2 && video.videoWidth > 0) {
    const w = canvas.width;
    const h = canvas.height;
    // Mirror the image like a selfie camera.
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);
    ctx.restore();

    const frame = ctx.getImageData(0, 0, w, h);
    const processed = processFrame(frame, currentMode, strength);
    ctx.putImageData(processed, 0, 0);

    const dt = (now - lastTime) / 1000;
    if (dt > 0) fps = 0.9 * fps + 0.1 * (1 / dt);
    lastTime = now;
  }
  statusEl.textContent = `Mode: ${currentMode} | FPS: ${fps.toFixed(1)}`;
  frameHandle = requestAnimationFrame(renderLoop);
}

function handleCameraError(err) {
  running = false;
  cancelAnimationFrame(frameHandle);
  let msg = "Could not open the camera.";
  if (err && err.name === "NotAllowedError") {
    msg = "Camera permission was denied. Allow camera access for this site in your browser settings, then press Enable camera.";
  } else if (err && err.name === "NotFoundError") {
    msg = "No camera found on this device.";
  } else if (err && err.name === "NotReadableError") {
    msg = "The camera is busy in another app. Close the other app, then press Enable camera.";
  } else if (err && err.message) {
    msg = err.message;
  }
  statusEl.textContent = "Camera not available";
  showOverlay(msg, true);
}

async function initCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showOverlay("This browser does not support camera access. Try Chrome, Safari, Firefox or Edge.", false);
    return;
  }
  try {
    await startCamera(null);
  } catch (err) {
    handleCameraError(err);
  }
}

// UI events
for (const btn of modeButtons) {
  btn.addEventListener("click", () => setMode(btn.dataset.mode));
}

function updateStrengthUI() {
  strengthOut.textContent = `${Math.round(strength * 100)}%`;
  strengthEl.style.setProperty("--fill", `${strength * 100}%`);
}

strengthEl.addEventListener("input", () => {
  strength = parseFloat(strengthEl.value);
  updateStrengthUI();
});

cameraSelect.addEventListener("change", async () => {
  try {
    await startCamera(cameraSelect.value);
  } catch (err) {
    handleCameraError(err);
  }
});

retryBtn.addEventListener("click", initCamera);

snapBtn.addEventListener("click", () => {
  if (!stream) {
    statusEl.textContent = "No frame to save";
    return;
  }
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `colorcam-${currentMode}-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, "image/png");
});

window.addEventListener("pagehide", () => {
  running = false;
  cancelAnimationFrame(frameHandle);
  if (stream) stream.getTracks().forEach((t) => t.stop());
});

// Init
updateStrengthUI();
updateSliderDim();
initCamera();
