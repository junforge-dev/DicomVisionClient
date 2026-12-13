<p align="center">
  <img src="src/renderer/src/assets/brand/dicomvision-mark.png" width="72" alt="DicomVision logo">
</p>

# DicomVision

[简体中文](README.md) | [English](README.en.md)

**面向桌面、Web 与移动端的混合渲染 DICOM 医学影像工作站**

> **原生桌面性能推荐**：如果主要在桌面端本地阅片，并需要更完整的本地 OpenGL 渲染与高阶重建（含 Compare MPR、CT 灌注等），可以使用同生态的原生 Qt 6 桌面工作站 [VoxPlane](https://github.com/junforge-dev/voxplane)。

DicomVision 是一套面向医学影像浏览、定量分析与跨端访问的 C/S 架构 DICOM 工作站。前端基于 Vue 3、TypeScript 与 Electron 构建，后端基于 FastAPI、Socket.IO、VTK 与共享医学影像内核 [Isotome](https://github.com/junforge-dev/isotome) 提供服务端计算，并在 Electron 桌面端、浏览器 Web 端与原生 [iOS 客户端](https://github.com/junforge-dev/DicomVisionIOS) 间保持一致的工作流体验。

## 生态与入口

- [3.6.0 预发布版下载](https://github.com/junforge-dev/DicomVisionClient/releases/tag/v3.6.0) · [升级说明](release-notes/v3.6.0.md) · [正式版 3.2.5](https://github.com/junforge-dev/DicomVisionClient/releases/tag/v3.2.5)
- 3.6.0 提供 Windows 安装包、Web 静态包和 Windows 服务端。请使用同版本的 Client 和 Server。Web 包默认使用同源后端，部署方式见[部署说明](deploy/README.md)。
- 支持在源切片上查看、编辑和重新导出受支持的标准 DICOM SEG。无法核实来源的旧测量仍保留，但会隐藏。请在升级前备份工作区并保留原图。
- [在线预览](https://dicom.zhaolin.online/)依赖独立服务，连接失败时可使用 Windows 版或本地部署。
- **仓库生态**：[DicomVisionClient](https://github.com/junforge-dev/DicomVisionClient) · [DicomVisionServer](https://github.com/junforge-dev/DicomVisionServer) · [DicomVisionIOS](https://github.com/junforge-dev/DicomVisionIOS) · [Isotome 内核](https://github.com/junforge-dev/isotome) · [VoxPlane 桌面工作站](https://github.com/junforge-dev/voxplane)

## 架构亮点

- **Hybrid-Plane 混合渲染架构（默认启用）**：自 v3.3.0 起默认采用客户端数值渲染（WebGL2 / Canvas）。服务端传输未加窗的原始数值切片，2D、MPR 与 PET/CT 融合中的调窗（WW/WL）、反白、伪彩、缩放与平移均在客户端即时完成，无需往返后端；3D 体绘制与面绘制保留后端 VTK GPU 渲染并通过 WebP 静帧或 WebRTC 低延迟视频流传输。
- **状态一致与模式控制**：通过 `Remote frameId / dataVersion` 契约校验帧一致性，并内置运行时 `ImagingMode` 热切换控制器（同时已包含 `Hybrid-Volume` 与 `Pure Client` 底层提供器基础实现）。
- **共享开源内核（Isotome）**：DicomVisionServer 的 23 项核心服务与 VoxPlane 共享 [Isotome](https://github.com/junforge-dev/isotome)（`isotome-core`、`isotome-ai`、`isotome-pacs`），确保像素解码、几何重采样、定量计算与物理 QA 口径一致。
- **安全导入保护**：支持 DICOM 文件、目录与 ZIP / 7z / RAR 压缩包；压缩包在服务端临时工作区按路径安全、条目数、解压体积与压缩比阈值严格校验后导入。

## 功能矩阵

| 模块 | 核心能力 |
| --- | --- |
| **数据导入与 PACS** | 本地文件、目录、拖拽及 ZIP/7z/RAR 压缩包导入；PACS DICOMweb（QIDO-RS / WADO-RS）与传统 DIMSE（C-ECHO / C-FIND / C-GET）查询与拉取。 |
| **2D 浏览与对比** | Stack 浏览、序列平铺（Montage）、多序列 Compare、多宫格 Layout；本地即时调窗、反白、伪彩 LUT、缩放、平移、旋转、翻转与同步浏览。 |
| **MPR、CPR 与 4D** | 正交与斜切三平面 MPR、MIP/厚层投影、十字线联动旋转；曲面重建 CPR（路径绘制/编辑、展开图、垂直断面及导出）；多时相 4D 同步播放与 FPS 控制。 |
| **3D 可视化** | 后端 VTK VR 体渲染与 Surface 面绘制，支持自适应预设（AAA/CT/CTA/MR/CBCT）、去床板、自由裁剪、标准解剖朝向与 WebP / WebRTC 双传输模式。 |
| **PET/CT 融合** | CT、PET、融合及四宫格/单视口切换；SUV / SUL / %ID/g 等定量单位显示、强度范围调节、手动刚性配准及配准保存。 |
| **测量、标注与工作区** | 线段、角度、曲线、矩形、椭圆、自由轮廓测量与文本/箭头标注；实时草稿与 ROI 统计；支持工作区文档保存、恢复与跨端布局。 |
| **分割与 VOI** | MPR 阈值分割、球形 VOI、分割叠加层和区域管理。将标准二值 DICOM SEG 与源影像载入同一工作区，双击 SEG 可逐层编辑各分段，并导出新的 DICOM SEG。 |
| **本地 AI（CT）** | 支持 TotalSegmentator CT 多器官与肾囊肿分割、MONAI 肺结节候选检测及 PyRadiomics 组学分析（需在本机单独配置兼容 Python 推理环境与模型，安装包不内置权重）。 |
| **CT 物理 QA** | 点源 Bead MTF（高斯/Tukey 与斜坡/边缘分析）、斜坡线 Ramp FWHM 与层厚分析、CT 水模 QA（CT 值、噪声、均匀性与外部空气报告）。 |
| **DICOM 与导出** | DICOM Tag 树查看、VR 感知编辑、批量修改与选择性元数据导出（不改变原始像素）；支持 PNG（原尺寸/HD/2K/4K/方向标/比例尺预览）、DICOM、DICOM SR 与 GSPS 导出。 |

## 使用边界说明

- **临床与研究边界**：本软件面向医学影像浏览、教学与科研验证，不替代临床诊断或合规医疗器械决策；自动分割与 AI 候选结果须由专业人员复核。
- **元数据导出边界**：选择性 DICOM 元数据拷贝仅处理勾选字段，不会擦除像素内烧录文字（Burned-in Text），不可直接作为合规匿名化模式。
- **架构与版本边界**：`Hybrid-Volume` 与 `Pure Client` 渲染提供器目前处于底层与单元测试就绪阶段，尚未接入默认主视口；`Compare MPR` 与 `CT Perfusion`（CT 灌注）仅在 [VoxPlane](https://github.com/junforge-dev/voxplane) 中提供。

## 演示与截图

<img src="./screenshots/basic_operations_demo.gif" alt="DicomVision 基础操作演示" width="880">

| 工作区首页 | 已加载序列 |
| --- | --- |
| <img src="./screenshots/home_page.png" alt="DicomVision 工作区首页" width="420"> | <img src="./screenshots/home_page_loaded_series.png" alt="已加载 DICOM 序列" width="420"> |

| PET/CT 融合 | PET/CT 手动配准 |
| --- | --- |
| <img src="./screenshots/pet_ct_fusion.png" alt="PET/CT 融合浏览" width="420"> | <img src="./screenshots/pet_ct_fusion_registration.png" alt="PET/CT 手动配准" width="420"> |

| MPR 与斜切 | 4D 时相 |
| --- | --- |
| <img src="./screenshots/mpr_rotate.png" alt="MPR 斜切与十字线旋转" width="420"> | <img src="./screenshots/4D.png" alt="4D 时相播放" width="420"> |

| MTF/FWHM | 分割与 VOI |
| --- | --- |
| <img src="./screenshots/mtf_fwhm_1.png" alt="MTF/FWHM 分析" width="420"> | <img src="./screenshots/segmentation_voi.png" alt="MPR 阈值分割与 VOI" width="420"> |

| 水模 QA | 浅色主题 |
| --- | --- |
| <img src="./screenshots/water_phantom_qa.png" alt="水模 QA" width="420"> | <img src="./screenshots/theme_light.png" alt="浅色主题" width="420"> |

| PACS 数据源 | PACS Browser |
| --- | --- |
| <img src="./screenshots/pacs_dicom_import.png" alt="PACS DICOMweb 和 DIMSE 设置" width="420"> | <img src="./screenshots/pacs_dicom_import_1.png" alt="PACS Browser 查询与导入" width="420"> |

| 测量工具 | DICOM Tag |
| --- | --- |
| <img src="./screenshots/measure_line_angle_rect_ellipse.png" alt="线段、角度、矩形和椭圆测量" width="420"> | <img src="./screenshots/dicomTags.png" alt="DICOM Tag 查看" width="420"> |

| 拖拽导入 | DICOM 元数据副本 |
| --- | --- |
| <img src="./screenshots/drap_import.png" alt="拖拽导入 DICOM" width="420"> | <img src="./screenshots/deIndentifyExport.png" alt="选择 DICOM 元数据字段" width="420"> |

<details>
<summary>展开查看 Web 移动端响应式界面截图与演示</summary>

<img src="./screenshots/mobile_use_gif.gif" alt="DicomVision 移动端操作演示" width="380">

| 移动端首页 | 移动端 2D | 移动端 MPR |
| --- | --- | --- |
| <img src="./screenshots/mobile_home_page.png" alt="移动端首页" width="240"> | <img src="./screenshots/mobile_2d.png" alt="移动端 2D 浏览" width="240"> | <img src="./screenshots/mobile_mpr.png" alt="移动端 MPR" width="240"> |

| 移动端 4D | 移动端 PET/CT | 移动端设置 |
| --- | --- | --- |
| <img src="./screenshots/mobile_4D.png" alt="移动端 4D" width="240"> | <img src="./screenshots/mobile_pet_ct_fusion.png" alt="移动端 PET/CT 融合" width="240"> | <img src="./screenshots/mobile_setting.png" alt="移动端设置" width="240"> |

</details>

## 快速开始

### 1. 启动后端服务（DicomVisionServer）

```bash
cd ../DicomVisionServer
uv sync
uv run python run.py
```

默认服务地址：`http://127.0.0.1:8000`（OpenAPI 文档：`/docs`，Socket.IO：`/socket.io`）。

### 2. 启动桌面端或 Web 端（DicomVisionClient）

```bash
cd ../DicomVisionClient
npm install

# 启动 Electron 桌面开发模式
npm run dev

# 或启动独立 Web 开发服务
npm run dev:web
```

指定自定义后端地址示例：

```bash
DICOM_VISION_SERVER_ORIGIN=http://127.0.0.1:8000 npm run dev
```

构建生产级 Web 静态资源：

```bash
VITE_BACKEND_ORIGIN=https://your-backend.example.com VITE_WEB_APP_MODE=web npm run build:web
```

## 开发脚本与发布流程

### 常用脚本

- `npm run dev`：启动 Electron 桌面开发运行时
- `npm run dev:web`：启动 Web Vite 开发服务
- `npm run build`：构建 Electron `main`、`preload` 与 `renderer`
- `npm run build:web`：构建独立 Web 前端至 `dist-web/`
- `npm run preview`：本地预览已构建的 Electron 产物
- `npm run typecheck`：运行 `vue-tsc` 与 `tsc` 类型检查
- `npm run test:run`：运行 Vitest 全量单元测试
- `VITE_CLIENT_SLICE_RENDERING=1 npm run test:e2e`：运行 Playwright 端到端测试（默认数值切片管线）
- `npm run generate:api-types`：从 `DicomVisionServer` OpenAPI 规范同步生成前端类型
- `npm run release:win`：构建内置后端并打包 Windows 安装器
- `npm run release:mac`：在 macOS 上构建内置后端并打包 DMG / ZIP
- `npm run release:mac:publish -- --tag vX.Y.Z`：在 macOS 上生成校验文件并上传 DMG / ZIP 至对应 GitHub Release

### 跨平台发版流程

1. 先确保 `DicomVisionServer` 与 `DicomVisionClient` 已将同名版本标签 `vX.Y.Z` 推送到 GitHub 远端。
2. 标签触发 Windows 安装包、Web 静态包与 Windows 服务端的草稿构建。核对两端提交、附件和 SHA-256 后按发布通道公开。
3. macOS 本地构建仅用于验证。公开分发前需完成正式签名和公证。

服务端接口、部署与 PyInstaller 打包细节请参见 [DicomVisionServer README](https://github.com/junforge-dev/DicomVisionServer)。

## 联系与反馈

如有问题、建议或希望参与改进，欢迎联系：`5769389@qq.com`
