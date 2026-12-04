import assert from "node:assert/strict";
import test from "node:test";

import {
  angleToOpenScore,
  calculateHandScores,
  clampPulse,
  formatServoCommand,
  getOpenScoreFromPulse,
  jointAngle,
  normalizeCalibration,
  scoreToPulse,
  smoothOpenScores,
} from "./debugger-core.mjs";

function assertClose(actual, expected, tolerance = 1e-12) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not close to ${expected}`);
}

test("clampPulse keeps a command inside the selected mechanical range", () => {
  assert.equal(clampPulse(450, 770, 1970), 770);
  assert.equal(clampPulse(2100, 770, 1970), 1970);
  assert.equal(clampPulse(1500, 770, 1970), 1500);
});

test("formatServoCommand matches the Arduino line protocol", () => {
  assert.equal(formatServoCommand(2, 1400), "2 1400\n");
  assert.equal(formatServoCommand("all", 1500), "all 1500\n");
  assert.throws(() => formatServoCommand(6, 1500), RangeError);
  assert.throws(() => formatServoCommand(1, Number.NaN), RangeError);
});

test("scoreToPulse maps closed and open scores to the correct endpoint", () => {
  assert.equal(scoreToPulse(0, 770, 1970), 1970);
  assert.equal(scoreToPulse(0.5, 770, 1970), 1370);
  assert.equal(scoreToPulse(1, 770, 1970), 770);
  assert.equal(scoreToPulse(-1, 770, 1970), 1970);
  assert.equal(scoreToPulse(2, 770, 1970), 770);
});

test("normalizeCalibration merges a partial file with safe defaults", () => {
  const calibration = normalizeCalibration({
    index: {
      channel: 2,
      open_pulse: 800,
      closed_pulse: 2000,
      notes: "new endpoint",
    },
  });

  const index = calibration.find((servo) => servo.id === "index");
  const middle = calibration.find((servo) => servo.id === "middle");

  assert.equal(calibration.length, 6);
  assert.deepEqual(
    {
      label: index.label,
      channel: index.channel,
      openPulse: index.openPulse,
      closedPulse: index.closedPulse,
      minPulse: index.minPulse,
      maxPulse: index.maxPulse,
      source: index.source,
    },
    {
      label: "食指",
      channel: 2,
      openPulse: 800,
      closedPulse: 2000,
      minPulse: 800,
      maxPulse: 2000,
      source: "imported",
    },
  );
  assert.equal(middle.openPulse, 1090);
  assert.equal(middle.closedPulse, 2460);
  assert.equal(middle.source, "default");
});

test("jointAngle reports a straight joint as 180 degrees", () => {
  const angle = jointAngle(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 2, z: 0 },
  );

  assert.equal(Math.round(angle), 180);
});

test("angleToOpenScore maps finger angles and clamps out-of-range motion", () => {
  assert.equal(angleToOpenScore(65, 65, 175), 0);
  assert.equal(angleToOpenScore(120, 65, 175), 0.5);
  assert.equal(angleToOpenScore(175, 65, 175), 1);
  assert.equal(angleToOpenScore(20, 65, 175), 0);
  assert.equal(angleToOpenScore(200, 65, 175), 1);
});

test("calculateHandScores derives five open scores from MediaPipe landmarks", () => {
  const landmarks = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  const openJoints = [
    [1, 2, 3, 4],
    [5, 6, 8],
    [9, 10, 12],
    [13, 14, 16],
    [17, 18, 20],
  ];

  for (const joints of openJoints) {
    joints.forEach((index, offset) => {
      landmarks[index] = { x: 0, y: offset * 0.1, z: 0 };
    });
  }

  assert.deepEqual(calculateHandScores(landmarks), {
    thumb: 1,
    index: 1,
    middle: 1,
    ring: 1,
    pinky: 1,
  });
});

test("smoothOpenScores suppresses a one-frame jump without hiding the trend", () => {
  const result = smoothOpenScores(
    { thumb: 0.2, index: 1, middle: 0, ring: 0.5, pinky: 0.8 },
    { thumb: 1, index: 0, middle: 0, ring: 0.7, pinky: 0.4 },
  );

  assertClose(result.thumb, 0.64);
  assertClose(result.index, 0.45);
  assertClose(result.middle, 0);
  assertClose(result.ring, 0.61);
  assertClose(result.pinky, 0.58);
});

test("getOpenScoreFromPulse works when open and closed pulse directions differ", () => {
  assertClose(getOpenScoreFromPulse(1970, 770, 1970), 0);
  assertClose(getOpenScoreFromPulse(1370, 770, 1970), 0.5);
  assertClose(getOpenScoreFromPulse(770, 770, 1970), 1);
  assertClose(getOpenScoreFromPulse(2000, 2000, 650), 1);
});
