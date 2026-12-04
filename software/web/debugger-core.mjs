export function clampPulse(value, minPulse, maxPulse) {
  const numericValue = Number(value);
  return Math.min(maxPulse, Math.max(minPulse, numericValue));
}

export function formatServoCommand(channel, pulse) {
  const numericPulse = Number(pulse);
  const isAll = channel === "all";
  const numericChannel = Number(channel);

  if (!isAll && (!Number.isInteger(numericChannel) || numericChannel < 0 || numericChannel > 5)) {
    throw new RangeError("Servo channel must be all or an integer from 0 to 5.");
  }

  if (!Number.isFinite(numericPulse)) {
    throw new RangeError("Servo pulse must be a finite number.");
  }

  return `${isAll ? "all" : numericChannel} ${Math.round(numericPulse)}\n`;
}

export function scoreToPulse(openScore, openPulse, closedPulse) {
  const score = Math.min(1, Math.max(0, Number(openScore)));
  return Math.round(Number(closedPulse) + (Number(openPulse) - Number(closedPulse)) * score);
}

export function getOpenScoreFromPulse(pulse, openPulse, closedPulse) {
  const open = Number(openPulse);
  const closed = Number(closedPulse);
  return Math.min(1, Math.max(0, (Number(pulse) - closed) / (open - closed)));
}

export function jointAngle(a, b, c) {
  const ba = [a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0)];
  const bc = [c.x - b.x, c.y - b.y, (c.z ?? 0) - (b.z ?? 0)];
  const dot = ba[0] * bc[0] + ba[1] * bc[1] + ba[2] * bc[2];
  const magnitudeA = Math.hypot(...ba);
  const magnitudeC = Math.hypot(...bc);

  if (magnitudeA === 0 || magnitudeC === 0) {
    return 0;
  }

  return (Math.acos(Math.max(-1, Math.min(1, dot / (magnitudeA * magnitudeC)))) * 180) / Math.PI;
}

export function angleToOpenScore(angle, closedAngle, openAngle) {
  const closed = Number(closedAngle);
  const open = Number(openAngle);

  if (!Number.isFinite(closed) || !Number.isFinite(open) || closed === open) {
    throw new RangeError("Open and closed angles must be finite and different.");
  }

  return Math.min(1, Math.max(0, (Number(angle) - closed) / (open - closed)));
}

export const FINGER_LANDMARKS = Object.freeze({
  index: Object.freeze({ mcp: 5, pip: 6, tip: 8 }),
  middle: Object.freeze({ mcp: 9, pip: 10, tip: 12 }),
  ring: Object.freeze({ mcp: 13, pip: 14, tip: 16 }),
  pinky: Object.freeze({ mcp: 17, pip: 18, tip: 20 }),
});

export function calculateHandScores(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 21) {
    throw new RangeError("MediaPipe hand landmarks must contain 21 points.");
  }

  const scores = {};

  for (const [finger, points] of Object.entries(FINGER_LANDMARKS)) {
    const angle = jointAngle(landmarks[points.mcp], landmarks[points.pip], landmarks[points.tip]);
    scores[finger] = angleToOpenScore(angle, 65, 175);
  }

  const thumbMcpAngle = jointAngle(landmarks[1], landmarks[2], landmarks[3]);
  const thumbIpAngle = jointAngle(landmarks[2], landmarks[3], landmarks[4]);
  const thumbRawScore = angleToOpenScore((thumbMcpAngle + thumbIpAngle) / 2, 80, 175);
  scores.thumb = angleToOpenScore(thumbRawScore, 0.4, 1);

  return {
    thumb: scores.thumb,
    index: scores.index,
    middle: scores.middle,
    ring: scores.ring,
    pinky: scores.pinky,
  };
}

export function smoothOpenScores(previous, current, smoothing = 0.45) {
  const retained = Math.min(1, Math.max(0, Number(smoothing)));

  return Object.fromEntries(
    ["thumb", "index", "middle", "ring", "pinky"].map((finger) => [
      finger,
      retained * previous[finger] + (1 - retained) * current[finger],
    ]),
  );
}

export const DEFAULT_SERVO_CONFIG = Object.freeze([
  {
    id: "thumb_rotation",
    label: "拇指旋转",
    channel: 0,
    openPulse: 500,
    closedPulse: 1050,
  },
  {
    id: "thumb_curl",
    label: "拇指弯曲",
    channel: 1,
    openPulse: 2000,
    closedPulse: 650,
  },
  { id: "index", label: "食指", channel: 2, openPulse: 770, closedPulse: 1970 },
  { id: "middle", label: "中指", channel: 3, openPulse: 1090, closedPulse: 2460 },
  { id: "ring", label: "无名指", channel: 4, openPulse: 770, closedPulse: 1970 },
  { id: "pinky", label: "小指", channel: 5, openPulse: 900, closedPulse: 2150 },
]);

function validPulse(value) {
  const pulse = Number(value);
  return Number.isFinite(pulse) && pulse >= 500 && pulse <= 2500 ? Math.round(pulse) : null;
}

export function normalizeCalibration(input = {}) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Calibration must be a JSON object.");
  }

  return DEFAULT_SERVO_CONFIG.map((defaults) => {
    const entry = input[defaults.id];
    const isEntryObject = entry !== null && typeof entry === "object" && !Array.isArray(entry);
    const rawChannel = isEntryObject && entry.channel !== undefined ? Number(entry.channel) : null;
    const importedOpenPulse = isEntryObject ? validPulse(entry.open_pulse) : null;
    const importedClosedPulse = isEntryObject ? validPulse(entry.closed_pulse) : null;

    if (rawChannel !== null && rawChannel !== defaults.channel) {
      throw new RangeError(
        `${defaults.id} must use channel ${defaults.channel}, received ${rawChannel}.`,
      );
    }

    const openPulse = importedOpenPulse ?? defaults.openPulse;
    const closedPulse = importedClosedPulse ?? defaults.closedPulse;

    return {
      id: defaults.id,
      label: defaults.label,
      channel: defaults.channel,
      openPulse,
      closedPulse,
      minPulse: Math.min(openPulse, closedPulse),
      maxPulse: Math.max(openPulse, closedPulse),
      source: importedOpenPulse !== null || importedClosedPulse !== null ? "imported" : "default",
    };
  });
}
