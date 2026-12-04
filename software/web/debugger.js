import {
  calculateHandScores,
  clampPulse,
  formatServoCommand,
  getOpenScoreFromPulse,
  normalizeCalibration,
  scoreToPulse,
  smoothOpenScores,
} from "./debugger-core.mjs";

const BAUD_RATE = 115200;
const SEND_INTERVAL_MS = 30;
const CAMERA_INTERVAL_MS = 40;

const MEDIAPIPE_MODULE_URL = new URL(
  "./vendor/mediapipe/vision_bundle.mjs",
  import.meta.url,
).href;
const MEDIAPIPE_WASM_URL = new URL("./vendor/mediapipe/wasm", import.meta.url).href;
const HAND_MODEL_URL = new URL(
  "./vendor/mediapipe/hand_landmarker.task",
  import.meta.url,
).href;

const HAND_CONNECTIONS = Object.freeze([
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  [0, 17],
]);

const FINGER_SCORE_KEYS = Object.freeze({
  thumb: "thumb",
  thumb_rotation: "thumb",
  thumb_curl: "thumb",
  index: "index",
  middle: "middle",
  ring: "ring",
  pinky: "pinky",
});

const els = {
  serialBadge: document.querySelector("#serialBadge"),
  cameraBadge: document.querySelector("#cameraBadge"),
  connectButton: document.querySelector("#connectButton"),
  disconnectButton: document.querySelector("#disconnectButton"),
  servoControls: document.querySelector("#servoControls"),
  outputEnabled: document.querySelector("#outputEnabled"),
  pauseButton: document.querySelector("#pauseButton"),
  allOpenButton: document.querySelector("#allOpenButton"),
  allClosedButton: document.querySelector("#allClosedButton"),
  calibrationFile: document.querySelector("#calibrationFile"),
  calibrationSource: document.querySelector("#calibrationSource"),
  modeReadout: document.querySelector("#modeReadout"),
  poseReadout: document.querySelector("#poseReadout"),
  cameraButton: document.querySelector("#cameraButton"),
  cameraVideo: document.querySelector("#cameraVideo"),
  cameraCanvas: document.querySelector("#cameraCanvas"),
  cameraPlaceholder: document.querySelector("#cameraPlaceholder"),
  cameraLive: document.querySelector("#cameraLive"),
  visionNote: document.querySelector("#visionNote"),
  consoleLog: document.querySelector("#consoleLog"),
  clearLogButton: document.querySelector("#clearLogButton"),
  toastRegion: document.querySelector("#toastRegion"),
};

let calibration = normalizeCalibration();
let pulses = Object.fromEntries(calibration.map((servo) => [servo.id, servo.openPulse]));
let outputEnabled = true;
let activeMode = "manual";
let cameraActive = false;
let cameraAnimationFrame = 0;
let cameraStream = null;
let handLandmarker = null;
let lastCameraRun = 0;
let lastVideoTime = -1;
let smoothedScores = {
  thumb: 0.5,
  index: 0.5,
  middle: 0.5,
  ring: 0.5,
  pinky: 0.5,
};
let lastSentPulse = {};
let pendingSendTimers = {};

class SerialController {
  constructor() {
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.readLoopPromise = null;
    this.writeChain = Promise.resolve();
    this.decoder = new TextDecoder();
    this.buffer = "";
    this.connected = false;
  }

  get supported() {
    return Boolean(navigator.serial);
  }

  async connect() {
    if (!this.supported) {
      throw new Error("当前浏览器不支持 Web Serial，请使用最新版 Edge 或 Chrome。");
    }

    if (this.connected) {
      return;
    }

    this.port = await navigator.serial.requestPort();
    await this.port.open({
      baudRate: BAUD_RATE,
      dataBits: 8,
      stopBits: 1,
      parity: "none",
      flowControl: "none",
      bufferSize: 255,
    });

    if (this.port.writable) {
      this.writer = this.port.writable.getWriter();
    }

    if (this.port.readable) {
      this.reader = this.port.readable.getReader();
      this.readLoopPromise = this.readLoop();
    }

    this.connected = true;
    updateSerialUi();
    const info = this.port.getInfo?.() ?? {};
    const usbId = [info.usbVendorId, info.usbProductId]
      .filter((value) => Number.isFinite(value))
      .map((value) => value.toString(16).padStart(4, "0"))
      .join(":");
    addLog("SYS", `Arduino 已连接，${BAUD_RATE} baud${usbId ? ` / USB ${usbId}` : ""}`);
  }

