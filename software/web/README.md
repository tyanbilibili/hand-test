# 灵巧手可视化调试台

这是一个无需构建的本地网页，用同一套 Arduino 文本串口协议调试六路舵机：

```text
Web Serial → Arduino → PCA9685 → Servo
```

页面支持六路独立脉冲控制、二维手形联动、张开/闭合预设、`servo_calibration.json` 导入、Web Serial 日志，以及基于 MediaPipe 的浏览器摄像头手势识别。

![灵巧手调试台预览](./debugger-desktop.png)

站点入口是 `index.html`，可以直接部署在仓库子路径下，例如：

```text
https://你的用户名.github.io/你的仓库名/
```

## 启动

1. 插好 Arduino 与舵机外接电源，确认共地。
2. 关闭 Arduino IDE 串口监视器以及正在占用串口的 Python 程序。
3. 双击 `start_debugger.cmd`，脚本会在本机启动页面并用 Edge 打开。
4. 点击“连接 Arduino”，在浏览器弹出的串口选择器中选择 Arduino 的 COM 口。
5. 先小幅移动滑杆验证动作方向，再使用“全部闭合”等大幅动作。

Windows 后续若提示脚本执行策略问题，可以在本目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start_debugger.ps1
```

停止后台网页服务时运行 `stop_debugger.cmd`。

## 部署到 GitHub Pages

项目已经包含 GitHub Pages 自动部署流程，发布时只会上传运行所需的页面、脚本、样式、许可证说明和本地 MediaPipe 资源，不会上传测试文件和本地服务脚本。

根据 GitHub 仓库根目录所在位置，使用对应的工作流：

- 仓库根目录是整个 `机械手` 工作区：使用根目录的 `.github/workflows/deploy-robotic-hand-debugger.yml`。
- 仓库根目录是 `Robotic-Hand-main`：使用 `Robotic-Hand-main/.github/workflows/deploy-debugger-pages.yml`。

部署步骤：

1. 将代码推送到 GitHub 的 `main` 或 `master` 分支。
2. 打开仓库的 `Settings → Pages`。
3. 将 `Build and deployment` 的 `Source` 设置为 `GitHub Actions`。
4. 等待 `Deploy robotic hand debugger` 工作流完成。
5. 打开工作流显示或 Pages 设置中显示的链接。

发布后，站点会自动获得 HTTPS，因此 Web Serial 和摄像头 API 可以在浏览器允许的安全环境里使用。

## 摄像头模式

点击“启动摄像头”并允许浏览器访问摄像头。页面会加载 MediaPipe 手部模型，在本地计算五指开合分数。画面不会上传。

手动调试、滑杆控制和摄像头识别都不依赖网络。MediaPipe 运行库和手部模型已保存在 `vendor/mediapipe/`，页面不会从外部下载模型。当前设计沿用原 Python 脚本的方法：

- 食指、中指、无名指、小指：用 `MCP–PIP–指尖` 关节角估算开合程度。
- 拇指：平均两个关节角，并映射到实际可用的 `0.4–1.0` 范围。
- 分数经过 `0.45 × 上次值 + 0.55 × 当前值` 平滑。
- 拇指旋转与弯曲目前共用同一手势分数，但在调试台中可分别手动调整。

## 导入标定参数

点击“导入 JSON”选择原标定脚本生成的 `servo_calibration.json`。页面会自动把每路的张开/闭合脉冲设置为滑杆安全边界，并将当前姿态设为新的张开位置。

文件示例：

```json
{
  "thumb_rotation": {
    "channel": 0,
    "open_pulse": 500,
    "closed_pulse": 1050,
    "notes": ""
  },
  "thumb_curl": {
    "channel": 1,
    "open_pulse": 2000,
    "closed_pulse": 650,
    "notes": ""
  },
  "index": {
    "channel": 2,
    "open_pulse": 770,
    "closed_pulse": 1970,
    "notes": ""
  }
}
```

不完整文件会保留其余通道的内置安全参数。通道号与控制表不一致时，导入会被拒绝。

## 安全说明

- 页面加载时只显示当前参数，不自动发送舵机命令。
- “全部闭合”和滑杆会按“实时发送”开关发送命令；调试时先把手指离开机械结构。
- 舵机不能由 Arduino 5V 供电。六个 MG90S 应使用外接 5V 电源，并与 Arduino/PCA9685 共地。
- 第一次使用某套机械结构前，应先运行原 `servo_calibration.py`，确认每一路的安全行程。

## 浏览器要求

- 舵机串口控制：桌面版最新 Microsoft Edge 或 Google Chrome。Firefox、Safari 和多数手机浏览器不支持 Web Serial。
- 摄像头手势识别：支持摄像头的现代桌面浏览器；手机端可查看界面和摄像头，但通常不能连接 Arduino 串口。
- GitHub Pages 提供的 HTTPS 是 Web Serial 和摄像头权限所必需的安全上下文。

## 测试

只运行映射与串口协议单元测试，无需安装依赖：

```powershell
node --test debugger-core.test.mjs
```

运行完整浏览器测试：

```powershell
npm install
npm test
```
