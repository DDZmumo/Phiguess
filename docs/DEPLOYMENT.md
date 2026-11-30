# Linux 与 NAT 部署

本机开发不要求安装 Docker。本文提供 Linux 单机／NAT 部署模板，入口端口、反向代理和 HTTPS 配置应按实际服务器环境调整。不要同时启动两个 API 实例：房间在内存，启动恢复逻辑也按单实例设计。

## 当前生产环境（2026-11-11）

生产站已迁移至阿里云杭州 ECS `101.37.236.207`，项目目录仍为 `/opt/phiguess`。`phiguess.cn` 和 `www.phiguess.cn` 的 A 记录指向该 IP，通过标准 443 端口各自提供 HTTPS。

- Nginx 模板：[phiguess.aliyun.conf](../deploy/phiguess.aliyun.conf)，安装位置 `/www/server/panel/vhost/nginx/phiguess.conf`。
- 后端服务：`phiguess.service`，Node 位于 `/opt/phiguess-node/bin/node`，PostgreSQL 17 仅监听本机。
- `PUBLIC_ORIGIN=https://phiguess.cn`；`ADDITIONAL_ORIGINS` 包含 www、direct 和保留的 IP 入口。数据库凭据仅保存在服务器 `.env`。
- Let's Encrypt 证书位于 `/etc/phiguess-acme/live/phiguess.cn/`。`phiguess-cert-renew.timer` 每日检查两次，通过 HTTP-01 自动续期，不依赖 Cloudflare 或 DNS API 凭据。
- 原入口 `http://211.154.18.252:10291/` 保留：静态页面由旧机提供，API 和 WebSocket 转发至阿里云，使用同一份数据库。旧机的 `phiguess.service` 已停止并禁用，避免两边同时写入。

迁移保留全部 storage 资源、头像与历史数据；切换前核对了 15 张表的记录数及内容指纹，并核对 3,053 个曲绘/原始素材文件的 SHA-256。旧机回退资料在 `/opt/phiguess-backups/aliyun-cutover-20261111/`，阿里云迁移资料在 `/root/phiguess-migration/`。恢复旧机写入前，必须先停止阿里云写入并同步最新数据库，不能直接启动旧快照。

## 静态资源 CDN

`cdn.phiguess.cn` 通过阿里云 CDN 中国内地节点加速。回源使用杭州 ECS 的 443 端口，Host 与 SNI 均为 `cdn.phiguess.cn`。独立 Nginx 配置允许公开文件、开屏曲绘、教程图片和玩家头像。头像更换时，URL 中的 `v` 参数随图片版本更新，CDN 缓存键保留该参数。

正式站启用 `PHIGUESS_EZ_CDN=1` 时，当前 EZ 题图、结算中的 EZ 题图缩略图和加密的下一题 EZ 预载通过 CDN 分发。游戏 API 先校验参与者、题号和阶段，再应浏览器的 `Accept: application/json` 请求返回不可缓存的下载地址。浏览器发起独立的匿名 CDN 请求。旧版客户端直接从同源 API 接收图片。预载密钥随切题状态下发。CDN 源站加载 `phiguess-ez-cdn.methods` 和 `phiguess-ez-cdn.locations`，为 EZ 路径提供匿名预检。将 `phiguess-ez-preload.tmpfiles` 安装为 `/etc/tmpfiles.d/phiguess-ez-preload.conf`，由系统定时清理过期密文。

`ACTIVE_MATCH_LIMIT` 设置单人和多人共享的同时活动对局上限，默认 100。单人首题在曲绘准备完成后有 90 秒供浏览器加载并确认。超时的对局记为中断并释放名额。

### OSS 素材源站

`static.phiguess.cn` 从杭州私有 OSS Bucket 回源音频、教程图片、固定教程 SVG 和特效资源。正式前端的 JS、CSS 和字体也使用该 Bucket，统一放在 `web/` 前缀下。更新素材时先更新 OSS 对象，再发布引用该素材的网页。覆盖原文件名时刷新对应 CDN 缓存。