  async readLoop() {
    try {
      while (this.reader) {
        const { value, done } = await this.reader.read();

        if (done) {
          break;
        }

        this.buffer += this.decoder.decode(value, { stream: true });
        this.flushLines();
      }

      this.buffer += this.decoder.decode();
      this.flushLines();
    } catch (error) {
      if (this.connected) {
        addLog("ERR", `串口读取中断：${error.message}`);
      }
    }
  }

  flushLines() {
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (line.trim()) {
        addLog("RX", line.trim());
      }
    }
  }

  async write(command) {
    if (!this.connected || !this.writer) {
      return false;
    }

    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        await this.writer.write(new TextEncoder().encode(command));
      });

    try {
      await this.writeChain;
      addLog("TX", command.trim());
      return true;
    } catch (error) {
      addLog("ERR", `串口发送失败：${error.message}`);
      showToast("发送失败，请检查 Arduino 连接。", "error");
      return false;
    }
  }

  async disconnect() {
    const wasConnected = this.connected;
    this.connected = false;

    try {
      if (this.reader) {
        await this.reader.cancel();
      }
    } catch {
      // The device may already be detached.
    }

    try {
      await this.readLoopPromise;
    } catch {
      // The read loop reports its own error.
    }

    this.reader?.releaseLock();
    this.reader = null;
    this.readLoopPromise = null;
    this.writer?.releaseLock();
    this.writer = null;
    this.buffer = "";

    try {
      await this.port?.close();
    } catch {
      // Closing an already detached port can throw.
    }

    this.port = null;
    updateSerialUi();

    if (wasConnected) {
      addLog("SYS", "Arduino 已断开。");
    }
  }
}

const serial = new SerialController();

function createServoRows() {
  els.servoControls.replaceChildren();

  for (const servo of calibration) {
    const row = document.createElement("article");
    row.className = "servo-row";
    row.dataset.servoRow = "";
    row.dataset.servo = servo.id;
    row.innerHTML = `
      <div class="servo-topline">
        <div class="servo-name">
          <span class="channel-tag">CH ${servo.channel}</span>
          <span>${servo.label}</span>
        </div>
        <span class="safe-range" data-range-for="${servo.id}"></span>
      </div>
      <div class="servo-value-line">
        <div class="servo-value">
          <output data-output-for="${servo.id}">${servo.openPulse}</output>
          <span>μs</span>
        </div>
        <input
          class="pulse-number"
          data-number-for="${servo.id}"
          type="number"
          step="5"
          aria-label="${servo.label}脉冲数值"
        />
      </div>
      <input
        class="servo-range"
        data-range-for-input="${servo.id}"
        type="range"
        step="5"
        aria-label="${servo.label}脉冲"
      />
    `;
    els.servoControls.append(row);
  }

  for (const servo of calibration) {
    const range = getServoElement("range", servo.id);
    const number = getServoElement("number", servo.id);

    range.addEventListener("input", () => {
      setPulse(servo.id, range.value, { source: "manual", send: true });
    });

    number.addEventListener("change", () => {
      setPulse(servo.id, number.value, { source: "manual", send: true });
    });
  }
}

function getServo(id) {
  return calibration.find((servo) => servo.id === id);
}

function getServoRow(id) {
  return els.servoControls.querySelector(`[data-servo="${id}"]`);
}

function getServoElement(type, id) {
  if (type === "range") {
    return getServoRow(id).querySelector(`[data-range-for-input="${id}"]`);
  }

  return getServoRow(id).querySelector(`[data-number-for="${id}"]`);
}

function applyCalibrationBounds() {
  for (const servo of calibration) {
    const range = getServoElement("range", servo.id);
    const number = getServoElement("number", servo.id);
    const rangeLabel = getServoRow(servo.id).querySelector(`[data-range-for="${servo.id}"]`);

    range.min = servo.minPulse;
    range.max = servo.maxPulse;
    number.min = servo.minPulse;
    number.max = servo.maxPulse;
    rangeLabel.textContent = `${servo.minPulse}—${servo.maxPulse} μs`;
  }
}

