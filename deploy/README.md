# DicomVision Web 部署

这里的配置用于把 DicomVision Web 版部署到一台 Ubuntu 服务器上：

- `web`：Nginx 容器，托管前端静态文件，并反向代理 `/api/`、`/socket.io/`、`/health` 到后端。
- `backend`：FastAPI + Socket.IO 后端容器，负责 DICOM 解析、渲染、PACS 下载缓存和上传文件处理。

默认部署目录：

```text
/opt/dicomvision/
  DicomVisionClient/
  DicomVisionServer/
```

## 先选择部署方式

- **新装并用 Actions 更新**。为 `DEPLOY_PATH` 保留专用空目录。需要初始化主机时，在该目录以外准备一份已核对的客户端源码，运行其中的 `sudo bash deploy/install-ubuntu.sh`，再按[自动部署](#github-自动部署)配置。不要在目标目录里先克隆 Git 仓库。
- **手工部署**。需要自己更新 Git 或管理 Compose 参数、挂载时，按下文准备源码。Actions 不接管已有 Git 检出目录。不要为切换方式而删除原来的 `.git`、配置或数据。
- **已有站点**。先按[升级已有站点](#升级已有站点)核对旧参数和备份，保留原部署方式。

## 手工部署的首次主机初始化

仅在尚未配置的新 Ubuntu 专机上使用下列初始化脚本。已有 Docker 的主机可跳过这一步。请先检查软件源、现有服务、磁盘和 SSH 管理入口。

```bash
sudo bash /opt/dicomvision/DicomVisionClient/deploy/install-ubuntu.sh
```

如果服务器还没有代码，可以先手动安装基础工具并拉取客户端仓库：

```bash
sudo apt-get update
sudo apt-get install -y git
sudo install -d -o "$USER" -g "$(id -gn)" /opt/dicomvision
git clone https://github.com/junforge-dev/DicomVisionClient.git /opt/dicomvision/DicomVisionClient
sudo bash /opt/dicomvision/DicomVisionClient/deploy/install-ubuntu.sh
```

脚本会写入 Docker 软件源、安装软件、启用 Docker，并在没有 /swapfile 时配置 2 GiB 交换文件。它不再写入 Docker 守护进程配置、指定第三方镜像站或自动启用防火墙规则。升级脚本不会撤销此前的主机修改。请由主机管理员复核[镜像源与服务配置](https://docs.docker.com/engine/daemon/)、[防火墙](https://documentation.ubuntu.com/server/how-to/security/firewalls/)、SSH 和 HTTPS 入口。

## 手动部署

普通站点默认从两个仓库的 `main` 更新。脚本先检查两个现有副本的分支和已跟踪文件。已有提交须能[快进](https://git-scm.com/docs/git-merge)，否则停止。不会改写原仓库的 remote 或强制丢弃提交。首次拉取需要 Git 访问权限。两个仓库依次更新，部署前仍应备份并核对目标版本。只有空闲的专用目录适合初次拉取。

**固定双端快照**时，请将配套源码放在上面的目录，并对下面命令加 `SKIP_GIT_SYNC=1`。脚本仅使用普通模板。需要并行验证时，按下文直接调用 Compose。

```bash
APP_DIR=/opt/dicomvision \
PUBLIC_ORIGIN=same-origin \
WEB_PORT=127.0.0.1:18080 \
bash /opt/dicomvision/DicomVisionClient/deploy/deploy.sh
```

脚本通过进程变量传入站点参数，调用 Compose 时使用 `--env-file /dev/null`。它会只读核对已有 `deploy/.env` 中的站点设置，不执行、自动加载或覆盖该文件。直接维护 Compose 的站点请继续显式传入自己的 `--env-file`。

上例仅监听服务器回环地址。先在服务器验证以下入口，经外层代理访问时按下表设置浏览器来源。

```text
http://127.0.0.1:18080/
http://127.0.0.1:18080/m
http://127.0.0.1:18080/health
```

如果服务已经通过 HTTPS 域名访问，`PUBLIC_ORIGIN` 必须使用 HTTPS 域名或 `same-origin`，不要配成 `http://...`，否则浏览器会拦截 WebSocket mixed content。

使用支持 `docker compose up --wait --wait-timeout` 的 Compose。脚本会等待服务端就绪，再检查内层代理的 `/health` 与手机入口 `/m`。180 秒内未就绪会报告失败。上传流程会恢复切换前的源码，已重建的容器仍需单独核对并视情况回滚。健康检查不覆盖外层认证、上传、WebSocket 或实际成像。

### 设置服务器数据源

随附镜像和 Compose 默认保留浏览器上传和服务端示例，禁止客户端直接指定服务器目录，同时关闭 PACS。桌面内置服务不受影响。已有 PACS 站点升级前需同时核对网页构建参数和服务端配置。

- 将站点置于认证入口之后。分别限制 HTTP、Socket.IO 轮询和 WebSocket 升级。工作区编号只区分会话。使用不同实例、端口和独立存储隔离不能互相信任的使用者。
- 确认出站连接只允许获准的归档端点后，按需为 Compose 设置 `WEB_PACS_ENABLED=true` 并重建两项服务。普通 `npm run build:web` 保留 PACS 入口，与限制访问的服务配套时设置 `VITE_WEB_PACS_ENABLED=false` 重新构建。隐藏按钮不能替代服务端授权。
- 保持 `WEB_SERVER_FOLDERS_ENABLED=false`。仅当所有访问者均可读取服务器进程可见的文件时才考虑启用。上传与缓存路径应为专用实目录。
- 升级验证使用合成数据。核对接收地址、上传前取消、确认后一次同源上传、断线恢复和退出后的再次访问。授权范围变化时注销旧会话并清除共享设备的站点数据。

**Web sources.** The supplied images and Compose profile default to uploads and the configured example. Server paths and PACS are disabled. Use an authenticated gateway and isolated storage for each trust domain. To enable PACS, restrict outbound connections to approved archives, set `WEB_PACS_ENABLED=true` in Compose and rebuild both services. A separately built website retains the PACS controls unless built with `VITE_WEB_PACS_ENABLED=false`. Match this setting to the service. Keep `WEB_SERVER_FOLDERS_ENABLED=false` for browser deployments.

### 数值切面与并行验证

直接运行 Compose 时，未指定 `WEB_PORT` 的站点与脚本一样绑定 `127.0.0.1:18080`。旧模板直接发布 80 端口，升级前请核对反向代理的上游地址。已有的显式绑定保持不变。请在受控入口配置认证和访问范围，并按 [Docker 端口说明](https://docs.docker.com/engine/network/port-publishing/)核查主机版本与防火墙。

支持的视图默认显示数值切面。需要改用远程位图时，在**构建**环境设置 `VITE_CLIENT_SLICE_RENDERING=0`，重建 Web 服务并重新载入页面。恢复数值切面时设为 `1` 后重建。该选项只影响显示路径，不能限制数据访问权限。Docker 构建不读取项目根目录的本地 `.env`。脚本不会生成新的 `deploy/.env`。

以下示例请在干净的终端执行。[Compose 的变量优先级](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/)中，终端已导出变量仍然生效，`--env-file /dev/null` 只排除文件。请检查实际的 `config` 输出。

在同一主机上比较两版时，为每套服务配置**不同的 Compose 项目名、端口和浏览器来源**，包括重建、查询及停止服务时的命令。只更换代码目录或端口，两套服务仍可能使用相同镜像、容器和数据卷。下面只打印配置，不会启动服务。

```bash
cd DicomVisionClient/deploy
WEB_PORT=127.0.0.1:18081 VITE_CLIENT_SLICE_RENDERING=0 \
  docker compose -p viewer-remote --env-file /dev/null -f docker-compose.yml config
WEB_PORT=127.0.0.1:18082 VITE_CLIENT_SLICE_RENDERING=1 \
  docker compose -p viewer-numeric --env-file /dev/null -f docker-compose.yml config
```

**Upgrade and parallel testing.** Direct Compose now defaults to `127.0.0.1:18080` like the deployment script. Check your proxy upstream if you relied on port 80. Keep existing site names and volumes for upgrades. For parallel trials, use separate [Compose project names](https://docs.docker.com/compose/how-tos/project-name/), ports and browser origins. Both examples only print the configuration. Set `VITE_CLIENT_SLICE_RENDERING` to `0` for remote images or `1` for numeric slices, then rebuild the Web service. This switch does not enforce data access restrictions.

### 升级已有站点

1. 保存配套的双端源码、配置和数据备份。手工升级前在站点外准备整套新版脚本，避免用旧脚本自更新时覆盖配置。记录当前项目名、端口、变量文件、叠加文件及顺序。沿用原来的 `-p`、`--env-file` 和全部 `-f` 参数，在原站点目录和候选目录分别执行 `docker compose … config`，仅在本机查看。核对 `name`、`services.web.ports`、`services.backend.environment` 中的上传及清理限额。找到 `services.backend.volumes` 中目标为 `/data` 的项，核对绑定路径，或用其 `source` 查顶层 `volumes` 下的实际卷名。还要与运行中容器的挂载核对。
2. 原 3.6.0 脚本的默认站点可使用新版脚本，默认项目 `deploy` 和卷 `deploy_dicomvision-data` 不变。旧版只在 `deploy/.env` 中保存的自定义项目名和限额须通过一致的进程变量显式传入。脚本若无法确认这些值或发现自动覆盖模板，会在更新前停止。请沿用原 Compose 参数，勿靠删除文件绕过检查。
3. **手工定制的站点请继续按原方式更新。** 上传更新会核对原模板中 `backend` 的 `/data` 挂载和默认卷声明，发现目录绑定、外置卷或非标准布局时会提前停止。该检查只识别模板的常见改动。历史命令行参数、外置配置和其他手工改动仍需人工核对，源码标记也不能证明挂载一致。若没有可核实的部署记录，先查清旧项目和 `/data`，再决定是否迁移。
4. 如需回退，先暂停写入并核实没有在途部署。保存失败现场，用备份的配套源码、模板、环境和原项目名恢复，再检查挂载、代理、`/health`、`/` 和 `/m`。不要运行 `down -v`。旧版部署脚本可能覆盖 `.env`，不要直接用它恢复自定义站点。

**回退官方 3.6.0 静态包。** 旧版 `sw.js` 激活时会删除同源下其他应用的 Cache Storage，并可能在断网时返回上次访问的页面。请保留 3.6.1 的缓存脚本、入口重新验证规则和访问控制。先在隔离环境验证，勿将旧包原样解压到运行站点。

在 3.6.1 客户端根目录执行以下命令。输入须为未修改的原版 ZIP，输出须为尚不存在、位于站点外的目录。命令会校验归档摘要，保留旧版页面和资源，只替换 `sw.js`。它不会部署或修改输入包。

```sh
python3 scripts/prepare_web_rollback.py DicomVision-web-v3.6.0.zip rollback-web
```

使用配套的 3.6.0 后端和独立测试数据。旧版后端没有新版的数据源限制，不能依靠新版环境变量限制它。只在受信任的隔离环境中演练。检查登录、设置、其他应用的测试缓存和一套合成图像。确认断网重新打开 `/m` 只显示重试页。重新升级后再核对授权与上传目的地。

**Rolling back the 3.6.0 static site.** The original worker can erase unrelated same-origin caches and serve a previous page offline. Run the command above from the 3.6.1 client checkout with the unchanged release ZIP and a new staging directory. Keep the current worker, entry revalidation and access gateway. Pair the staged frontend with the old backend in a trusted, isolated environment only. The old service lacks the new data-source restrictions. Check settings, other applications’ caches, offline navigation and synthetic image loading before restoring access.

**从旧版 Actions 切换来源。** 3.6.0 自动部署可能已把完整 HTTPS 地址写入站点的 `deploy/.env`。请先在受管目录外备份该文件。沿用原地址前，须核实它确实是本站授权的后端。若改为 `same-origin`，先确认当前站点已代理 API 和 WebSocket，再将旧文件中的 `PUBLIC_ORIGIN` 与两个仓库的 `JDCLOUD_PUBLIC_ORIGIN` 一并更新。外层终止 TLS 时按下表配置浏览器来源。原文件仍保留完整地址而工作流改用 `same-origin` 时，上传过程会在切换源码前停止。自动备份仅包含切换时的文件。

**回退到 3.6.0。** 原版 `docker-compose.yml` 在 `services.backend.environment.CORS_ORIGINS` 直接指定了通配符。单改进程变量或 `.env` 无法覆盖。请保留旧模板原件，将站点专用覆盖文件放到所有 `-f` 参数的最后，向该字段传入列有实际浏览器来源的 JSON 数组字符串。3.6.0 不识别 `same-origin` 来源标记。恢复前先用相同参数检查 `config` 中的最终名单、项目、端口和卷，再在受控入口核验浏览器访问限制。

先升级同版本的 DicomVisionServer，确认服务端支持 `CORS_ORIGINS=["same-origin"]`，再切换此模板。直接维护 Compose 的站点需要手工更新 `deploy/.env`，并核对入口代理对 `/api/`、`/health` 和 `/socket.io/` 的 Host、Origin 和 WebSocket 转发。模板保留 Host 中的非默认端口和浏览器原始 Origin。旧的全来源配置应移除。请勿将 `null` 或通配符作为站点来源。

| 访问方式 | PUBLIC_ORIGIN | WEB_BROWSER_ORIGIN |
| --- | --- | --- |
| 浏览器直接访问同一 HTTP 站点和端口 | `same-origin` | 留空 |
| 外层代理终止 HTTPS，浏览器同站访问 | `same-origin` | `https://viewer.example.org:8443` |
| 浏览器和后端使用不同主机或端口 | `https://api.example.org:9443` | `https://viewer.example.org` |

`PUBLIC_ORIGIN` 决定 Web 版请求发往何处。`WEB_BROWSER_ORIGIN` 是浏览器地址栏中的站点来源，只填协议、主机和非默认端口，省略末尾斜杠，不包含任何路径或凭据。若使用 `deploy.sh` 且 `PUBLIC_ORIGIN` 已指定完整 HTTP(S) 来源，脚本默认将同一地址用作浏览器来源。两者不同时需显式传入 `WEB_BROWSER_ORIGIN`。部署脚本通过环境变量传入这些值。使用 `same-origin`、`page-host` 等模式时按实际入口设置。仅切换 Web 域名也要重新生成部署配置并核验。

**核对 WebSocket 升级。** 通过 HTTPS 代理提供 iOS 或网页服务时，分别检查实际的 WebSocket 升级和首帧。轮询到达首帧只能证明轮询通道可用。仅设置 `WEB_BROWSER_ORIGIN` 可允许对应浏览器来源，无法替代外部连接协议的传递。内置 Nginx 模板按它接收请求时的协议设置 `X-Forwarded-Proto`。如在它前面终止 TLS，需按站点拓扑配置可信转发，使 ASGI 看到外部的 `https` / `wss`、主机和原端口。仅信任指定代理，入口应重设外部传入的转发头。可查阅 [Nginx 的 WebSocket 转发](https://nginx.org/en/docs/http/websocket.html)和 [Uvicorn 的代理配置](https://uvicorn.dev/settings/)。

部署脚本和 Compose 继续使用 `demo-web` 演示模式。单独构建 `Dockerfile.web` 默认使用 `web` 模式和当前站点。两种模式均可通过构建参数指定后端。HTTPS 站点需在入口代理同时转发 WebSocket 升级。内层 Nginx 只传递当前连接协议，不直接信任客户端声明的转发协议。请在实际浏览器分别打开 `/` 和 `/m`，核对首图、翻片与重连，并确认未授权的浏览器来源被拒绝。若需多个明确来源，可在服务端运维配置中按同版本服务器说明列出。

该模板仅配置 Web 部署。Electron 安装包内置本机服务有独立配置，请勿向桌面进程注入 Web 站点的来源列表。iOS 原生请求可省略 Origin。生产入口还需用户认证、访问控制与日志保护。内层访问日志已省略地址、查询参数和来源页面，外层代理及错误日志应单独检查。

## GitHub 自动部署

两个仓库都包含 `.github/workflows/deploy-web.yml`。推送到 `main` 或手动运行后，Actions 检出客户端和服务端。版本一致时，工作流先核对部署目标、浏览器来源和 SSH 认证配置，再打包上传并启动 Docker 部署脚本。缺少必填项或来源格式无效时，工作流在上传前报错，现有站点保持运行。

标准 Actions 使用另一仓库的 `main`，只比较版本号。相同的版本号不能证明两端是指定的一对提交。请勿用它部署试点。上传任务会替换受管的两个源码目录，勿在其中保留数据或手动修改。

上传工作流依赖 Ubuntu 的 `flock` 和 GNU `mv`。请先确认两个仓库引用的客户端都包含 `deploy/apply-upload.sh` 和 `deploy/check-site-settings.sh`。工作流在传输前检查这两个脚本，站点预检在切换源码前完成。冷构建仍需要从 GitHub 拉取后端锁定的 Isotome 依赖，或使用已验证的缓存。

- 工作流先在临时目录解包并核对两端，再持锁切换。客户端和服务端根目录及客户端 `deploy/` 下原有的普通 `.env` 文件会保留。部署参数仍以进程环境为准。旧 `.next`、`.previous` 目录不会轮换。Git 检出目录和来源不明的站点不会被接管。
- SSH 保持连接时，工作流等待部署结果。连接中断后后台任务可能仍在运行，请先核对 `/var/log/dicomvision/` 和容器状态。手动后台启动使用 `deploy/start-deploy.sh`，每次单独记录日志。
- 成功后，上一次源码保存在站点下的 `.dicomvision-upload/previous`。部署命令失败时，脚本尝试成对恢复源码。如果 `.dicomvision-upload/pending` 仍存在，先保留现场，核对运行中的任务、`saved` 和 `incoming`，确认恢复完成后再重新部署。
- 源码恢复不保证已启动的容器或数据卷回到原状态。请独立核对容器、卷、`/health`、`/` 和 `/m`，再通过受控入口试开一份测试检查。

请在**两个仓库**各自的 `Settings -> Secrets and variables -> Actions` 中配置同一套目标。已有站点若曾依赖旧默认地址，升级前先填入原 SSH 主机和实际站点来源。工作流不再代填公网主机或站点域名。

- `JDCLOUD_DEPLOY_HOST` 必填，使用 SSH 主机名或 IP 地址，省略协议和用户名。
- `JDCLOUD_PUBLIC_ORIGIN` 必填，对应上表 `PUBLIC_ORIGIN`。同站反向代理填 `same-origin`，也可沿用已配置的完整 HTTP(S) 来源。
- `JDCLOUD_WEB_BROWSER_ORIGIN` 对应上表 `WEB_BROWSER_ORIGIN`。浏览器和 API 分站时填写浏览器入口。外层终止 TLS 且后端只能看到内层 HTTP 时，若使用 `same-origin`，请明确填写对外 HTTPS 来源及非默认端口。
- SSH 认证至少提供一种，依次优先使用 `JDCLOUD_DEPLOY_PASSWORD`、旧名称 `DEPLOY_PASSWORD`、`DEPLOY_SSH_KEY_B64` 或 `DEPLOY_SSH_KEY`。
- `DEPLOY_USER`：可选，SSH 用户，默认 `root`。
- `DEPLOY_PATH`：可选，部署目录，默认 `/opt/dicomvision`。
- `JDCLOUD_WEB_PORT`：可选，Nginx 容器监听地址，默认 `127.0.0.1:18080`。

HTTPS 页面需使用同源或 HTTPS 后端。更换域名时请同步两个仓库的配置，按上面的入口检查清单复核。

## 常用运维命令

下列命令适用于脚本创建的普通站点。请保持原部署环境一致。使用自定义项目名、模板或变量文件时，查询、重启和停止也须传入同一组参数。

```bash
cd /opt/dicomvision/DicomVisionClient/deploy
docker compose --env-file /dev/null -f docker-compose.yml ps
docker compose --env-file /dev/null -f docker-compose.yml logs -f
docker compose --env-file /dev/null -f docker-compose.yml restart
docker compose --env-file /dev/null -f docker-compose.yml down
tail -f /var/log/dicomvision/deploy-*.log
```

## 注意事项

- 如果服务器在中国大陆并使用域名对外提供服务，通常需要 ICP 备案。
- 自动部署需要 GitHub Actions 能连通服务器 SSH 端口；如果部署日志出现 `Connection timed out during banner exchange`，需要检查云安全组、防火墙或 SSH 服务监听地址。
- 默认单批最多 20,000 个文件，文件总大小最多 2 GiB。Web 将它们放进一个表单，内层 Nginx 对整个请求限制为 2048 MiB。接近上限的批次加上表单开销可能返回 413。请按完整序列拆批，或同步调整前置代理、内层代理及服务端上限，核对完整性后再重建。
- 2 核 4G 可以跑 Web Demo 和轻量测试；大 CT、3D、4D 或多人并发会吃紧。

## 3.6.1 候选版的 Web 首页

在同一个站点下部署静态文件和对应版本的服务端。打开 `/m`，选择「上传文件」或「上传文件夹」。发送前请核对目标地址和文件清单。入口旁可直接切换中文和英文。

- 常规部署使用 `VITE_WEB_APP_MODE=web`，手机首先显示「上传文件」。未配置示例的服务仍可上传影像。
- 演示部署使用 `VITE_WEB_APP_MODE=demo-web`，手机首先显示「示例影像」。请确认服务端配置了可用的示例，或已包含生成的演示数据。
- 预览站点的备案文字只在 `dicom.zhaolin.online` 默认显示。自部署版本如需自己的文字，在构建 Web 包时设置 `VITE_WEB_ICP_LABEL`，也可通过 `Dockerfile.web` 的同名构建参数传入。更换文字需要重新构建。不要把敏感信息写入前端构建变量。

### Mobile Web in the 3.6.1 candidate

Open `/m` to switch languages or select files. Check the destination and file list before sending. Regular Web builds put **Upload files** first. Demo builds put **Demo study** first and need a sample on the server. Only the public preview host displays its registration label by default. A self-hosted build can supply its own text with the build variable or Docker build argument `VITE_WEB_ICP_LABEL`.

### 核对阅片来源和下载结果

升级后请刷新已有页面，用测试影像核对文件能否保存并重开。代理应保留以下响应头。跨源部署还需允许浏览器读取它们。

| 操作 | 需要保留的响应头 |
| --- | --- |
| 平铺窗值配置 | `X-DicomVision-Data-Version` |
| 平铺角标、预览和正式图像 | `X-DicomVision-Data-Version`、`X-DicomVision-Slice-Index` |
| 下载修改标签或移除身份字段后的 DICOM 副本，包括后台任务的下载 | `X-DicomVision-Data-Version` |
| 导出当前帧的 SC、SR 或 GSPS | `X-DicomVision-Export-Frame-Id` |
| 导出 PET/CT 配准文件或派生序列 | `X-DicomVision-Registration-Checked`、`X-DicomVision-PET-Display-Checked` |
| 同时提交本地调整的 PET 窗值或单位 | `X-DicomVision-Local-Display-Checked` |

请在代理上允许同一工作区的 `POST /api/v1/dicom/slice-identity`，并关闭影像接口的共享缓存。点星和跳转会核对当前序列，旧版服务可能无法确认。请先升级服务，再刷新所有客户端。

若缺少应有的校验信息，客户端会停止显示相应图块或交付下载。请检查前后端版本、响应头和跨源策略。桌面端写入本地目录时，若出现未能确认的提示，先检查所选目录，再决定是否重试。

### 静态资源与移动端首开

请把阅片器部署在单独的受控站点上。若前置网关返回登录页面、错误页或含身份信息的 HTML，设置 `Cache-Control: private, no-store`。不要延长首页、`/m`、`/index.html` 和 `/sw.js` 的缓存时间。浏览器首次访问、旧标签页和带查询参数的请求可能不受新版离线逻辑保护。切换登录身份后，请验证无权访问时仍返回拒绝或登录页，断网重开时不显示上次的检查。

Docker 构建时会为较大的脚本和样式生成 gzip 副本。接受 gzip 的浏览器优先接收压缩内容，其他浏览器仍能使用原文件。Nginx 只为 `/assets/` 下文件名带构建哈希的前端资源设置 30 天缓存。首页、`/m` 和 `/sw.js` 每次重新验证。影像接口、下载和 WebSocket 沿用原有代理行为。外层代理应保留 `Vary: Accept-Encoding`。升级后如看到旧页面或资源 404，请刷新页面并检查各服务实例是否提供同一版本。

### Static assets on mobile

The Docker build precompresses larger scripts and styles. The proxy keeps the originals for browsers that request them. Only files with build hashes in `/assets/` get a 30-day lifetime. Entry pages and the service worker revalidate on each request. Keep `Vary: Accept-Encoding` intact at any outer proxy. The static policy does not apply to images from the server, downloads or WebSocket traffic.

## 使用 3.6.1 静态包

将解压后的 Web 文件作为站点根目录。让同一站点把 `/api/`、`/socket.io/`（含 WebSocket 升级）和 `/health` 转发给同版本后端。访问站点的 `/health`，再分别打开 `/` 和 `/m` 验证桌面和移动布局。不要用文件管理器直接打开 HTML。

发布压缩包采用普通 Web 模式。Docker 演示模式默认使用容器内生成的合成 CT 模体，使用自备示例时只挂载获准公开展示的数据。两端的版本号不同会暂停自动部署，第二个仓库更新到相同版本后会重新检查。

### Static archive

Serve the extracted files at the site root. Proxy `/api/`, `/socket.io/` with WebSocket upgrades and `/health` on the same origin to the matching backend. Check `/health`, then open `/` and `/m`. The ZIP runs in Web mode. Docker demo mode uses a generated CT phantom by default.
