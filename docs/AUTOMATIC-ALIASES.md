# 自动更新别名库

自动同步使用 Catrong/phi-plugin 的 `resources/info/nicklist.yaml`，每 15 分钟检查一次。下载固定到 Git 提交，校验文件 SHA、文件大小、YAML 格式及曲目覆盖，保留 `data/catalog/aliases.local.json` 中的本地别名。

同步在独立进程中完成，通过数据库事务一次性发布。下载失败、数据异常缩减或文件写入失败时保留原版本；无变化时跳过写入。历史快照和同步状态保存在 `storage/library/`。定时服务使用文件锁防止同时同步。

## 生效范围

曲目导入和别名同步会补充中文曲名与别名的繁简写法。繁体用于答题和搜索，普通写法用于别名库列表和复制。

- 进行中的游戏已保存创建时的曲目/别名快照，包括无尽房间后续循环；更新不改变正在进行的判题。
- 新创建的游戏从数据库读取新别名，不需要重启后端。
- 别名库页面打开期间每 30 秒刷新，重新进入页面或切回浏览器时也会刷新。后台刷新保留当前曲包、搜索内容和打开的歌曲，失败时保留已加载的内容。

## 安装定时任务

先构建并上传同步工具对应的 `dist/tools/` 文件。服务器需已部署生产依赖，Node 路径如不一致，修改 service 的 `ExecStart`。

```sh
install -d -o phiguess -g phiguess -m 750 /opt/phiguess/storage/library
cp deploy/phiguess-aliases-sync.service deploy/phiguess-aliases-sync.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now phiguess-aliases-sync.timer
systemctl start phiguess-aliases-sync.service
```

该任务需要访问 GitHub HTTPS API；主游戏服务可继续保持仅允许本机网络的限制。安装和后续更新都不需要重启 `phiguess.service`。

手动触发与检查：

```sh
systemctl start phiguess-aliases-sync.service
journalctl -u phiguess-aliases-sync.service -n 30 --no-pager
systemctl list-timers phiguess-aliases-sync.timer
```

预览更新但不写入：

```sh
cd /opt/phiguess
/opt/phiguess-node/bin/node --env-file=.env dist/tools/sync-aliases.js --dry-run
```

`--offline` 使用仓库固定快照，仅用于离线初始化或明确需要回退的场景。启用在线同步后，不要在每次部署时用旧的离线快照覆盖已更新的数据。

## 部署备案号

源码不包含真实备案号。仅在部署环境的 `apps/web/.env.production.local` 中设置 `VITE_ICP_NUMBER` 后构建前端；未设置时不显示备案链接。该文件及构建产物均被 Git 忽略，不应提交到公共仓库。示例见 `apps/web/.env.example`。