function setPulse(id, requestedPulse, options = {}) {
  const servo = getServo(id);

  if (!servo) {
    return;
  }

  const pulse = Math.round(clampPulse(requestedPulse, servo.minPulse, servo.maxPulse));
  pulses[id] = pulse;

  const range = getServoElement("range", id);
  const number = getServoElement("number", id);
  const output = getServoRow(id).querySelector(`[data-output-for="${id}"]`);
  const position = ((pulse - servo.minPulse) / (servo.maxPulse - servo.minPulse)) * 100;

  range.value = String(pulse);
  number.value = String(pulse);
  output.textContent = String(pulse);
  range.style.setProperty("--range-position", `${Math.max(0, Math.min(100, position))}%`);

  updateHandVisual();

  if (options.send && outputEnabled) {
    scheduleServoWrite(id, pulse, options.force === true);
  }
}

function setAllTo(kind) {
  for (const servo of calibration) {
    const pulse = kind === "open" ? servo.openPulse : servo.closedPulse;
    setPulse(servo.id, pulse, { source: "preset", send: false });
  }

  for (const servo of calibration) {
    sendServoNow(servo.id, pulses[servo.id]);
  }

  addLog("SYS", kind === "open" ? "全部舵机已设为张开位置。" : "全部舵机已设为闭合位置。");
}

function scheduleServoWrite(id, pulse, force = false) {
  if (!serial.connected) {
    return;
  }

  const now = performance.now();
  const previousTime = lastSentPulse[id]?.time ?? -Infinity;
  const elapsed = now - previousTime;

  if (force || elapsed >= SEND_INTERVAL_MS) {
    sendServoNow(id, pulse);
    return;
  }

  clearTimeout(pendingSendTimers[id]);
  pendingSendTimers[id] = setTimeout(() => {
    sendServoNow(id, pulses[id]);
  }, SEND_INTERVAL_MS - elapsed);
}

function sendServoNow(id, pulse) {
  if (!serial.connected || !outputEnabled) {
    return;
  }

  const servo = getServo(id);
  serial.write(formatServoCommand(servo.channel, pulse));
  lastSentPulse[id] = { pulse, time: performance.now() };
}

function updateHandVisual() {
  const fingerScores = {};

  for (const servo of calibration) {
    fingerScores[servo.id] = getOpenScoreFromPulse(
      pulses[servo.id],
      servo.openPulse,
      servo.closedPulse,
    );
  }

  for (const finger of ["index", "middle", "ring", "pinky"]) {
    const score = fingerScores[finger];
    const group = document.querySelector(`[data-finger="${finger}"]`);
    group.dataset.open = score.toFixed(2);
    rotateJoint(group, "proximal", (1 - score) * 48);
    rotateJoint(group, "middle", (1 - score) * 66);
    rotateJoint(group, "tip", (1 - score) * 42);
  }

  const thumbGroup = document.querySelector('[data-finger="thumb"]');
  const rotationScore = fingerScores.thumb_rotation;
  const curlScore = fingerScores.thumb_curl;
  const thumbAngle = -78 + rotationScore * 35;
  thumbGroup.dataset.open = rotationScore.toFixed(2);
  thumbGroup.setAttribute("transform", `translate(154 420) rotate(${thumbAngle})`);
  rotateJoint(thumbGroup, "thumb-middle", (1 - curlScore) * 58);
  rotateJoint(thumbGroup, "thumb-tip", (1 - curlScore) * 48);

  updateSvgValue("index", `${pulses.index} μs`);
  updateSvgValue("thumb_rotation", `${pulses.thumb_rotation} μs`);

  const openness = [
    fingerScores.index,
    fingerScores.middle,
    fingerScores.ring,
    fingerScores.pinky,
    fingerScores.thumb_curl,
  ].reduce((sum, value) => sum + value, 0);
  const average = openness / 5;
  els.poseReadout.textContent = `${average > 0.82 ? "OPEN" : average > 0.35 ? "TRANSIT" : "GRIP"} / ${Math.round(average * 100)}%`;
}

function rotateJoint(container, joint, angle) {
  const element = container.querySelector(`[data-joint="${joint}"]`);

  if (element) {
    element.setAttribute("transform", `rotate(${angle.toFixed(1)})`);
  }
}

