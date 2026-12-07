# dsh-workspace-bootstrap-v4

**工作区插件引导** · DSH 插件 · v1.0.3

让每个已注册的工作区（包括 DS Bot 的工作区）都以链接形式携带 profile 里的本地插件；无限五代（IG5）的 bundle 条目一旦丢失，会自动重新注册。

## 它做什么

DSH 的插件作用域是 **profile**，不是工作区。工作区按路径访问插件时需要各自的入口，这个插件把这件事自动化：

- **启动时**同步一次全部工作区
- **每 60 秒**轮询 `workspace.json`，把新建的工作区补上
- IG5 的 profile 注册被清掉时**自愈**
- 注册了 `workspace_sync` 工具（`action=status|sync|verify`），任意工作区或 Bot 的会话都能直接调用

## 结构

```
dsh-workspace-bootstrap-v4/
├── package.json         v1.0.3，main: ./index.js
├── cordis.patch.yml     插件注册
└── index.js             全部逻辑（10KB）
```

## 安装

```bash
dsh plugin --profile web add /path/to/dsh-workspace-bootstrap-v4
```

## 来源

从本机 `~/.dsh/plugins/dsh-workspace-bootstrap-v4` 完整提取。

## 相关

- 全量同步脚本：`node ~/.dsh/bin/sync-workspace-plugins.mjs`
- 日志：`~/.dsh/logs/workspace-bootstrap.log`
- 状态：`workspace-bootstrap-status.json`
