# AGENT.md — mQuickCalc 部署协议（现行版）

> **任何 agent (TRAE / WorkBuddy / 新会话 / 人类) 接手 mQuickCalc 时必须先读本文件**
> 上次核实：2026-11-08（待办 D1+D2：文档纠偏 + 部署链单通道核实）
> 性质：项目宪法，低频修改。运行时状态看 `C:\TOOL\.workbuddy\memory\`
> 现行规划与待办：`C:\TOOL\tools-roadmap-20261108.html`
> 本版标记：`D1D2-STATUS-20261108`

---

## 0. 一句话结论

**唯一生效的上线入口：`git push origin main` → GitHub Actions `.github/workflows/deploy.yml` → `wrangler pages deploy` × 4。**

2026-09-18 旧版「GitHub Actions 额度耗尽，只走 ECS `/opt/mquickcalc/scripts/deploy.sh`」**已废止并证伪**：
Actions 近 6 次 push 全部 `success`，4 个生产 Pages 项目的 commit 与 GitHub `main` 逐一对应；
ECS 脚本、工作副本与凭据仍在服务器上，但自 2026-09-18 起再未运行、无 cron / systemd timer，**禁止执行**。

---

## 1. 核心事实（2026-11-08 实测）

| 项目 | 值 |
|---|---|
| Canonical 源码 | GitHub `eyetoolkit/mquickcalc-monorepo`，分支 `main` |
| 核实时的 main HEAD | `903f3b9d6`（2026-11-08）；本文件提交后会前进，以 `git ls-remote` 为准 |
| 生产 Pages 项目 | `mquickcalc` / `mquickcalc-finance` / `mquickcalc-health` / `mquickcalc-cover` |
| 源码目录 | `packages/site-main` / `site-finance` / `site-health` / **`site-insurance`（→ cover，名字不对称，别改错）** |
| Cloudflare Account | `00cb5cd6be4881053e57a338ce62de2f` |
| 唯一入口 | GitHub Actions `deploy.yml`（`push: branches: [main]` + `workflow_dispatch`） |
| CF 部署触发类型 | `ad_hoc`（wrangler 直传，带 `--commit-hash=${{ github.sha }}`） |
| CI 校验 | `pr-check.yml`：build + 文件数 + JSON-LD + H1 关键字检查 |
| 线上页面 | 源码 234 个 HTML；线上 sitemap 可索引 204（72/60/41/31） |
| ECS 状态 | `/opt/mquickcalc/scripts/deploy.sh` 保留但**已停用**；最后日志 2026-09-18 20:39；无 cron / timer；工作副本 HEAD `a579e2c`（落后 51 天） |

---

## 2. 现行部署模型（唯一入口）

```
本地开发 → git push origin main
              ├─ pr-check.yml   → build + 文件数 / JSON-LD / H1 校验
              └─ deploy.yml     → node tools/build.mjs
                                  → wrangler pages deploy × 4
                                     (mquickcalc / -finance / -health / -cover)
                                  → CF Pages production，commit-hash = github.sha