function updateSvgValue(name, text) {
  const element = document.querySelector(`[data-hand-value="${name}"]`);

  if (element) {
    element.textContent = text;
  }
}

function updateSerialUi() {
  const active = serial.connected;
  els.serialBadge.dataset.state = active ? "active" : "idle";
  els.serialBadge.lastChild.textContent = active ? " Arduino 已连接" : " 串口未连接";
  els.connectButton.disabled = active;
  els.disconnectButton.disabled = !active;
  els.connectButton.textContent = serial.supported ? "连接 Arduino" : "浏览器不支持串口";
}

function setOutputEnabled(enabled, announce = true) {
  outputEnabled = enabled;
  els.outputEnabled.checked = enabled;
  els.pauseButton.setAttribute("aria-pressed", String(!enabled));
  els.pauseButton.textContent = enabled ? "暂停发送" : "继续发送";

  if (announce) {
    addLog("SYS", enabled ? "实时发送已恢复。" : "实时发送已暂停；滑杆仍可调整手形。");
  }
}

function setMode(mode) {
  activeMode = mode;

  for (const button of document.querySelectorAll("[data-mode]")) {
    const active = button.dataset.mode === mode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }

  els.modeReadout.textContent = mode === "manual" ? "手动控制" : "视觉控制";
  els.visionNote.textContent =
    mode === "manual"
      ? "当前为手动模式；摄像头分数仍可查看，但不会覆盖六路输出。"
      : outputEnabled
        ? "摄像头模式已接管输出；五指分数会映射为六路安全脉冲。"
        : "摄像头模式已接管界面；实时发送目前暂停。";

  if (mode === "camera" && !cameraActive) {
    void startCamera();
  }
}

function animateScores(scores) {
  for (const [finger, score] of Object.entries(scores)) {
    const row = document.querySelector(`[data-score="${finger}"]`);
    const bar = row.querySelector(".score-track span");
    const output = row.querySelector("output");
    bar.style.width = `${Math.round(score * 100)}%`;
    output.textContent = score.toFixed(2);
  }
}

async function startCamera() {
  if (cameraActive) {
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    showToast("当前页面无法访问摄像头；请通过本地服务器打开。", "error");
    els.visionNote.textContent = "浏览器未提供摄像头接口。请使用启动脚本打开页面。";
    return;
  }

  els.cameraButton.disabled = true;
  els.cameraButton.textContent = "正在启动…";
  els.cameraBadge.dataset.state = "warning";
  els.cameraBadge.lastChild.textContent = " 摄像头初始化";
  els.visionNote.textContent = "正在请求摄像头与手部识别模型…";

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: "user",
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });

    els.cameraVideo.srcObject = cameraStream;
    await els.cameraVideo.play();
    els.cameraPlaceholder.hidden = true;
    els.cameraLive.textContent = "CAMERA";
    els.cameraLive.classList.add("is-live");
    cameraActive = true;
    els.cameraButton.textContent = "停止摄像头";
    els.cameraButton.disabled = false;
    els.cameraBadge.dataset.state = "active";
    els.cameraBadge.lastChild.textContent = " 摄像头已开启";
    addLog("SYS", "摄像头已启动；本地画面不会上传。");

    animateCamera();
    void initializeHandTracker();
  } catch (error) {
    els.cameraButton.disabled = false;
    els.cameraButton.textContent = "启动摄像头";
    els.cameraBadge.dataset.state = "idle";
    els.cameraBadge.lastChild.textContent = " 摄像头未开启";
    els.cameraPlaceholder.hidden = false;
    els.visionNote.textContent = formatCameraError(error);
    showToast("摄像头启动失败，请检查浏览器权限。", "error");
    addLog("ERR", formatCameraError(error));
  }
}

async function initializeHandTracker() {
  if (handLandmarker) {
    els.visionNote.textContent = "手部识别已就绪，请将一张手完整放入画面。";
    return;
  }

  try {
    const visionModule = await import(MEDIAPIPE_MODULE_URL);
    const vision = await visionModule.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
    handLandmarker = await visionModule.HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: HAND_MODEL_URL,
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 1,
      minHandDetectionConfidence: 0.65,
      minHandPresenceConfidence: 0.65,
      minTrackingConfidence: 0.65,
    });
    els.visionNote.textContent = "手部识别已就绪，请将一张手完整放入画面。";
    addLog("SYS", "MediaPipe 手部识别模型加载完成。");
  } catch (error) {
    els.visionNote.textContent = "摄像头画面已显示，但识别模型加载失败；手动控制仍可使用。";
    addLog("ERR", `手部识别模型加载失败：${error.message}`);
  }
}

