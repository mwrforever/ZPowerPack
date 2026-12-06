---
name: storage-migration
description: 把 zcode 数据目录（~/.zcode/cli，主要是 rollout 遥测与 db）安全迁移到用户指定的磁盘位置：预拷贝→写配置→重启衔接→验收→显式清理，全程可回滚；迁移后异常时按 manifest 原值一键回滚配置。当用户要求"迁移 zcode 存储 / 释放 C 盘空间 / 移动 rollout 到其他盘 / 恢复存储配置 / 回滚迁移 / zcode 迁移后异常想回到原状"时使用。
---

# 存储迁移向导（含回滚）

把 `~/.zcode/cli` 数据目录迁移到用户指定磁盘，并承担迁移前后的恢复与回滚。核心脚本 `scripts/migrate/main.mjs`（迁移/清理）与 `scripts/migrate/restore-storage.mjs`（回滚）（Node，Windows）。

**三条铁律（向导全程反复向用户申明）：**
1. 全程不改名、不移动、不删除旧数据——删除只存在于最后一步"显式清理"，且需双重确认；
2. 回滚 = 按 manifest 记录的 config 原值回写 `storage.dir` / `storage.sessionDbPath` 两行（本文"恢复与回滚"一节）；
3. v2 目录（provider 配置）不迁移（已验证不跟随 storage.dir），config.json 固定原地。

## 迁移流程

### ① 确认目标目录与备份根目录
- 问用户要目标目录（如 `D:\zcode-data`）；备份根默认 `<目标>/zpowerpack-backup/`，允许用户改为任意磁盘路径。
- 向用户展示迁移范围：`rollout / exec / artifacts / agents / sessions / memories / plugins` 七个子目录 + `db`（在线备份）；**不含** v2 与 config.json。

### ② 展示体积清单
- 跑 `node scripts/migrate/main.mjs --target <目标> --dry-run --skip-waiter`，把输出的"预拷贝文件清单与体积"原样呈现给用户（含"合计约 X 个文件 / Y GB"）。

### ③ dry-run 确认
- 用户看过清单后明确确认（"确认开始迁移"）。如有异议，回到 ①。

### ④ 真跑
- 去掉 `--dry-run` 执行真跑：`node scripts/migrate/main.mjs --target <目标> [--zcode-exe <ZCode.exe 路径>]`
  - 默认会派生脱机 waiter（等 ZCode 完全退出 → 增量同步 → **manifest 回写同步完成时间戳 + 全程日志** → Windows Toast 通知 → 可选拉起）；
  - 用户选择"稍后自己重启"时无需额外参数；选"立即重启"时加 `--zcode-exe` 传入 ZCode.exe 绝对路径实现自动拉起。
- 脚本写完配置后即提示用户重启生效。**manifest 路径**（`<目标>/zpowerpack-backup/manifest.json`）与 **waiter 日志**（`<目标>/zpowerpack-backup/waiter.log`，UTF-8）必须告知用户并保留。

### ⑤ 重启衔接说明（告知用户两条路径）
- **立即重启**：waiter 接管——等退出 → 增量同步 → 自动拉起 ZCode；
- **稍后自己重启**：同步完成后弹 Toast；用户任意时刻重启。注意：同步完成前几秒内重启会缺尾巴——以 **manifest 的 `sync-complete` 阶段时间戳** / waiter.log 末行 / Toast 中的**同步完成时间**为准，未完成前勿启动。

### ⑥ 首启验收清单（重启后在新会话中执行）
逐项核对并让用户确认：
1. 会话历史完整可见；2. 插件正常加载（Settings → 插件）；3. 模型可用（发一条测试消息）；
4. 新会话的 rollout 落在新位置（`<目标>/cli/rollout/` 有新文件）；5. manifest 的 `sync-complete` 阶段时间戳早于首次启动时间（无该阶段或为 `sync-failed` 时，先看 waiter.log 排查，勿进入清理）。

### ⑦ 显式清理（验收全部通过后）
- 运行 `node scripts/migrate/main.mjs cleanup --manifest <manifest 路径>`；
- 脚本会列出将删除的旧数据子目录并**双重确认**（两次 y）；仅删除 manifest 记录的条目，config.json 与未记录目录一律保留；
- 清理完成 C 盘空间才释放。

## 恢复与回滚

把 `storage.dir` / `storage.sessionDbPath` 两键回写为 manifest 记录的迁移前原值。**旧数据全程未被移动或删除**，恢复配置即回到迁移前状态，无需搬动任何数据。

**第一步：定位最新 manifest。** manifest 位于迁移时配置的**备份根目录**下（默认 `<迁移目标>/zpowerpack-backup/manifest.json`）。查找规则按序尝试：
1. 问用户迁移时记录的 manifest 路径或迁移目标目录；
2. 默认位置：若用户知道目标目录（如 `D:\zcode-data`），则 `<目标>/zpowerpack-backup/manifest.json`；
3. 迁移日志（`zpowerpack-backup/waiter.log`）末尾记录的 manifest 路径。

**第二步：执行恢复。**

```
node scripts/migrate/restore-storage.mjs --manifest <manifest 路径>
```

脚本会：打印原值快照 → 回写两键 → 重新读取校验逐键一致 → 输出恢复后的 cli 存储根。任一步失败都会中文报错并保持现状（不会写半截配置）。

**第三步：提示用户。**
- **必须重启 ZCode** 后恢复才生效；
- 恢复后 zcode 回到迁移前的存储位置，会话历史/插件/模型与迁移前完全一致；
- 若此前已执行"显式清理"删除了旧数据，配置回滚后旧位置已无数据——此时不要再回滚，检查目标位置的数据与配置是否匹配。

**何时回滚：**
- 迁移后 zcode 启动异常、会话缺失、插件加载失败——先恢复配置回滚，再排查原因；
- 用户改变主意，不想迁移了——恢复配置即可（数据本来就没动）。

## 边界与风险提示（向导须主动告知）
- 配置写入后若 zcode 立即热加载，新写入会落新位置——增量同步会收敛，无数据丢失，但建议写完配置尽快重启；
- plugins/cache 若加载异常，回退方案：对 plugins 用 Junction 指回新位置或保留 C 盘（出现时再处理）。
