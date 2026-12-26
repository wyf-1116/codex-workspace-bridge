# Codex Workspace Bridge

在 DeepSeek Harness 中查看项目优先级、工作区服务状态和最近一次成功请求。可选的 Codex MCP 配套工具可以登记本机目录、派发任务和跟进返修。

## 安装 Harness 插件

在 [最新稳定版](https://github.com/wyf-1116/codex-workspace-bridge/releases/latest) 查看对应的完整 40 位提交号。使用下列格式，将占位符替换为提交号后粘贴到 DeepSeek Harness Desktop 的「插件 → 添加插件」。固定提交号才能让 Harness 原生更新接口识别 Git 来源。

```text
github:wyf-1116/codex-workspace-bridge#<完整提交号>
```

打开「已安装插件 → Codex Workspace Bridge」。从 0.3.1 开始，详情页会向 GitHub 公开 API 检查稳定版，保持打开时每 15 分钟复查。出现「更新至 v…」后点击一次，由 Harness 的 updateBundle 执行同仓库更新。只有当前插件版本和发布版本参与比较。不会向 GitHub 发送工作区或登录信息。应用若提示需要重启，请保存工作后再重启。插件和 Codex 配套工具分开更新。

已有未固定提交的 Git 版本可从终端运行 `dsh plugin --profile desktop add "github:wyf-1116/codex-workspace-bridge#<完整提交号>" --ignore-scripts`，然后重启 Harness。先确认安装来源和当前 profile，备份配置及锁文件。使用本地路径的开发副本应手动维护。

也可以下载源码并解压，用本地文件夹的绝对路径安装。请选择含 `package.json` 和 `cordis.patch.yml` 的项目根目录。如果已经安装了同名本地包，请先核对来源，避免重复加载。旧版手动加载的插件需先停用，以免占用同一个通信接口。

## 配置 Codex

使用 Python 3.11+。先安装并登录 Harness，在应用菜单中安装 dsh 命令。下载或克隆本仓库，在根目录执行下列适用的命令。此步骤会安装用户级 Skill 和两个 stdio MCP 服务，并记录当前 Python 解释器位置。只支持默认用户配置目录。遇到已有不同版本时会停止，请先核对差异。

| 环境 | 命令 |
| --- | --- |
| macOS | `python3 -I -B codex/install.py` |
| Windows PowerShell | `py -3 -I -B -X utf8 codex/install.py` |

重启 Harness 和 Codex。打开一个空白测试目录，在 Codex 中输入以下提示词。

> 使用 $dsh-bridge 将当前空目录登记为中优先级。核对项目规则后，用 dsh_workspace_ensure 对同一目录登记两次，确认返回相同 ID。只验证登记，不向模型派工。

安装 Harness 插件不会自动修改 Codex 配置，也不会自动导入其他电脑上的项目。工作区需要在每台设备上独立登记。插件详情页的最近请求时间表示实际发生过的调用，不代表持续在线。

## 项目分工

| 级别 | 工作方式 |
| --- | --- |
| high | Codex 独立完成，拒绝向 Harness 派工 |
| medium | Codex 设计并验收，DeepSeek 实现与返修 |
| low | DeepSeek 自主开发，Codex 独立审查 |

在目标项目根目录运行 `bridge.py set medium`（脚本位于 `~/.codex/skills/dsh-bridge/scripts/`）可更新项目说明和本机登记。未登记、规则不符或已归档的项目不能派工。模型任务可能将项目上下文传送至模型服务商并产生费用。

## 开发与更新

- Harness 端入口为 `index.js`，前端和宿主代码分别位于 `client/`、`lib/`。Mac 使用用户私有 Unix socket，Windows 使用带随机令牌的命名管道。
- 在 macOS 上运行 `node --test test/*.test.js`。Windows 通信和实际桌面安装仍需 Windows 真机验证。
- Git 同步源码。更新时手动维护源码时执行 `git pull --ff-only`，按需要在 Harness 中更新插件，并核对已安装 Codex 副本的差异。不要提交运行状态、登录信息或项目记录。
- 卸载时在 Harness 插件管理器移除本包，在 Codex 中移除 `dsh_workspace` 和 `dsh_bridge`。已有项目文件和工作区不会自动删除。

## Codex 自动更新（可选）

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
