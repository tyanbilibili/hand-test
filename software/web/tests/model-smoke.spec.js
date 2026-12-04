const { test, expect } = require("@playwright/test");

test("the pinned MediaPipe runtime and hand model load", async ({ page }) => {
  test.setTimeout(60_000);
  const modelRequests = [];
  const mediaFailures = [];
  page.on("request", (request) => {
    if (/vendor\/mediapipe/.test(request.url())) {
      modelRequests.push(request.url());
    }
  });
  page.on("requestfailed", (request) => {
    mediaFailures.push(`${request.url()}: ${request.failure()?.errorText}`);
  });

  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 480;
        const context = canvas.getContext("2d");
        let frame = 0;
        window.__modelSmokeTimer = setInterval(() => {
          frame += 1;
          context.fillStyle = frame % 2 === 0 ? "#0b181d" : "#10242b";
          context.fillRect(0, 0, canvas.width, canvas.height);
        }, 50);
        window.__modelSmokeCanvas = canvas;
        return canvas.captureStream(20);
      },
    });
  });

  await page.goto("./");
  await page.getByRole("button", { name: "启动摄像头" }).click();
  await expect(page.locator("#visionNote")).toContainText("未检测到手", {
    timeout: 30_000,
  });
  expect(modelRequests.some((url) => url.endsWith("/vendor/mediapipe/hand_landmarker.task"))).toBe(
    true,
  );
  expect(mediaFailures).toEqual([]);
});
