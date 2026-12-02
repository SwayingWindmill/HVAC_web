# 进程入口

`cmd/` 里是第一阶段长期运行的进程，每个目录一个可执行程序，只负责读配置、组装各业务模块、启动服务。业务逻辑不写在这里，写在 `modules/` 里。

- `energy-api`：平台网关，网页的接口、登录会话和权限检查，默认还嵌着告警、工单、登记、权限等业务模块（见 `energy-api/README.md`）。
- `connectivity`：接收站点网关的 MQTT 数据，下发并核对控制指令，管理网关证书。
- `telemetry-worker`：接收设备读数、维护当前状态和实时推送、写历史，把电表读数算成用电量，同步电价窗口。
- `metric-worker`：按计划计算指标。
- `scheduler`：扫描定时任务、分派给对应的服务。
- `maintenance-worker`：证书到期检查、失败任务处理、退租户这类运维作业。
- `edge-gateway`：部署于现场 Linux 工控机（如 EG8200 ARMv7）的独立边缘守护进程，集成 `libs/edgecontrol`、共享总线 Modbus TCP/RTU、配置影子热更新、14 天证书续签、受控反向隧道与 A/B OTA 代理。
- `edge-tunnel`：从 `edge-gateway` 剥离出的极简零状态反向 SSH 隧道救生艇进程（仅依赖 `libs/{edgetunnel,edgepop,edgelifeline,uuidv7}`），负责断网重连与 14 天证书续签，脱离业务进程与 OTA 周期独立常驻。

除 `wecom-alert-adapter` 外，其余进程与共享业务模块共用仓库根目录 `go.mod`（`github.com/quanlaihe/hvac-web`），`go.work` 仅保留根目录及少数独立底层契约/边缘模块。哪些进程在第一阶段默认运行，以 `deploy/platform/phase1/runtime-inventory.v1.json` 为准。