已发布的公开曲绘也使用这个 Bucket，对象路径与 `/api/showcase/<曲绘 UUID>/image` 一致，内容类型为 `image/webp`。Bucket 保持私有，CDN 回源角色对 `api/showcase/*` 有读取权限。同步时以当前 `MediaService.stream('showcase')` 允许访问的公开预览为准。上传后核对 CDN 上的对象，再更新 `/etc/phiguess-media/public-oss/*.map`。每条记录写成 `"请求键" "/OSS 对象路径";`，公开曲绘的请求键为曲绘 UUID，教程和音频等素材的请求键为请求路径。正式站和 `cdn.phiguess.cn` 仅重定向清单内的 GET 和 HEAD 请求。曲库发布后同步清单，移除已下架的对象并刷新对应缓存。升级时将 `deploy/phiguess-public-oss.redirect` 与两个 Nginx 配置一并安装，执行 `nginx -t` 后重新加载。

`originals.phiguess.cn` 回源到独立的杭州私有 OSS Bucket，使用阿里云 CDN A 型 URL 鉴权，有效期 180 秒。游戏进程通过 `PHIGUESS_ORIGINAL_CDN_FILE` 读取仅服务用户可读的 JSON 文件，字段为 `signingKey` 和已上传 WebP 文件名数组 `keys`。文件放在仓库外。对局和结算 API 先执行各自的原图权限校验，再返回短期签名链接。旧版客户端和清单外的原图保留同源读取，新增原图上传后需更新该清单并重新加载游戏进程。

两个新域名使用同一张 SAN HTTPS 证书，CDN 控制面保存证书副本。切到 CDN CNAME 后使用 DNS 验证续证，将新证书同步到两个域名，并核对线上到期时间。

正式站和测试站可共用开屏曲绘和固定教程图。正式后端停服时，CDN 可从 `/opt/phiguess-cdn-public/current` 提供已核对两边一致的公开曲绘与教程图。曲库或教程生成算法变化时应同步更新这份公开素材快照。

生产前端使用以下构建命令。将生成的 JS、CSS 和字体上传到 OSS 的 `web/assets/`，将公开字体分别上传到 `web/fonts/` 和 `web/library/fonts/`，并为 CDN 回源角色授予 `web/*` 的读取权限。验证 CDN 提供正确的文件后，再替换主站 `index.html`。`PHIGUESS_PUBLIC_ASSET_BASE` 指定公开曲绘等资源使用的 CDN。

旧版前端链接的映射位于 `/etc/phiguess-media/public-oss/web.map`。`/assets/` 文件用文件名作请求键，例如 `"index-xxxx.js" "/web/assets/index-xxxx.js";`。`/fonts/` 和 `/library/fonts/` 文件保留带斜杠的完整请求路径作请求键。

```sh
PHIGUESS_PUBLIC_ASSET_BASE=https://cdn.phiguess.cn/ \
PHIGUESS_STATIC_MEDIA_BASE=https://static.phiguess.cn/ \
  npm run build --workspace apps/web -- --base=https://static.phiguess.cn/web/
```

