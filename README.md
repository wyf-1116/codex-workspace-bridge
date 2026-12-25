# Codex Workspace Bridge

在 DeepSeek Harness 中查看项目优先级、工作区服务状态和最近一次成功请求。可选的 Codex MCP 配套工具可以登记本机目录、派发任务和跟进返修。

## 安装 Harness 插件

在 DeepSeek Harness Desktop 的「插件 → 添加插件」中粘贴以下 Git 地址。确认包名为 `codex-workspace-bridge`，安装后在「已安装插件」打开详情。

```text
https://github.com/wyf-1116/codex-workspace-bridge.git
```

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
- Git 同步源码。更新时在另一台电脑执行 `git pull --ff-only`，按需要在 Harness 中更新插件，并核对已安装 Codex 副本的差异。不要提交运行状态、登录信息或项目记录。
- 卸载时在 Harness 插件管理器移除本包，在 Codex 中移除 `dsh_workspace` 和 `dsh_bridge`。已有项目文件和工作区不会自动删除。