function animateCamera() {
  if (!cameraActive) {
    return;
  }

  drawCameraFrame();
  const now = performance.now();

  if (
    handLandmarker &&
    els.cameraVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    now - lastCameraRun >= CAMERA_INTERVAL_MS
  ) {
    lastCameraRun = now;

    try {
      if (els.cameraVideo.currentTime !== lastVideoTime) {
        lastVideoTime = els.cameraVideo.currentTime;
        const result = handLandmarker.detectForVideo(els.cameraVideo, now);
        const landmarks = result.landmarks?.[0];

        if (landmarks) {
          const rawScores = calculateHandScores(landmarks);
          smoothedScores = smoothOpenScores(smoothedScores, rawScores, 0.45);
          animateScores(smoothedScores);
          drawHandSkeleton(landmarks);
          applyCameraPose(smoothedScores);
          els.cameraLive.textContent = "TRACKING";
          els.visionNote.textContent = "手部跟踪中；开合分数已更新。";
        } else {
          els.cameraLive.textContent = "NO HAND";
          els.visionNote.textContent = "未检测到手，请将手掌放入画面中央。";
        }
      }
    } catch (error) {
      els.visionNote.textContent = `识别暂时中断：${error.message}`;
    }
  }

  cameraAnimationFrame = requestAnimationFrame(animateCamera);
}

function drawCameraFrame() {
  const canvas = els.cameraCanvas;
  const context = canvas.getContext("2d");
  const width = Math.max(1, Math.round(canvas.clientWidth * window.devicePixelRatio));
  const height = Math.max(1, Math.round(canvas.clientHeight * window.devicePixelRatio));

  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  context.save();
  context.translate(width, 0);
  context.scale(-1, 1);
  context.drawImage(els.cameraVideo, 0, 0, width, height);
  context.restore();
}

function drawHandSkeleton(landmarks) {
  const canvas = els.cameraCanvas;
  const context = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;
  const lineWidth = Math.max(2, Math.round(window.devicePixelRatio * 1.5));

  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  context.strokeStyle = "rgba(83, 230, 197, 0.94)";
  context.fillStyle = "rgba(238, 255, 251, 0.98)";
  context.lineWidth = lineWidth;
  context.shadowColor = "rgba(83, 230, 197, 0.7)";
  context.shadowBlur = 7 * window.devicePixelRatio;

  for (const [start, end] of HAND_CONNECTIONS) {
    context.beginPath();
    context.moveTo((1 - landmarks[start].x) * width, landmarks[start].y * height);
    context.lineTo((1 - landmarks[end].x) * width, landmarks[end].y * height);
    context.stroke();
  }

  for (const landmark of landmarks) {
    context.beginPath();
    context.arc(
      (1 - landmark.x) * width,
      landmark.y * height,
      Math.max(2.2, window.devicePixelRatio * 1.8),
      0,
      Math.PI * 2,
    );
    context.fill();
  }

  context.restore();
}

function applyCameraPose(scores) {
  if (activeMode !== "camera") {
    return;
  }

  for (const servo of calibration) {
    const score = scores[FINGER_SCORE_KEYS[servo.id]];
    const pulse = scoreToPulse(score, servo.openPulse, servo.closedPulse);
    setPulse(servo.id, pulse, {
      source: "camera",
      send: outputEnabled && serial.connected,
    });
  }
}

function stopCamera() {
  cameraActive = false;
  cancelAnimationFrame(cameraAnimationFrame);
  cameraAnimationFrame = 0;

  for (const track of cameraStream?.getTracks() ?? []) {
    track.stop();
  }

  cameraStream = null;
  els.cameraVideo.srcObject = null;
  els.cameraPlaceholder.hidden = false;
  els.cameraCanvas.getContext("2d").clearRect(0, 0, els.cameraCanvas.width, els.cameraCanvas.height);
  els.cameraLive.textContent = "STANDBY";
  els.cameraLive.classList.remove("is-live");
  els.cameraBadge.dataset.state = "idle";
  els.cameraBadge.lastChild.textContent = " 摄像头未开启";
  els.cameraButton.textContent = "启动摄像头";
  els.cameraButton.disabled = false;
  els.visionNote.textContent = "摄像头已停止；当前可继续使用手动控制。";
  addLog("SYS", "摄像头已停止。");
}