源站配置见 [phiguess.cdn-origin.conf](../deploy/phiguess.cdn-origin.conf)。源站的 Let’s Encrypt 证书由现有 Certbot 定时器续期。源站续期完成后，将新证书和私钥同步至阿里云 CDN 的 HTTPS 配置，并验证节点呈现的新到期日期。[阿里云 HTTPS 证书配置](https://help.aliyun.com/zh/cdn/user-guide/faq-about-https/)

## 测试站

`test.phiguess.cn` 由 `phiguess-test.service` 运行，目录是 `/opt/phiguess-test`，Nginx 通过本机 3001 端口访问后端。数据库 `phiguess_test_site` 初始化时只复制曲库与曲绘索引。测试站使用独立的账号、头像、对局和生成目录，曲绘素材从杭州源站只读共享。

测试前端使用 `cdn.phiguess.cn` 根路径构建。将 `PHIGUESS_AVATAR_CDN_BASE` 设为测试头像基址，按测试站的构建产物上传前端静态文件。

```sh
PHIGUESS_AVATAR_CDN_BASE=https://cdn.phiguess.cn/test/ npm run build --workspace apps/web -- --base=https://cdn.phiguess.cn/
```

杭州源站的 CDN 配置引入 `/opt/phiguess-test/release/cdn-routes.conf`，为测试头像及旧测试构建提供 `/test/` 路径。测试站的结算和实时题图请求直接发往 `test.phiguess.cn`。

## 计划内重启

关闭游客登录的数据库迁移会记录 72 小时后的统一截止时间。已有游客可在期限内通过当前会话设置密码，转正保留原玩家 UUID。到期后管理进程自动清理未转正的账号和会话，独立运行游戏后端时由游戏进程执行。运行期间遇到暂时的数据库故障会自动重试，重启后沿用原截止时间。

### 邮箱验证码

使用已验证的阿里云邮件推送触发型发信地址。在游戏服务私有的 `EnvironmentFile` 配置 `PHIGUESS_MAIL_SENDER`、`PHIGUESS_MAIL_SMTP_PASSWORD` 和随机生成的 `PHIGUESS_EMAIL_CODE_SECRET`，其中验证码密钥至少 32 字节。验证码邮件同时包含 HTML 和纯文本内容。随服务部署 `apps/server/assets/mail-wordmark.png`，邮件使用与开屏页相同的 Aldrich 字标。

杭州主服将两个 `deploy/phiguess-mail-proxy.*` 单元安装到 `/etc/systemd/system/`，启用 `phiguess-mail-proxy.socket`，并设置 `PHIGUESS_MAIL_LOOPBACK=1`。中继只监听 `127.0.0.1:1465`，邮件客户端直接校验 `smtpdm.aliyun.com` 的 TLS 证书。

后端迁移 `027_account_email_verification.sql` 创建邮箱绑定记录和宽限期设置。在邮件连接和新前端验证通过后执行一次以下 SQL，开始计算既有账号的统一 24 小时期限。

```sql
UPDATE account_email_requirement
SET deadline = statement_timestamp() + interval '24 hours'
WHERE singleton AND deadline IS NULL
RETURNING deadline;
```

### 管理后台

本机可运行 `npm run preview:game -- --admin`，从 `http://127.0.0.1:5174/admin` 登录，账号为 `admin`，随机密码首次启动写入 `storage/preview/admin-password.txt`。加上 `--demo` 使用独立的 5184 端口和 `storage/admin-preview/` 数据库与密码文件。游戏账号和管理会话各自独立。

杭州原生部署先构建前后端并发布完整 `dist/` 和 `apps/web/dist/`。在原有 systemd 服务的 `EnvironmentFile` 配置 `PHIGUESS_ADMIN_ORIGIN=https://phiguess.cn` 和 `PHIGUESS_ADMIN_PASSWORD_FILE=/etc/phiguess/admin-password`。密码文件放入随机生成的至少 16 字符口令，限制为服务用户可读；可用 `PHIGUESS_ADMIN_USER` 自定义账号名。将**现有游戏服务**的启动入口替换为 `/opt/phiguess-node/bin/node /opt/phiguess/dist/apps/server/src/admin/main.js`，在维护窗口正常重启。该入口同时管理游戏监听和后台监听，沿用原有存档恢复流程。

Nginx 使用本仓库 `deploy/phiguess.aliyun.conf` 中的 `/admin`、`/maintenance/notice.json` 和维护页配置，在对外提供服务前执行配置检查。管理端仅监听回环地址 3020，域名须与配置的管理来源匹配。测试站需使用独立管理端口、密码文件和生成目录，并在其站点配置中指向对应端口和维护标记。若切换前站点还有手动设置的全站维护跳转，将入口交给新模板时应保留管理页面和 ACME 路由。

管理后台显示主机 CPU、内存、运行时间、网卡收发速率、后台请求往返时间、PostgreSQL 响应和游戏内存中的活动对局。强制结束将整场比赛记为中断。维护和停服会正常关闭游戏监听并保存运行状态，后台继续工作。维护说明及停服状态保存在 `GENERATED_ASSET_DIR/admin-offline.json`；Nginx 需要对此公告文件具有读权限。恢复服务后继续原对局。关闭投票或撤销社区别名会保留提案历史，只影响社区来源和后续创建的对局。

通过 `systemctl restart phiguess` 正常停止时，后端会等待已接收的请求完成，并保存仍在进行的对局和房间。重新启动后会恢复题序、判题状态与剩余时间，客户端可以通过现有的自动重连继续。恢复成功后删除临时快照。强制终止或异常退出时，尚未保存的运行状态按既有中断流程处理。

管理导航中的「玩家管理」支持改名、重置注册账号密码、封禁、解封以及分别删除玩家或游客。重置密码和封禁会撤销会话。删除后释放登录名、清除身份资料和公开榜单记录，已有对局和投票使用匿名历史关联。「排行榜」允许修订公开记录的总分、隐藏或恢复展示、永久删除榜单成绩。删除后不能重新发布该场成绩，个人对局历史仍保留。

「曲绘库」按歌曲和曲绘版本预览、修订画师或暂停整组曲绘参与新对局，清空画师修订可恢复导入值。「别名库」可搜索两个来源。Phi-Plugin 通过上游快照同步，管理端没有逐条写入接口；Phiguess 社区页允许修订已收录的别名，保留原投稿并检查同曲重复。提案的关闭和撤销仍在「别名提案」完成。

杭州正式游戏进程限制为仅访问回环网络。在这种部署中安装并启用 `deploy/phiguess-alias-sync.socket` 及对应的 `phiguess-alias-sync@.service`，在管理进程设置 `PHIGUESS_ALIAS_SYNC_WORKER=1`。点击同步会通过仅供服务组使用的本地套接字启动同步任务，复用定时同步的锁和上游校验。

在 `PHIGUESS_ADMIN_ACCOUNTS_FILE` 的管理员条目中设置可选 `playerId`，填写对应注册玩家的 UUID。管理员以该玩家登录正式站后，可以从「别名提案」直接通过或驳回投票中的提案。更新绑定后随服务重启生效。

玩家命名和别名投稿共用内置中英文违禁词表。可以通过 `PHIGUESS_BLOCKED_TERMS_FILE` 指定 UTF-8 文件补充词条，每行一条。空行和以 `#` 开头的行会跳过。服务启动时读取词表。

后台「别名提案」显示投稿人的 UUID 和提交 IP。IP 随新提案记录，旧提案仍可按玩家 UUID 处理。按玩家或 IP 封禁投稿时，会同时驳回匹配的投票中提案。投稿封禁和「玩家管理」的账号封禁支持 1 天、7 天、15 天、一个月或永久，可提前解封。月期限按北京时间的日历月计算。

## 静态维护页

`/maintenance/index.html` 可由前端静态目录直接提供。公告从同目录的 `notice.json` 读入，`reason` 对应维护原因，`startsAt` 与 `estimatedRecoveryAt` 使用含时区的 ISO 8601 时间（例如 `2026-11-29T11:00:00+08:00`），页面按北京时间展示。地址带 `?preview=1` 时可预览同一份公告及续局提示的样式。正式维护中，存档完成后将 `progressSaved` 设为 `true`，页面会提示玩家可在维护结束后继续原对局。表情包放入 `apps/web/public/maintenance/miss.webp`，随前端静态资源提供。

维护页页脚沿用 `apps/web/.env.production.local` 中的 `VITE_ICP_NUMBER`。生产构建生成 `dist/maintenance/filing.json`，随维护页静态资源部署。

## NAT 入口与 HTTPS

云服务商提供 NAT 映射时，将一个外部 TCP 端口映射到服务器入口端口即可，HTTP 接口和 Socket.IO 共用入口；PostgreSQL 5432 不映射公网。

- 若服务商提供 HTTPS 终止并支持 WebSocket，Caddy 可使用随附 HTTP 配置作为内部源站。
- 若只是高位 TCP 映射，浏览器地址形如 `https://你的域名:外部端口`。需要匹配域名的证书，通常可用 DNS 验证申请，再加载至 Caddy。
- 如果公网 80/443 可转发，可以另配 Caddy 常规自动 HTTPS。

`PUBLIC_ORIGIN` 必须是浏览器看到的确切来源（协议、域名、外部端口，不带末尾 `/`）。本项目默认 HTTP 配置用于本地验证/内部源站，不会自动为未知 NAT 入口申请证书。

服务商如果在 NAT 之前还有 HTTP 代理，Caddy 当前会将来路地址写入 `X-Forwarded-For`。这可能使限流按代理地址聚合。确认服务商的可信代理网段与真实 IP 头规则后再调整；不要无条件信任任意客户端伪造的头。

## 方案 A：服务器已有 Docker 时使用 Compose

1. 上传项目，保留 `package-lock.json`，不用上传 `node_modules` 或测试数据库。
2. 从 `.env.example` 创建 `.env`，设置随机 `POSTGRES_PASSWORD`（建议纯十六进制，避免 URL 特殊字符）、正确 `PUBLIC_ORIGIN` 和服务器入口 `HTTP_PORT`。
3. 将本地导入得到的 `storage/assets` 复制到服务器，并迁移对应数据库；素材文件和数据库必须保持对应。也可以在服务器离线导入，见下方。
4. 启动：

```sh
mkdir -p storage/assets
docker compose up -d --build
docker compose ps
curl -f http://127.0.0.1:8080/api/health/ready
```

API 容器启动时自动迁移数据库。数据库无宿主端口，API 只在容器网络开放，由 Caddy 转发。应用以非 root 用户运行，素材只读挂载。

Compose 通过同一个 Dockerfile 的 `server` 与 `frontend` 构建目标生成后端和 Caddy 镜像。前端生产产物放在 Caddy 的 `/srv/site`，公共网页资源与受保护的题图目录彼此独立。`VITE_DEMO_CATALOG` 默认未启用，生产构建不会自动导入合成曲库。

多人入口默认在生产构建中启用。`VITE_MULTIPLAYER_ENABLED=false` 可在构建时关闭入口；Compose 将同名 `.env` 值传入 Docker build args。它是前端构建参数，修改运行时环境而不重建前端不会生效。不要把 `NODE_ENV` 改为 development 来开启功能。

如需服务器导入，先把待导入目录放在 `imports/`，并使 `storage/assets` 可供容器 uid 1000 写入，然后执行（路径按实际 manifest 修改）：

```sh
docker compose run --rm -v "$PWD/storage/assets:/app/storage/assets:rw" -v "$PWD/imports:/imports:ro" api node dist/tools/import-assets.js /imports/song.manifest.json
```

Compose 默认把主机 `${HTTP_PORT}` 映射到 Caddy 容器 80。若需要自行终止 TLS，将 Caddy 配置挂载改为 `./deploy/Caddyfile.tls:/etc/caddy/Caddyfile:ro`，并增加证书目录只读挂载 `./certs:/certs:ro`。证书名称为 `fullchain.pem` 和 `privkey.pem`。TLS 示例仍在容器 80 上监听 TLS，以复用同一 NAT 映射；此时本机检查也需改成 HTTPS 并使用匹配的域名。

证书申请和续期需按你的 DNS 服务商配置；当前模板未包含 DNS 插件或自动续期任务。

## 方案 B：服务器也不使用 Docker

安装 Node.js 22.14+、PostgreSQL 17 和 Caddy，创建专用系统用户 `phiguess`，项目放到 `/opt/phiguess`。数据库创建独立的用户和数据库，凭据写入 `.env`，数据库只监听本机。

```sh
cd /opt/phiguess
npm ci --omit=dev
```

原生生产部署可将本地 `npm run build` 生成的后端 `dist/` 和前端 `apps/web/dist/` 一并上传。这样服务器安装生产依赖即可，不需要安装用于本机测试的 PostgreSQL 二进制开发依赖；不要上传 Windows 的 `node_modules`。

后端必须上传完整 `dist/`，包括 `dist/data/providers/` 中运行时需要的 JSON。0.4.0 的曲绘不在 Git 中：构建前单独准备 `apps/web/public/library/`、教学和主页背景资源，保留服务器的 `storage/assets/`、头像、源图与配置。首次离线初始化可执行 `node --env-file=.env dist/tools/sync-aliases.js --offline`。启用[自动更新别名库](AUTOMATIC-ALIASES.md)后，发布应用时不要用旧的离线快照覆盖已更新的数据；检查 `/api/library` 的歌曲数、日期和预览图片即可。

从含有曲绘历史的旧版本迁移到清理后的 Git 历史前，备份代码、数据库和私有资源。历史改写不应删除磁盘上的资源；切换源码时使用保留工作文件的方式，再更新新版本受跟踪的文件，避免用 `reset --hard` 或 `clean` 清除旧版曲绘。资源备份应独立于 Git。

设置 `.env` 的 `DATABASE_URL`、`PUBLIC_ORIGIN`、`ASSET_DIR=/opt/phiguess/storage/assets`、`AVATAR_DIR=/opt/phiguess/storage/avatars`、`NODE_ENV=production`、`TRUST_PROXY=1`。先创建 `storage/avatars` 与 `storage/generated` 并授予 `phiguess` 用户写权限。发布时同步 `packages/game-core/artwork/`，并按 [实时题图迁移说明](DYNAMIC-ARTWORK.md) 迁移素材。保护 `.env` 的读取权限。按服务器 Node 路径调整 `deploy/phiguess.service`，然后将其安装为 systemd 单元。

```sh
sudo cp deploy/phiguess.service /etc/systemd/system/phiguess.service
sudo systemctl daemon-reload
sudo systemctl enable --now phiguess
```

Caddy 原生配置把 `api:3000` 改为 `127.0.0.1:3000`，将静态文件 root 改为 `/opt/phiguess/apps/web/dist`，监听服务商映射的本地入口端口。只允许 Caddy 入口进入，禁止公网直接访问 3000/5432，确保 `TRUST_PROXY=1` 对应一层可信反代。

部署顺序为：上传新版本 → 构建/安装依赖 → 备份 → 重启单实例。重启会中断进行中的比赛，应选维护窗口。

本轮升级需包含 `db/migrations/015_multiplayer_race_survival.sql`，并同步更新的 `package.json` 与 `package-lock.json`。依赖 overrides 固定了安全版本，服务器应重新安装生产依赖；不要只覆盖 JavaScript 而继续使用旧的 `node_modules`。应用不接受压缩的 JSON 请求体，普通 JSON 请求及图片上传保持支持。

## 宝塔 Nginx 缓存与连接

原 NAT 部署的宝塔 Nginx 模板见 [phiguess.baota.conf](../deploy/phiguess.baota.conf)，公网 NAT 10291 对应本机 8080；当前生产部署使用上方阿里云模板。模板为带内容哈希的 `/assets/` 资源设置一年 immutable 缓存，HTML 使用 `no-cache` 以便发布后重新校验；未带哈希的教学和效果文件缓存一小时。宝塔全局 gzip 需已启用，并包含 JavaScript、CSS 和 `image/svg+xml`。

API 通过 HTTP/1.1 与独立 upstream 连接池复用后端连接，清空普通 API 的 `Connection` 头；Socket.IO 保留 Upgrade 配置。模板不启用 API 代理缓存，受保护题图仍遵循后端的 `private, no-store`。修改前备份站点配置，先执行 `/www/server/nginx/sbin/nginx -t`，通过后再用 `nginx -s reload` 平滑加载。静态缓存主要减少重复访问的下载，连接复用减少连接开销，不代表判题本身或公网延迟会大幅缩短。

## 备份与恢复

备份必须同时包含 PostgreSQL、`storage/assets`、头像目录（Compose 的 `avatar_data` 卷）与安全保存的配置。Raw/EZ 的无损 WebP 源图保存在 `storage/corpus/source`，也应另行留存；历史 PNG 校验信息保存在 `storage/corpus/lossless-webp-report.json`。Compose 数据库备份示例（Linux shell）：

```sh
mkdir -p backups
docker compose exec -T db pg_dump -U phiguess -d phiguess -Fc > backups/phiguess.dump
tar -czf backups/assets.tar.gz storage/assets
```

备份期间暂停素材导入，让数据库引用与文件集合一致。将备份复制到本地电脑或其他机器。恢复应先在空数据库和单独目录验证，确认后再切换生产，不要直接覆盖唯一数据副本。这里没有自动删除历史备份的脚本。

## 上线验收

依次验证公网 HTTPS、健康检查、两个真实设备的 WebSocket 连接、断线重连、HD/IN/AT 加载时间、完成一局与排行榜写入。10Mbps 的性能评估要使用最终 SVG 和真实 NAT 链路；本机测试不代表生产容量。
