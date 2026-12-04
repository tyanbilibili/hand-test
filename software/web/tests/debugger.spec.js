const { test, expect } = require("@playwright/test");

test("the debugger loads without browser errors", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });

  await page.goto("./");
  await expect(page.getByRole("heading", { name: "灵巧手调试台" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("the legacy debugger URL redirects to the Pages entry", async ({ page }) => {
  await page.goto("./dexterous_hand_debugger.html");

  await expect(page.getByRole("heading", { name: "灵巧手调试台" })).toBeVisible();
  await expect(page).toHaveURL(/\/web\/index\.html$/);
});

test("manual pulse controls update the hand visualization", async ({ page }) => {
  await page.goto("./");

  await expect(page.getByRole("heading", { name: "灵巧手调试台" })).toBeVisible();
  await expect(page.locator("[data-servo-row]")).toHaveCount(6);

  const indexSlider = page.getByRole("slider", { name: "食指脉冲", exact: true });
  await indexSlider.fill("1400");

  await expect(page.locator('[data-output-for="index"]')).toHaveText("1400");
  const openness = Number(
    await page.locator('[data-finger="index"]').getAttribute("data-open"),
  );
  expect(openness).toBeGreaterThan(0.45);
  expect(openness).toBeLessThan(0.5);
  await expect(
    page.locator('[data-finger="index"] [data-joint="proximal"]'),
  ).not.toHaveAttribute("transform", "rotate(0)");
});

test("opening the hand applies every calibrated open pulse", async ({ page }) => {
  await page.goto("./");

  await page.getByRole("button", { name: "全部张开" }).click();

  await expect(page.getByRole("slider", { name: "拇指旋转脉冲", exact: true })).toHaveValue("500");
  await expect(page.getByRole("slider", { name: "拇指弯曲脉冲", exact: true })).toHaveValue("2000");
  await expect(page.getByRole("slider", { name: "食指脉冲", exact: true })).toHaveValue("770");
  await expect(page.getByRole("slider", { name: "中指脉冲", exact: true })).toHaveValue("1090");
  await expect(page.getByRole("slider", { name: "无名指脉冲", exact: true })).toHaveValue("770");
  await expect(page.getByRole("slider", { name: "小指脉冲", exact: true })).toHaveValue("900");
});

test("an open finger renders three distinct and connected phalanges", async ({ page }) => {
  await page.goto("./");

  for (const finger of ["pinky", "ring", "middle", "index"]) {
    const segments = await page
      .locator(`[data-finger="${finger}"] rect.bone-shell`)
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom };
        }),
      );

    expect(segments, `${finger} should render three phalanges`).toHaveLength(3);
    const ordered = [...segments].sort((a, b) => a.top - b.top);
    const centers = ordered.map((segment) => (segment.top + segment.bottom) / 2);
    const firstGap = Math.max(0, ordered[1].top - ordered[0].bottom);
    const secondGap = Math.max(0, ordered[2].top - ordered[1].bottom);

    expect(centers[1] - centers[0], `${finger} tip and middle should be distinct`).toBeGreaterThan(
      20,
    );
    expect(
      centers[2] - centers[1],
      `${finger} middle and proximal should be distinct`,
    ).toBeGreaterThan(20);
    expect(firstGap, `${finger} tip joint should stay connected`).toBeLessThanOrEqual(12);
    expect(secondGap, `${finger} middle joint should stay connected`).toBeLessThanOrEqual(12);
  }
});

test("a closed hand keeps three separate phalanges on every finger", async ({ page }) => {
  await page.goto("./");
  await page.getByRole("button", { name: "全部闭合" }).click();

  for (const finger of ["pinky", "ring", "middle", "index"]) {
    const centers = await page
      .locator(`[data-finger="${finger}"] rect.bone-shell`)
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }),
      );

    expect(centers, `${finger} should keep three phalanges`).toHaveLength(3);
    expect(Math.hypot(centers[1].x - centers[0].x, centers[1].y - centers[0].y)).toBeGreaterThan(
      10,
    );
    expect(Math.hypot(centers[2].x - centers[1].x, centers[2].y - centers[1].y)).toBeGreaterThan(
      10,
    );
  }
});

test("importing calibration JSON updates safety bounds and open positions", async ({ page }) => {
  await page.goto("./");

  await page.locator("#calibrationFile").setInputFiles({
    name: "desk-hand-calibration.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        index: {
          channel: 2,
          open_pulse: 820,
          closed_pulse: 1880,
          notes: "desk calibration",
        },
      }),
    ),
  });

  const indexSlider = page.getByRole("slider", { name: "食指脉冲", exact: true });
  await expect(page.locator("#calibrationSource")).toHaveText("desk-hand-calibration.json");
  await expect(indexSlider).toHaveValue("820");
  await expect(indexSlider).toHaveAttribute("min", "820");
  await expect(indexSlider).toHaveAttribute("max", "1880");
});

test("a manual pulse is written to the Arduino serial protocol", async ({ page }) => {
  await page.addInitScript(() => {
    const writes = [];
    window.__serialWrites = writes;

    const port = {
      readable: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("Ready.\n"));
          controller.close();
        },
      }),
      writable: new WritableStream({
        write(chunk) {
          writes.push(new TextDecoder().decode(chunk));
        },
      }),
      async open() {},
      async close() {},
      getInfo() {
        return { usbVendorId: 0x1a86, usbProductId: 0x7523 };
      },
    };

    Object.defineProperty(navigator, "serial", {
      configurable: true,
      value: {
        requestPort: async () => port,
        addEventListener() {},
        removeEventListener() {},
      },
    });
  });

  await page.goto("./");
  await page.getByRole("button", { name: "连接 Arduino" }).click();
  await expect(page.locator("#serialBadge")).toContainText("Arduino 已连接");

  await page.getByRole("slider", { name: "食指脉冲", exact: true }).fill("1400");
  await expect
    .poll(() => page.evaluate(() => window.__serialWrites))
    .toContain("2 1400\n");
});

test("a denied camera request leaves manual controls available", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        throw new DOMException("Camera permission denied", "NotAllowedError");
      },
    });
  });

  await page.goto("./");
  await page.getByRole("button", { name: "启动摄像头" }).click();

  await expect(page.locator("#visionNote")).toContainText("摄像头权限被拒绝");
  await expect(page.getByRole("slider", { name: "食指脉冲", exact: true })).toBeEnabled();
});

test("camera mode can start and stop a local preview stream", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 480;
        const context = canvas.getContext("2d");
        let frame = 0;
        window.__fakeCameraTimer = setInterval(() => {
          frame += 1;
          context.fillStyle = frame % 2 === 0 ? "#0b181d" : "#10242b";
          context.fillRect(0, 0, canvas.width, canvas.height);
        }, 50);
        window.__fakeCameraCanvas = canvas;
        return canvas.captureStream(20);
      },
    });
  });

  await page.goto("./");
  await page.getByRole("button", { name: "启动摄像头" }).click();

  await expect(page.getByRole("button", { name: "停止摄像头" })).toBeVisible();
  await expect(page.locator("#cameraBadge")).toContainText("摄像头已开启");
  await page.getByRole("button", { name: "停止摄像头" }).click();
  await expect(page.getByRole("button", { name: "启动摄像头" })).toBeVisible();
});

test("the dashboard has no horizontal overflow on a phone viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await expect(page.locator("#servoControls")).toBeVisible();
});