function formatCameraError(error) {
  if (error.name === "NotAllowedError") {
    return "摄像头权限被拒绝，请在地址栏的网站权限中允许摄像头。";
  }

  if (error.name === "NotFoundError") {
    return "未找到可用摄像头。";
  }

  if (error.name === "NotReadableError") {
    return "摄像头正被其他程序占用，请关闭其他视频程序后重试。";
  }

  return `摄像头启动失败：${error.message}`;
}

async function loadCalibrationFile(file) {
  try {
    const parsed = JSON.parse(await file.text());
    calibration = normalizeCalibration(parsed);
    pulses = Object.fromEntries(calibration.map((servo) => [servo.id, servo.openPulse]));
    createServoRows();
    applyCalibrationBounds();
    updateHandVisual();
    els.calibrationSource.textContent = file.name;
    addLog("SYS", `已导入标定参数：${file.name}`);
    showToast("标定参数已导入，所有通道已设为新的张开位置。", "success");
  } catch (error) {
    addLog("ERR", `标定文件无效：${error.message}`);
    showToast("标定文件无效，请检查 JSON 格式和通道号。", "error");
  } finally {
    els.calibrationFile.value = "";
  }
}

function addLog(type, message) {
  const line = document.createElement("div");
  const styleClass = type === "ERR" ? "error" : type.toLowerCase();
  const now = new Date();
  line.className = `log-line log-${styleClass}`;

  const time = document.createElement("span");
  time.className = "log-time";
  time.textContent = now.toLocaleTimeString("zh-CN", { hour12: false });

  const kind = document.createElement("span");
  kind.className = "log-type";
  kind.textContent = type;

  const text = document.createElement("span");
  text.textContent = message;

  line.append(time, kind, text);
  els.consoleLog.append(line);

  while (els.consoleLog.children.length > 120) {
    els.consoleLog.firstElementChild.remove();
  }

  els.consoleLog.scrollTop = els.consoleLog.scrollHeight;
}

function showToast(message, kind = "info") {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.dataset.kind = kind;
  toast.textContent = message;
  els.toastRegion.append(toast);
  setTimeout(() => toast.remove(), 3600);
}

function bindEvents() {
  els.connectButton.addEventListener("click", async () => {
    try {
      await serial.connect();
      showToast("Arduino 串口已连接。", "success");
    } catch (error) {
      addLog("ERR", `连接失败：${error.message}`);
      showToast(error.message, "error");
    }
  });

  els.disconnectButton.addEventListener("click", () => {
    void serial.disconnect();
  });

  els.outputEnabled.addEventListener("change", () => {
    setOutputEnabled(els.outputEnabled.checked);
  });

  els.pauseButton.addEventListener("click", () => {
    setOutputEnabled(!outputEnabled);
  });

  els.allOpenButton.addEventListener("click", () => setAllTo("open"));
  els.allClosedButton.addEventListener("click", () => setAllTo("closed"));

  for (const button of document.querySelectorAll("[data-mode]")) {
    button.addEventListener("click", () => setMode(button.dataset.mode));
  }

  els.cameraButton.addEventListener("click", () => {
    if (cameraActive) {
      stopCamera();
    } else {
      void startCamera();
    }
  });

  els.calibrationFile.addEventListener("change", () => {
    const [file] = els.calibrationFile.files;

    if (file) {
      void loadCalibrationFile(file);
    }
  });

  els.clearLogButton.addEventListener("click", () => {
    els.consoleLog.replaceChildren();
    addLog("SYS", "监视器已清空。");
  });

  navigator.serial?.addEventListener("disconnect", (event) => {
    if (event.target === serial.port || event.port === serial.port) {
      void serial.disconnect();
      showToast("Arduino 已从电脑拔出。", "error");
    }
  });
}

function initialize() {
  createServoRows();
  applyCalibrationBounds();
  updateHandVisual();
  updateSerialUi();
  animateScores(smoothedScores);
  bindEvents();

  for (const servo of calibration) {
    setPulse(servo.id, servo.openPulse);
  }
}

initialize();