```

### 连续两次 push 的线上一致性（D2 验收证据）

| push (UTC) | GitHub HEAD | Actions deploy run | 4 个 Pages 生产部署 (UTC) | 结果 |
|---|---|---|---|---|
| 2026-11-08 10:04:20 | `165e8582` | `42469840121` success | 10:04:37 / 10:04:42 / 10:04:48 / 10:04:53，均 `165e8582` | ✅ 一致 |
| 2026-11-08 12:58:17 | `903f3b9d6` | `42482696483` success | 12:58:33 / 12:58:38 / 12:58:43 / 12:58:47，均 `903f3b9d6` | ✅ 一致 |

`mquickcalc` / `-finance` / `-health` 三个项目的 `source` 已为 `null`（Git 集成已断开），
只有 `ad_hoc` 部署；`deploy.yml` 用仓库 secrets `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_KEY` / `CLOUDFLARE_EMAIL`（Global API Key + Email），
**不是** `CLOUDFLARE_API_TOKEN`（旧 README 写错了）。

---

## 3. ⛔ 禁止事项

- **禁止执行 ECS 部署**：`ssh volc "bash /opt/mquickcalc/scripts/deploy.sh"` 及其等价命令。脚本会先 `git pull` 再 `wrangler pages deploy` × 4，
  一旦运行就产生第二次 `ad_hoc` 部署，与 Actions 抢生产版本；且其工作副本带 4 个未提交改动（`sitemap.xml` × 3、`_redirects`）。
  该脚本的防回滚保护只防「本地落后于线上」，**不防「手动重复部署」**。
- **禁止从本地 Windows 直接 `wrangler pages deploy`**，也禁止改 CF Pages 生产分支 / 构建配置来绕过 Actions。
- **禁止把 CF Pages Git 自动构建重新接成生产通道**（见第 5 节残留项；要不要清理需用户拍板）。
- **禁止 `git checkout -f` / `reset --hard` 本地 clone**：`C:\TOOL\mquickcalc` 常落后远端且带未提交改动。
  要改远端文件，走 GitHub Git Data API 在 `main` 上精确提交（等价于一次可追溯的 push，仍由 Actions 部署）。
- 禁止在未同步 `tools/held-pages.json` 的情况下重新生成 sitemap / llms：health 四个医学页按 2026-11-08 拍板「保留文件、暂不上线」。

## ✅ 允许事项

- `git push origin main`（或 Git Data API 精确提交）→ 自动部署；`workflow_dispatch` 手动重跑 `deploy.yml`。
- 只读核查：GitHub Actions runs、CF Pages deployments / `source` / `deployment_trigger.metadata.commit_hash`、线上 HTTP 验收。
- 本地 `node tools/build.mjs` 自检（不上传）。

---

## 4. 静态资源改动的三层配套（沿用既有纪律）

改 `brand-kit` / 共享 JS / SW 后必须同时做，否则页面会拿到旧缓存：

1. Service Worker `CACHE_VERSION` bump，并在 fetch handler 保留 `/__uv` bypass（匿名计数绝不缓存、绝不离线回落）；
2. CF 定向 purge：apex / www × 带 query / 不带 query 都发（缓存键可能忽略 query）；
3. 线上复验：**用前端实际发出的完整 URL（含 query）测**，不要只测裸路径。

另：`/compare/` 页与 3 个 `404.html` 由 `tools/gen-compare.mjs` 生成、直接提交进仓库，
既不引用 `site-core.js` 也不走共享布局；任何全站注入必须「产物 + 生成器模板」同步改，否则下次重新生成会丢。

---

## 5. ⚠️ 已知残留风险（本轮只记录，未改配置）

CF Pages 的 GitHub 集成没有全部断开：

| 项目 | 现状 | 影响 |
|---|---|---|
| `mquickcalc-cover` | `source.type=github`，`deployments_enabled=true`，路径限定 `packages/site-insurance/**` 等 | 每次 push 额外产生一个 `github:push` 部署，状态 `idle`，随后被 Actions 的 `ad_hoc` 部署覆盖为生产 |
| `mquickcalc-health-v2` | 同样连着 GitHub，但只绑 `*.pages.dev`，是闲置项目 | 每次 push 产生一个空转 `github:push` 部署（`idle`） |
| `mquickcalc` / `-finance` / `-health` | `source=null`，仅 `ad_hoc` | 无残留 |

即：**当前生产只有一条生效通道，但仍有两条空转的触发链**。清理（断开 Git 集成 / 删除闲置项目）属于改部署链，
按「重大项等拍板」原则本轮未动，已登记为后续待办。误跑 ECS 脚本是另一个潜在第二通道，见第 3 节。

ECS 侧的 `deploy-watchdog.timer`（每 5 分钟）只服务 `eyetoolkit.com` 集群，`deploy-map.json` 与脚本中均无 mQuickCalc / Jsonversal，
与本仓库无关，不要误判为双通道。

---

## 6. 凭据与环境（不落明文）

- GitHub Actions secrets：`CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_KEY` / `CLOUDFLARE_EMAIL`。
- 本地脚本：`GH_TOKEN`（或项目内 `C:\TOOL\PUSH_VERSAL.bat` 的 `TOK`）、用户级环境变量 `CLOUDFLARE_EMAIL` / `CLOUDFLARE_API_KEY`。
- 服务器 `/opt/env/tri-sites.env` 里的账号级 token 仅供历史 ECS 脚本使用；**文档与记忆不得写入任何密钥明文**。
- ECS `ssh volc` 别名在本沙箱不解析，需 `ssh -i ~/.ssh/game_ed25519 root@101.96.194.237`；仅用于只读核查。

---

## 7. 变更历史

| 日期 | 变更 | 原因 |
|---|---|---|
| 2026-09-18 | 初版：固化 ECS 手动 `deploy.sh` 为唯一入口 | 当时 GitHub Actions 额度耗尽 / self-hosted runner 丢失 |
| 2026-11-08 | **现行版**：改判 GitHub Actions `deploy.yml` 为唯一入口；ECS 脚本标记停用并禁止执行；补连续两次 push 一致性证据、残留 Git 集成清单、静态资源三层配套 | D1+D2 实测：Actions 已恢复且连续 6 次成功，ECS 51 天未运行且无定时任务；旧宪法会把后续开发带偏 |
| 2026-12-30 | 补第 8 节：本地 Windows 直连 GitHub 日常开发流程（clone / 凭据 / 门禁 / PR 闭环）， NAS 容器降级为运维控制台 | 实测本地直连显著快于容器（本地 `git ls-remote` 约 4s vs 容器 `git fetch` 约 90s），且构建零外部依赖 |

> 2026-09-18 旧版全文已废止，不再作为操作依据；其历史内容可从本仓库 git 历史查阅。

---

## 8. 本地 Windows 直连开发流程（2026-12-30 实测）

**定位**：日常改代码、构建、跑门禁、提 PR 一律在本地 Windows 完成；飞牛 NAS `cf-tools` 容器仅作运维控制台 / 灾备副本，不再作为主力开发环境。

### 8.1 一次性环境配置（已完成，勿重复）

| 项 | 值 |
|---|---|
| 本地 clone | `D:\repos\mquickcalc-monorepo`、`D:\repos\jsonversal-monorepo` |
| Git 身份 | `cf-dev <cf-dev@nas.local>` |
| 换行保护 | `core.autocrlf=false`、`core.longpaths=true`、`credential.interactive=false` |
| 凭据 | Windows GCM 存 `eyetoolkit` token；远程 URL 内嵌用户名 `https://eyetoolkit@github.com/...` |
| 代理例外 | `git config --global http.https://github.com/.proxy ""`（绕过本地 `127.0.0.1:60044` 导致的 `schannel missing close_notify` / `CONNECT 502`） |

> 若重新 clone，**先设 `core.autocrlf=false` 再 checkout**，否则整仓出现「新增行=删除行」的 CRLF 假脏（可用 `git diff --ignore-cr-at-eol` 验证是否纯换行差异）。

### 8.2 日常闭环（6 步）

```bash
cd /d/repos/mquickcalc-monorepo
git fetch origin --prune                     # 1. 同步远端，禁止基于过期 main 建分支
git checkout -b <type>/<slug> origin/main    # 2. 从最新 origin/main 建分支
# 3. 做改动（只改源码；packages/<site>/* 为 build 产物，勿手改）
node tools/build.mjs                         # 4. 全量构建（零外部依赖）
node tools/check-clean-urls.mjs              #    Gate 3
node tools/check-author.mjs                  #    Gate 4
node tools/check-asset-versioning.mjs        #    Gate 5
node tools/check-og-images.mjs               #    Gate 5b
git add -A && git commit -m "<type>(<scope>): <subject>"   # 5. Conventional Commits
git push -u origin <type>/<slug>             # 6. 推分支 → 开 PR → 等 pr-check.yml 全绿
```

主线合并沿用 `PR → pr-check → squash merge → deploy.yml → wrangler pages deploy × 4`，禁止绕过 Actions 直传生产。

### 8.3 注入器幂等提醒

`tools/build.mjs` 的搜索面板 / 工具页升级以标记做幂等判断（`id="search-modal"`、`mqc-privacy`）。改模板后须先 `git checkout <base> -- packages/` 清旧产物再全量 build，否则已注入页不会刷新、产生重复 foot。

**本地 build 仅作自检，不要把产物差异提交进 PR**：在已含产物的 clone 上重复 build 会产生大量非幂等漂移（`?v=` hash、`datePublished`、`<h2 id>`、TOC 注入位置），与 CI 从干净 checkout 的结果不一致。提交前执行 `git checkout -- packages/`，只 `git add` 真正的源码改动；产物由 CI `deploy.yml` 重新生成。

