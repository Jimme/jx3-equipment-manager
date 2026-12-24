# 剑网三坦克装备管理

本地使用的装备簿：React + TypeScript、FastAPI、SQLite，Docker 单容器部署。依据 [PRD](JX3_Tank_Equipment_Manager_PRD.md) 开发。

## 使用范围

**应用没有登录或访问控制，仅适用于可信局域网。不要端口转发到互联网。公开源码和镜像不代表允许匿名访问你的运行实例。** HTTPS 本身不提供访问权限控制。远程使用需由外部可信访问网关或 VPN 保护。

应用不连接游戏进程。数值未录入仍能使用矩阵与仓库，缺少体质依据时显示待补，层数留空。

## 0.1.27 使用步骤

1. 新建装备周期、游戏账号和角色。在「装备周期」中核实本期参数，选择「填入本期已核实值」并保存，或自行设置初始体质、每层体质、层数上限及各类增益。未核实的金色消耗品留空。
2. 在游戏茗伊装备统计选好角色和套装页。点角色旁「导入」，粘贴完整配装码，核对目标与预览后确认整套更新。配装码不证明角色归属。缺少必要位置时重新导出。两枚戒指只换顺序不会触发换装。
3. 点角色名查看裸 Buff、常规 Buff 和临时试算，点单件查看构成。资料缺失可补基础体质、精炼增量、体质孔位置及未知永久附魔的固定体质。在角色详情撤销最近导入，首次可撤回到未导入。
4. 团本掉落和共享仓库独立记账，可转入、调整、删除和清空。游戏中换装后再导入整套。需求清单可选角色、标准、库存与掉落，试算不扣件。副本进度可按上海时间自动重置。

魔盒查询由 `JX3_CATALOG_ENABLED=1` 开启，按需仅向固定服务发送公开类别与去重编号。个人资料跨次复用另由 `JX3_PERSONAL_LIBRARY=1` 控制，默认关闭，确认许可后再开启。修改 Compose 环境后需重建容器。原码留在浏览器，服务端保存已确认穿戴和必要计算资料。JSON 不含独立资料表，SQLite 备份含该表，应用恢复跳过该表。请妥善保管备份。

### 个人装备资料库

开启后，不同角色导入相同装备时可复用静态资料。预览显示本地命中、外查编号数和请求次数。角色的手填补值不会共享。没有收录的编号和字段不完整的编号在 10 分钟内跳过重复自动查询，主动重新识别仍受服务限流约束。

旧角色无需重录。点角色名 → 重新识别整套，结果未变时可选「仅补存资料」，不会写穿戴、占用撤销或创建换装备份。资料变化时先核对差异再保存。数据与备份 → 个人装备资料库可检索、刷新、删除或清空。刷新只改资料库，不追改穿戴。

## Docker / 群晖

**从 0.1.26 升到 0.1.27 继续使用原数据目录和 SQLite 0014。** 备份后保留 `JX3_HOST_DATA_DIR`。个人部署按需在 .env 设置 `JX3_PERSONAL_LIBRARY=1` 并重建 app。核对 /api/library 的 enabled 字段，联网另由 JX3_CATALOG_ENABLED 控制。回退 0.1.26 可沿用本目录并恢复原开关。

**仅从 0.1.25 或更早版本切换到 0014 时需要独立空目录。** 从 0.1.25 更新前，先下载一致性备份、保存原配置并确认旧挂载。停止 app，把 .env 中的 `JX3_HOST_DATA_DIR` 改成新的 `./data-0.1.26`，使用新版 compose.yaml 拉取并重建。首次应为空账号、空周期。旧目录完整保留。回退前停止新版，恢复旧挂载并指定 `JX3_IMAGE_TAG=0.1.25` 后重建。两版不能共用数据库，旧 JSON 与 SQLite 文件也不能恢复进新版。

compose.yaml 与 docker-compose.yml 内容一致。默认镜像 jimmeyoumu/jx3-equipment-manager:stable；固定版本可在.env设置 JX3_IMAGE_TAG。

```sh
docker compose pull app
docker compose up -d --no-build app
```

访问 http://NAS-IP:8088。仅本机使用时，将.env的 JX3_BIND_IP 设为127.0.0.1。数据挂载由 JX3_HOST_DATA_DIR 指定，默认 ./data:/app/data，更新时保留整个data及.env。应用准备挂载目录后以非root用户运行，根文件系统只读。没有挂载Docker socket。

详见 [群晖部署](群晖部署.md)、[自动构建与发布](docs/DOCKER-HUB.md)、[公开发布审查](docs/PUBLICATION-REVIEW.md)。

## Windows 本地运行

安装 Python 3.12 和 Node.js 22/24，在项目目录打开PowerShell：

```powershell
$env:JX3_DATA_DIR = "$PWD\data\local-0014"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Start-Local.ps1 -Install
```

打开 http://127.0.0.1:8000。以后启动不加-Install；修改前端后加-Build。SQLite 位于 data/local-0014，每次在新窗口启动前都要设置上面的变量。

## 验证

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Test-Local.ps1 -Browser
```

浏览器测试使用独立.tools目录和8765端口，不使用正式data。包括真实非安全HTTP来源下的录入和仓库流程。

## 备份恢复

网页“数据与备份”生成并下载一致性快照，另存到其他设备。不要在WAL工作期间只复制活动app.sqlite3。在线导入/恢复需预览确认，替换前自动备份。

已有备份可逐份下载、预览恢复或删除。确认删除后会从服务器的 `data/backups` 移除选中的文件。

网页不可用时：停止应用，保留旧data目录，新建data，把已验证快照命名为app.sqlite3放入，不带入旧WAL/SHM，再用匹配程序版本启动核验。不要用Windows程序经网络共享打开NAS活动SQLite。

## 开发和发布

每轮先更新 PRD 的需求、验收条件及实现状态，再按文档实施。已发布、本地已实现与待实现功能见 PRD 第 16 节。

公开仓库仅包含程序、模板、测试夹具及通用说明；不含真实data、备份、令牌、.env、私人部署记录。发布令牌存放在GitHub Actions Secrets，外部PR只运行测试。标准GitHub托管runner构建镜像，NAS只拉取运行。自动发布不连接或重启用户NAS。
