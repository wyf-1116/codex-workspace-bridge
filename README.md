# Codex Workspace Bridge

在 DeepSeek Harness 中查看项目优先级、工作区服务状态和最近一次成功请求。可选的 Codex MCP 配套工具可以登记本机目录、派发任务和跟进返修。

## 开发入口

本仓库统一维护 Codex 和 Harness 两端。请在下列源码目录修改，并从仓库根目录运行测试。

| 用途 | 入口 |
| --- | --- |
| Codex 派工、返修和 MCP | [Skill 与脚本](codex/dsh-bridge/) |
| Harness 工作区和会话归类 | [插件入口](index.js)、[宿主逻辑](lib/)、[面板](client/) |
| 工作区 MCP 通信 | [macOS](mcp_server.py)、[Windows](windows_mcp.py) |
| Codex 安装与市场打包 | [安装](codex/native.py)、[打包](codex/market.py) |
| 回归测试与发布 | [测试目录](test/)、[GitHub Actions](.github/workflows/release.yml) |

两平台运行 `python3 -B -m unittest discover -s test`，Windows 可将 `python3` 换为 `py -3`。macOS 另运行 `node --test test/*.test.js`，Windows 运行 `node --check lib/pipe.js`。

## 安装 Harness 插件

在 [最新稳定版](https://github.com/wyf-1116/codex-workspace-bridge/releases/latest) 查看对应的完整 40 位提交号。使用下列格式，将占位符替换为提交号后粘贴到 DeepSeek Harness Desktop 的「插件 → 添加插件」。固定提交号才能让 Harness 原生更新接口识别 Git 来源。

```text
github:wyf-1116/codex-workspace-bridge#<完整提交号>
```

打开「已安装插件 → Codex Workspace Bridge」。从 0.3.1 开始，详情页会向 GitHub 公开 API 检查稳定版，保持打开时每 15 分钟复查。出现「更新至 v…」后点击一次，由 Harness 的 updateBundle 执行同仓库更新。只有当前插件版本和发布版本参与比较。不会向 GitHub 发送工作区或登录信息。应用若提示需要重启，请保存工作后再重启。插件和 Codex 配套工具分开更新。

已有未固定提交的 Git 版本可从终端运行 `dsh plugin --profile desktop add "github:wyf-1116/codex-workspace-bridge#<完整提交号>" --ignore-scripts`，然后重启 Harness。先确认安装来源和当前 profile，备份配置及锁文件。使用本地路径的开发副本应手动维护。

也可以下载源码并解压，用本地文件夹的绝对路径安装。请选择含 `package.json` 和 `cordis.patch.yml` 的项目根目录。如果已经安装了同名本地包，请先核对来源，避免重复加载。旧版手动加载的插件需先停用，以免占用同一个通信接口。

## Codex 原生插件（推荐）

需要支持 `codex plugin` 的客户端、Git、Python 3.11+ 和已登录的 Harness。先在终端确认 `codex plugin marketplace add --help` 可用。使用 [最新稳定版的源码](https://github.com/wyf-1116/codex-workspace-bridge/releases/latest) 在根目录运行一次。默认用户目录下的旧版安装也走同一入口。

| 平台 | 安装或迁移 |
| --- | --- |
| macOS | `python3 -I -B codex/native.py` |
| Windows PowerShell | `py -3 -I -B -X utf8 codex/native.py` |

脚本通过 Codex CLI 添加 Git 市场 `wyf-bridge`，跟踪本仓库的 [stable 分支](https://github.com/wyf-1116/codex-workspace-bridge/tree/stable)。只安装本平台的插件。Mac 入口为 `dsh-bridge@wyf-bridge`，Windows 为 `dsh-bridge-windows@wyf-bridge`。两者包含同一 Skill 和 7 个工具。不要同时安装两个版本。脚本将初次下载的市场与本地发布源码比对，保留用户的 account.yml 和 Harness 需要的固定 bridge.py 入口。原有配置和脚本备份在用户目录的 `.local/state/codex-workspace-bridge/native-*` 下。遇到未知路径或用户改动会停止，请先核对差异。

启动 Codex 时由原生市场检查更新。需要立即检查时可执行 `codex plugin marketplace upgrade wyf-bridge`，然后重启 Codex 或开启新会话核对工具。原生模式不新增常驻服务、LaunchAgent 或 Windows 计划任务。迁移会在验证后移除本项目已启用的旧计划。旧进程仍可能使用旧版。Harness 插件继续通过其详情页更新，0.4.0 起面板区分两种安装方式。

原生更新信任 GitHub 的 stable 分支及 Codex 市场实现，客户端不会重复旧更新器的 gh 构建证明验证、三版快照或自动回滚。请保护分支写权限。若必须逐次验证证明，请继续使用旧模式。回退迁移时先关闭 Codex，移除本插件和专用市场，按备份恢复旧脚本和两个 MCP 设置，保留迁移后其他配置改动，移走 native.json 标记。旧计划需另行重新启用。

## 项目分工

| 级别 | 工作方式 |
| --- | --- |
| high | Codex 独立完成，拒绝向 Harness 派工 |
| medium | Codex 设计并验收，DeepSeek 实现与返修 |
| low | DeepSeek 自主开发，Codex 独立审查 |

在目标项目根目录运行 `bridge.py set medium`（脚本位于 `~/.codex/skills/dsh-bridge/scripts/`）可更新项目说明和本机登记。未登记、规则不符或已归档的项目不能派工。模型任务可能将项目上下文传送至模型服务商并产生费用。

### 会话自动归类

两端更新后，Bridge 收到会话编号并核对项目路径，即在本机 `~/.local/state/dsh-bridge/session-links/` 暂存项目路径、会话编号和时间。Harness 插件在启动时及运行期间每 30 秒检查一次。已有同路径工作区、项目仍为 medium 或 low 且规则匹配时，插件调用 Harness 的 `attachSession`。成功后删除对应请求。桌面端关闭或尚未添加工作区时保留请求，添加对应目录后自动重试。不会移动其他项目的会话或修改归档状态。

旧版会话没有归类请求，需单独核对来源并补录。不要编辑 Harness 内部存储。

### 控制派工上下文与核对用量

日常用 `dsh_status(compact=true)` 或 `bridge.py status --compact`，省略会话、规则摘要和逐轮记录。原有完整查询保持可用。中优先级只预读设计需要的接口，低优先级直接交代目标、可写范围和约束。返修集中反馈并复用会话。回报以 500 字为目标，风险和阻塞允许超出。验收时检查实际改动和新增文件，独立验证，遇到跨模块影响或失败再扩大排查范围。

在登记项目根目录用 `python3 ~/.codex/skills/dsh-bridge/scripts/bridge.py usage` 查看最近一次任务的 DeepSeek 用量。新任务会替换旧任务记录。总量已包含缓存读取，勿重复相加。纯 review 没有模型调用时为 0，缺少整轮用量时为 null，失败轮可能只包含已上报的步骤。

可追加 `--codex-total 12000 --baseline 20000` 计算示例中的 40% 节省率。两项分别填写同一任务从需求到验收的 Codex 实测增量和同等范围、相同验收标准下 Codex 独立完成的实测增量。负数表示增加。参数仅用于本次计算，未提供的指标显示 null。Bridge 不读取 Codex 对话记录，也不据此折算费用或订阅额度。


## 开发与更新

- Harness 端入口为 `index.js`，前端和宿主代码分别位于 `client/`、`lib/`。Mac 使用用户私有 Unix socket，Windows 使用带随机令牌的命名管道。
- Windows 通信和实际桌面安装仍需 Windows 真机验证。
- Git 同步源码。手动维护源码时执行 `git pull --ff-only`，按需要在 Harness 中更新插件，并核对已安装 Codex 副本的差异。不要提交运行状态、登录信息或项目记录。
- 卸载时在 Harness 插件管理器移除本包，在 Codex 中移除 `dsh_workspace` 和 `dsh_bridge`。已有项目文件和工作区不会自动删除。

## 旧版定时更新（与原生模式互斥）

在每台电脑上用当前用户安装 Python 3.11+ 和支持 `gh attestation verify` 的新版 [GitHub CLI](https://cli.github.com/)，先运行 `gh auth login --hostname github.com` 登录。使用可信的本仓库源码，在根目录执行一次。已使用 GitHub 版安装脚本的电脑也可以直接启用。

| 系统 | 启用 Stable |
| --- | --- |
| macOS | `python3 -I -B codex/install.py --auto-update` |
| Windows PowerShell | `py -3 -I -B -X utf8 codex/install.py --auto-update` |

macOS 注册当前用户 LaunchAgent，Windows 注册当前用户交互式计划任务。登录和每 6 小时检查一次，系统休眠时可能延迟。Windows 可在安装后执行一次下表的立即检查命令。无需保留源码目录。遇到旧版路径或文件冲突会停止，请先对比并备份，保留定制后再迁移。不要把本机凭据或项目记录提交到仓库。

在本仓库运行 `python3 -I -B codex/install.py` 加上下列选项。Windows 使用 `py -3 -I -B -X utf8`。离开仓库后可将脚本路径换成用户主目录内的 `.local/state/codex-workspace-bridge/update.py`。

| 选项 | 作用 |
|---|---|
| `--status` | 查看版本、通道、上次检查与错误 |
| `--update` | 立即检查，解除手动回滚后的暂停 |
| `--update --channel preview` | 跟随通过测试的 main 预发布包 |
| `--update --channel stable` | 回到稳定版 |
| `--rollback` | 回退一个受管版本，定时检查跳过刚回退的版本 |
| `--disable-auto-update` | 移除计划，保留安装文件 |

更新仅涉及 Skill、派工逻辑、两个 MCP 和更新脚本。保留最近三次变更前的快照，首次接管已有文件时另存 before-enrollment.json。发现文件改动、运行中的任务或验证失败时不切换，切换后探测失败会恢复。断电后下次运行会先检查未完成的事务。检查结果在本机 updates.json 和新版 Harness 面板显示。不会强制重启应用，已运行的 MCP 需重启 Codex 才加载新代码。Harness 插件仍通过插件管理器更新。

### 发布

main 推送后在 macOS 和 Windows 运行更新器测试，在 macOS 运行完整插件测试，在 Windows 检查管道脚本语法。测试通过后对 companion.json 创建 GitHub 构建证明，发布 preview-提交号。发布稳定版时递增 package.json 的三段版本号，流水线会创建对应的新 v 标签与 Release，已发布版本不会覆盖。发布权限即客户端代码执行权限，请保护 main 和工作流。客户端核对 SHA-256、仓库、工作流、main 来源和提交号，验证失败不会降级为未签名下载。

稳定版发布成功后，同一工作流通过 `codex/market.py` 生成独立的 stable 分支内容，包含 .agents/plugins/marketplace.json 和两个平台插件，不包含用户配置。不要手动编辑生成分支。可在本地执行 `python3 -B -m unittest discover -s test -p 'test_*.py'` 验证迁移与打包逻辑。
