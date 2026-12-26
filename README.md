# Orca 灵动岛 & 声效副驾 (`island-copilot`)

> **macOS 顶部 OLED 物理融合灵动岛 + 离线 CESP 声效副驾 + Orca 侧栏分诊工作台**
>
> *A native macOS Dynamic Island companion (`CG Y=0` top-bar notch) & offline CESP audio copilot for Orca multi-bot orchestration — with Xuan Paper light / Deep Sea Night OLED dual themes, Bot & Bot Group deduplication, and 24h smart triage.*

---

## 核心特性

### 1. 真顶栏 OLED 物理融合 & 零挤压右侧图标
- **物理顶缘锚定（`CG Y = 0`、`layer = 27`）**：折叠态 `30pt` 纯黑 OLED 胶囊搭配左右 `12×12` 反向内凹流体耳，与顶部菜单栏无界融合；岛外透明舞台 **100% 鼠标穿透**。
- **零挤压原有右侧图标**：无刘海屏幕自动锚定「左侧应用菜单 ↔ 右侧图标群」真实安全空隙中点并预留 `≥96pt` 右侧留白，默认不常驻托盘槽位（右键灵动岛、点击 Orca 底栏或按 `⌥⇧I` 即可打开完整菜单）；MacBook 刘海屏自动居中贴合硬件刘海。

### 2. Bot / Bot 群组归类与 24h 智能降噪
- **按实体归类与去重**：`运行中` 与 `近期完成（24h）` 严格按 **Bot 群组名称（带 `群组` 微标） → 单个 Bot 名称 → 非 Bot 项目工作区名** 优先级展示，自动合并多源事件与并发引擎，彻底告别 `Agent 会话` / 引擎占位词刷屏。
- **双规则待办降噪**：同一会话已翻篇（`updated_at + 90s` 后有新活动或新事项）或静置超 `24h` 的 `Needs you` 自动收拢至底部单行抽屉；支持单条与批量 **双轨销账**（`✓ 完结` 同步关闭 Orca 原卡 / `× 隐藏` 仅本地隐藏）。
- **确定性一键直达**：点击任意 `↗ 直达` 自动前置宿主 Orca 窗口、解析并切换对应工作区/会话，非固定态自动平滑收岛。

### 3. 「宣纸白 × 深海夜 OLED」双皮肤联动
- 展开分诊台、秒批气泡与右侧 `island-deck` 面板默认跟随 Orca 实时外观，亦可在灵动岛底栏胶囊、顶栏图标、右键菜单或右侧面板一键切换 **`跟随外观 / 宣纸白 / 深海夜`**。

### 4. 离线 CESP 声效副驾 & 零 TCC 全局快捷键
- **三套离线 CESP 语音包（`openpeon.json`）**：`三国军师`（默认）、`魔兽苦工`、`禅意木鱼`（零人声纯器乐），内置 `0KB` Web Audio 深夜炉火细雨白噪音，并支持导入本地自定义 CESP 语音包。
- **零辅助功能权限（TCC）快捷键**：
  - `⌥⇧I`：展开 / 收起灵动岛
  - `⌥⇧M`：一键静音 / 恢复声效
  - `⌥Y` / `⌥N`：**动态生命周期注册**，仅在秒批气泡弹出时生效，关闭瞬间立即卸载，平时输入 `Option+Y` 仍正常打出 `¥`。

---

## 安装与启动

### 1. 在 Orca 中安装插件
在 Orca 插件市场搜索 **`灵动岛 & 声效副驾`**（`Backtthefuture/orca-island-copilot`）安装并启用。

- **非 macOS 平台（Windows / Linux）**：自动优雅降级为 Orca 右侧「灵动岛副驾」面板 + 底部状态栏指示，无需额外依赖、零报错运行。

### 2. macOS 一键构建并启动原生灵动岛伴侣（推荐）
在插件目录下执行构建脚本（需安装 macOS Xcode Command Line Tools）：

```bash
cd island
./build.sh
open -a "$PWD/dist/Orca灵动岛.app"
```

> 运行 `./build.sh` 时会自动调用仓库内纯 Python 标准库脚本（`island/scripts/generate_audio_packs.py`）在本地离线合成三套 CESP 声效包（12 条 `.m4a`）并打包进 `Orca灵动岛.app`，全程零联网下载、零第三方 Python 依赖。

启动后原生灵动岛自动通过本地环回认证桥接（`127.0.0.1`、`0600` 发现文件 + 随机 256-bit Bearer Token）与 Orca 插件毫秒级同步；即便在插件未授权或离线状态下，亦可独立直连运行。

---

## 本地开发与验证

```bash
# 插件规范与单测校验
orca plugin validate . --json
orca plugin check . --json
orca plugin inspect . --json
orca plugin test . --json

# macOS 原生灵动岛全量单测、CESP 音频校验与严格编译签名
cd island && ./test.sh
```

---

## English Overview

**Orca Dynamic Island & Sound Copilot** brings a native macOS `CG Y=0` top-bar Dynamic Island (`Orca灵动岛.app`) and an offline CESP sound copilot to Orca:

- **Zero Right-Icon Crowding**: Anchors at the true empty menu-bar gap midpoint on non-notch displays (`≥96pt` right buffer, no persistent status bar icon slot) and centers smoothly on hardware-notch MacBooks.
- **Bot & Bot Group Triage**: Deduplicates and groups active & 24h completed sessions by **Bot Group → Single Bot → Git Project**, filtering out moved-on and >24h stale items into a collapsible drawer with dual-track resolution (`Done` / `Hide`).
- **Dual-Theme Sync**: Follows Orca's light (Xuan Paper) and dark (Deep Sea OLED) themes in real time, with one-click switching in both the Island footer and right-sidebar panel.
- **Offline CESP Audio & Zero-TCC Hotkeys**: Includes 3 offline sound packs (`sanguo`, `warcraft`, `zen`) synthesized locally offline during `./build.sh` (zero network download), procedural rain ambient audio, and dynamic `⌥Y` / `⌥N` approval hotkeys registered only while a toast is visible.
- **Cross-Platform Safe**: Gracefully runs as a full Orca sidebar panel + status bar item on non-macOS systems.

## License

MIT © [Backtthefuture](https://github.com/Backtthefuture)
