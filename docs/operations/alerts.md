# 告警处理手册

Prometheus 的告警规则在 `infra/observability/alerts/`，每条规则的 `runbook` 链接到本文的一节（`npm run observability:phase1:check` 检查每个链接都能找到标题）。改标题时，同时改告警规则里的链接。

## 先说清楚的几条

- 指标的标签只能是有限的几种取值（操作、结果、原因类别、依赖等）。租户、站点、网关、设备、点位、指令、告警、请求、追踪、消息的编号不进 Prometheus 标签，要查具体对象，用受控的日志、追踪、操作记录或数据库。指标目录在 `deploy/observability/phase1-metric-catalog.v1.json`，新标签合并前必须是有限取值。
- 日志、追踪和导出的报告里不能出现：授权头、Cookie、CSRF、令牌、原始的推送游标和频道、读数的值、数据源凭据、密码和密钥。需要关联时只用环境密钥算出的 HMAC 编号（`request_ref`、`event_ref`、`subscription_ref`、`revision_ref`）。
- 诊断端口默认只绑本机，只提供 `/health/live`、`/health/ready`、`/metrics` 和 `/diagnostics`，不返回凭据、连接串、证书、授权、会话 cookie 或原始错误。
- 处理告警时，不能靠关掉双向 TLS、放宽 MQTT 主题权限、关掉 QoS 1 或手工确认来「消除」告警，也不能手工删数据库文件、改只追加的记录。

信号大致这样串起来：

```text
现场网关（EG8200 / Node-RED）
  -> 本地待发队列和 MQTT 连接：hvac_edge_mqtt_*
  -> 云端接入服务：hvac_mqtt_*
  -> 遥测接收：hvac_s2_source_lag_seconds
  -> 读数质量：hvac_s2_data_quality_records_total
  -> 实时推送：hvac_s2_outbox_* / hvac_s2_publication_*

指令接口 -> hvac_command_http_*
  -> 下发：hvac_command_dispatch_results_total
  -> 核对：hvac_command_verifications_total
  -> 核对耗时：hvac_command_verification_duration_seconds

告警接口 -> hvac_alarm_http_*
```

还没有指标的东西，不在这里假装有：Modbus 采集轮询、网关的 CPU 和内存、按点位应有的上报频率算的完整率。

## 网关和接入

### 网关的 MQTT 断开

告警：`EdgeMQTTPublisherDisconnected`。

1. 看 `hvac_edge_mqtt_connected` 和连接结果的计数。
2. 重启发布程序之前，先看网关本地的待发队列。
3. 检查 MQTT 服务器能不能连上、客户端证书是否有效、按网关划分的主题权限。
4. 云端接入服务正常，不代表网关这边连着。

### 网关的待发队列过高

告警：`EdgeStoreForwardQueueHigh`、`EdgeStoreForwardQueueRejected`。

1. 看 `hvac_edge_mqtt_queue_bytes`、`hvac_edge_mqtt_queue_capacity_bytes`、`hvac_edge_mqtt_queue_utilization_ratio`。
2. 网关断网时占用在涨：先恢复网络和 MQTT 服务器的连接。
3. 网关连着、占用还在涨：看云端接入服务的队列压力和遥测接收延迟。
4. `hvac_edge_mqtt_queue_limit_rejections_total > 0` 表示队列已经满了、数据有丢的风险，按需要立即处理的告警对待。
5. 加大队列要先看容量和磁盘余量，不能代替修好堵住的投递链路。

### 接入服务的 MQTT 断开

告警：`MQTTTelemetryAdapterDisconnected`。

1. 看 `hvac_mqtt_connected` 和 `hvac_mqtt_subscribed`。
2. 看 `hvac_mqtt_connections_total{outcome="failed"}` 和 `hvac_mqtt_disconnections_total`。
3. 检查 Mosquitto 是否正常、证书是否有效、主题权限配置。
4. 重启任何组件之前，先看网关的待发队列。

### 接入服务的处理队列过高

告警：`MQTTProcessingQueueHigh`。

1. 对比 `hvac_mqtt_processing_queue_depth` 和 `hvac_mqtt_processing_queue_capacity`。
2. 看 `hvac_mqtt_message_retries_total`，是不是下游遥测有压力。
3. 看遥测 `dependency="mqtt"` 的接收延迟和 PostgreSQL 的依赖指标。
4. 队列涨是因为下游慢，就先恢复下游，再考虑加大队列；加大队列要重新做持续负载验证。

### 接入服务丢弃消息

告警：`MQTTTelemetryDropped`。

`outcome="dropped"` 只用于永远处理不了的消息，例如格式错误或无权的信封。看接入服务结构化日志里有限的错误原因，用受控的记录去关联。平时诊断不要把高频读数的完整内容打进日志。

### 接入服务反复重试

告警：`MQTTDownstreamRetrying`。

1. 看遥测是否可用、接收读数的耗时。
2. 看 PostgreSQL 和历史 / 待发事件这些依赖。
3. 确认重试能恢复、MQTT 队列没有被占满。临时失败时接入服务故意不确认消息、原地重试，不要为了消掉告警关掉 QoS 1 或手工确认。

### 收不到任何读数

告警：`TelemetryIngestStopped`：15 分钟没有收到任何读数。

按顺序查：网关（Node-RED 的状态和待发队列）、主机 8884 端口到 Mosquitto 的转发、`connectivity` 的日志、`telemetry-worker`。网关只是读不到现场总线（Modbus 超时）时，它仍然连着，但什么都不发。

### 读数接收延迟

告警：`S2IngestSourceLagHigh`。

检查 MQTT 数据源的适配、对账、隔离和数据源延迟。原始的设备、点位和值不进告警标签；具体对象通过操作记录和 HMAC 编号定位。

### 读数合格率低

告警：`S2DataGoodRateLow`（`warning`，有效合格率 `< 95%`）、`S2DataQualityCritical`（`page`，有效合格率 `< 85%`、`invalid|stale > 5%` 或原始好读数跌破 `< 70%`）。

`hvac_s2_data_quality_records_total` 按有限标签 `quality`、`outcome`、`reason_family`（`none`、`low_confidence`、`source_untrusted`、`anomaly`）记录入库质量分布。完整率和采样合规还算不出来，因为平台还不知道每个点位应有的上报频率。

长期物理离线但已接入轮询的探头持续上送 `SOURCE_UNTRUSTED`（记为 `PARTIAL`，`reason_family="source_untrusted"`），冷站小温差正常运行时段计算冷量则带有 `LOW_CONFIDENCE`（记为 `PARTIAL`，`reason_family="low_confidence"`）。两者在 `reason_family!~"low_confidence|source_untrusted"` 下不计入日常 `S2DataGoodRateLow` 分母，使 `S2DataGoodRateLow` 与 `S2DataQualityCritical` 专注反映真实仪器故障、物理异常、越限、尖峰或过期/拒收等 `anomaly` 劣化；同时当大面积探头集中掉线导致全站原始 `quality="good"` 占比跌破 `70%` 时，仍由 `S2DataQualityCritical` 保底告警。Grafana 面板 10 同时展示有效合格率（`effective`）与全量原始好读数占比（`raw`）。

合格率是最近 10 分钟里 `quality="good"` 的条数除以对应基数（大于 100 条才告警，不用 `clamp_min(..., 1)` 拉高分母）。按原因排查可用 `sum by (quality, outcome, reason_family) (rate(hvac_s2_data_quality_records_total[10m]))`。

合格率下降时：

1. 按质量、结果与原因类别拆开看，不按设备或点位拆：`sum by (quality, outcome, reason_family) (rate(hvac_s2_data_quality_records_total[10m]))`。
2. 看接收延迟和隔离比例。
3. 用操作记录和受控的数据库查询找出受影响的站点、设备、点位。质量位非 0、原始值正好是 0 的温度通道，按「未接探头」处理（规格 `docs/specs/site-gateway-onboarding.md`）。松雅轩 t14（温度采集模块 UID 20 的通道 14，「室外温度（通道 14）」）从 2026-10-14 03:26 起每分钟都是这样，2026-10-29 起和从它复制的第二个室外温度一起停用。
4. 先查点位对照和绑定版本，再当作传输丢失。

2026-10-15 松雅轩合格率降到约 33%，原因是网关的待发队列把没确认的记录反复重发、平台把重复的算作不合格；2026-10-16 网关改成一次采样只发一个信封后已经恢复（规格 `docs/specs/site-gateway-onboarding.md`「已知问题」）。

### 上游数据源不可用

告警：`S2UpstreamUnavailable`。处理方法同「读数接收延迟」。

### 在线状态判断延迟

告警：`S2PresenceLate`。处理方法同「读数接收延迟」。

## 实时推送

### 快照接口出错

告警：`S2SnapshotErrorBudgetBurn`。

检查网关和遥测、PostgreSQL、接口归属的版本和快照的数据时间。确认没有绕过权限；需要回退时只回退接口归属的版本，不做按请求的回退。

### 快照数据过旧

告警：`S2SnapshotAgeHigh`。处理方法同「快照接口出错」。说明：当 `outcome="unavailable"` 的异常快照连续 `2` 分钟未再出现时，`telemetry-worker` 会自动清理过时的 `outcome="unavailable"` Gauge 序列，恢复后会自动消警，不需要定时重启 `telemetry-worker`。

### 推送待发队列延迟

告警：`S2OutboxLagHigh`。

检查待发事件的租约、Redis、Centrifugo、推送的历史、服务端取消订阅和页面重新取快照。任何不明的补发或状态版本号的缺口，都强制页面重新取一次完整快照。

### 推送延迟

告警：`S2PublicationLagHigh`。处理方法同「推送待发队列延迟」。

### 断线补发失败

告警：`S2RecoveryFailureRateHigh`。处理方法同「推送待发队列延迟」。

### 订阅失败

告警：`S2SubscriptionFailure`。处理方法同「推送待发队列延迟」。

### 页面接收太慢被断开

告警：`S2SlowConsumerDisconnects`。处理方法同「推送待发队列延迟」。

### 撤销授权后仍有推送

告警：`S2PostRevocationDelivery`。按「安全计数不为零」处理：撤销授权之后还把数据推给了这个订阅，属于越权。

### 安全计数不为零

告警：`S2SecurityZeroInvariantViolation`、`S2RequestFallbackDetected`。告警等待时间为 0，一出现就报，主负责是平台安全；次负责分别是遥测和网关。

下面这些计数必须一直是 0：跨租户或跨站点推送、泄露隐藏的设备、伪造的范围或频道、无权的点位、撤销后仍推送、推送游标被重放或扩大范围、不是负责方的写入、按请求退回旧系统或假数据、没发现的状态版本号缺口。任何一个不是 0，立刻查是哪条推送或请求、哪个范围，修好之前不要恢复相关的推送路径。

## 依赖

### 历史读数写不进 ClickHouse

没有单独的告警；日志里 `telemetry-worker` 每 5 秒记一次 `telemetry_history_projection_failed`，设备历史曲线和用电量都停在最后写进去的时间。

写历史的程序一直重试同一批，直到 ClickHouse 收下（批次按顺序写，后面的批次在它后面排队），原因修好之后会自己补上，不用改库。日志里的错误是脱敏的，原因去 ClickHouse 查：`SELECT event_time, exception FROM system.query_log WHERE user = 'telemetry_history_writer' AND exception != '' ORDER BY event_time DESC LIMIT 5`。排队的批次和失败次数在 `telemetry_runtime.telemetry_history_outbox`（`delivery_state`、`attempts`、`last_error_code`）。2026-10-19 的原因是主机磁盘满了（见「主机磁盘和 PostgreSQL 的 WAL」）。

### 历史待发队列积压

告警：`S2HistoryOutboxBacklogHigh`（`hvac_s2_history_outbox_depth{state="pending"}` 连续 5 分钟超过 10000 条）。

1. 在 Grafana「S2 Telemetry Security and Reliability」看板对比 `hvac_s2_history_outbox_depth`（按 `state` 拆开看 `pending`、`publishing`、`dead_letter`）、`hvac_s2_history_flush_duration_seconds` 和 `hvac_s2_history_rows_projected_total`，判断是 ClickHouse 写入变慢还是完全卡住。
2. 查 `telemetry-worker` 日志里有没有 `telemetry_history_projection_failed`，再到 ClickHouse 查 `system.query_log`（`user = 'telemetry_history_writer' AND exception != ''`），确认是不是磁盘满、连接超时或表结构异常。
3. 若因现场网关断网重连引发批量补传，同步查看 `hvac_mqtt_replay_queue_depth` 和 `hvac_s2_replay_observations_total`。只要 ClickHouse 正常接收批次，队列会按 `batch_sequence` 顺序自动追平，不要手工删除 `telemetry_runtime.telemetry_history_outbox` 里的 `PENDING` 记录。

### 历史读数进入死信

告警：`S2HistoryDeadLetterDetected`（`hvac_s2_history_outbox_depth{state="dead_letter"}` 大于 0）。

1. 出现死信说明有一条或多条历史读数遇到重试无法修复的校验或入库错误（二分拆分隔离出的单条坏行 `CLICKHOUSE_POISON_ROW`、载体校验失败 `HISTORY_PAYLOAD_INVALID`、单条超过 8 MiB `HISTORY_ROW_TOO_LARGE`），或达到最大重试次数（`CLICKHOUSE_MAX_ATTEMPTS_EXCEEDED`），已被单独移出正常队列并标记为 `DEAD`，避免单条坏数据堵住整条历史写入流水线。
2. 只读查询 `telemetry_runtime.telemetry_history_outbox` 中 `delivery_state = 'DEAD'` 的 `event_id`、`attempts`、`last_error_code` 和 `dead_lettered_at`，对照 `telemetry_runtime.source_observations` 排查是点位映射缺失、字段越界还是上游长期不可用；不要把读数值、租户凭据或连接串打进日志。
3. 修好根因后按审计与回放流程处理受影响范围，不要直接把库里的 `DEAD` 改回 `PENDING` 来消告警。

### Redis 不可用

告警：`S2RedisUnavailable`。依赖故障的告警按主、次负责人分别通知。Redis 只做缓存和推送，可以重建；它坏了不能触发退回旧系统或假数据。

### PostgreSQL 不可用

告警：`S2PostgresUnavailable`。处理方法同「Redis 不可用」：恢复数据库，不退回旧系统或假数据。

### 指标导出失败

告警：`S2ExporterFailure`。

指标和追踪的导出用有上限的异步队列。收集器不可用、导出超时或队列满时，业务事务照常完成，只是导出失败或丢弃的计数增加；不同步重试，不阻塞数据库事务，最后的错误只记一个代码。

1. 确认公开和内部的业务接口都正常（导出明确不阻塞业务）。
2. 看 `/diagnostics` 里 `droppedSpans`、`failedExports` 是否在涨。
3. 恢复固定版本的 OpenTelemetry 收集器，确认导出失败的计数不再增加。
4. 加大队列要先评估内存。

### 追踪收集器不可用

告警：`S0TelemetryExportFailures`。处理方法同「指标导出失败」。

## 能耗

### 用电量计算停住

告警：`AnalyticsEnergyProjectionFailing`：把电表读数算成用电量的程序（在 `telemetry-worker` 里）已经失败 15 分钟、一直在重试同一批，所以所有电表都没有新的用电量，能耗页面停在最后算出的那一段。

日志里的错误是脱敏的（`analytics_energy_projection_failed`）。从处理进度（`analytics.energy_projection_checkpoints`）和 `telemetry_history.counter_arrivals` 接下来的几行找出是哪一批，再写个测试复现。2026-10-14 的原因是有一个累计读数点位没有计量绑定（#551）。

## 指令和告警接口

### 指令核对失败

告警：`CommandVerificationFailureRateHigh`。

1. 按结果看 `hvac_command_verifications_total`。
2. 把读回的值不对（`mismatch`）、超时（`timed_out`）、无法判断（`inconclusive`）和接口出错分开。
3. 在受控的地方按 `command_id` 查指令记录和下发证据；不要把 `command_id` 加进 Prometheus。
4. 顺着这条链查：授权 → 下发 → 网关的证据 → 设备确认 → 读回状态 → 核对。

### 指令核对超时

告警：`CommandVerificationTimeoutRateHigh`。

1. 看 MQTT、网关和设备是否可用。
2. 看读回状态的新鲜度和快照的数据时间。
3. 拿 `hvac_command_verification_duration_seconds` 的 P95/P99 和核对时限比。
4. 超时是一个控制结果，不只是一次接口 5xx。

### 指令接口出错

告警：`CommandAPI5xxHigh`。

1. 按接口拆 `hvac_command_http_requests_total`。
2. 按出错的操作看 PostgreSQL、IAM 和遥测这些依赖。
3. 用 W3C 追踪编号跨服务查。
4. 预期内的 4xx（无权、风险超限被拒）不算服务故障。

### 告警接口出错

告警：`AlarmAPI5xxHigh`。

1. 按告警接口拆开看。
2. 看告警的 PostgreSQL 访问和响应校验错误。
3. 需要时用追踪编号关联到平台网关和操作记录。

### 告警操作被拒绝

告警：`AlarmMutationRejectionRateHigh`。

4xx 多，可能是用户越权，也可能是策略和客户端对不上。按操作（确认、指派、屏蔽、关闭等）看分布，再看授权和操作记录。只是 4xx 涨，不要找数据库的人。

## 主机磁盘和 PostgreSQL 的 WAL

`Phase1HostDiskUsageWarning`（超过 80%）、`Phase1HostDiskUsageHigh`（超过 85%，要有人看到）、`Phase1HostDiskUsageCritical`（超过 90%）按容量问题处理，不是手工删数据库文件的理由。按趋势报警的有两条，都只看剩余空间的变化速度：

- `Phase1HostDiskWillFillWithin24Hours`（警告）：剩余不到 25%，并且按最近 12 小时的增长，24 小时内会写满，连续 1 小时成立才报。一次部署大约 20 分钟写进 1 到 2 GiB（镜像、构建缓存、部署包），然后就停了；12 小时的窗口把它当成一个台阶，不当成趋势。例如 59G 的盘用了 70%，部署写进 2 GiB，这条不会报；以前按 2 小时窗口、剩余不到 50% 就算，正好在部署时误报（2026-10-28、10-29 两次）。平时的净增长大约每天 0.15 GiB。
- `Phase1HostDiskFillingFast`（要有人看到）：剩余不到 40%，并且按最近 6 小时的增长，4 小时内会写满，连续 30 分钟成立才报。这是有东西在失控写盘（日志、卡住的 WAL、备份循环），马上用 `sudo du -xh --max-depth=2 / | sort -h | tail` 和 `docker system df` 找出是谁。

两条都报时，先找增长最快的持久数据，再看要不要清理镜像和构建缓存。Prometheus 自己的历史最多留 15 天，并且块数据不超过 2GB（`--storage.tsdb.retention.size=2GB`），避免它自己把盘写满。

1. 本机 PostgreSQL：对比数据目录和 `pg_wal` 的大小。`pg_wal` 比表数据大很多，多半是 WAL 回收被堵住了。
2. 开着 `POSTGRES_ARCHIVE_MODE=on` 时，看 `pg_stat_archiver` 和归档目录。归档反复失败要在归档目录那边修，绝不能手工删 `pg_wal` 里的文件。
3. 开发和测试默认关掉 WAL 归档；预发和正式环境只有在有可写的、容量受管理的、和数据卷分开的存储时才打开。

服务器上运行时数据的清理（#553）会删已送达的历史事件和 7 天前的原始读数，见 `docs/HANDOFF.md`。

### 主机指标采集中断

告警：`Phase1HostMetricsUnavailable`。`node-exporter` 两分钟没有被抓到。先看这个容器在不在、`/host/textfile` 目录在不在（目录不存在时它会起不来），再看 Prometheus 能不能解析 `node-exporter:9100`。

### 主机内存和交换分区

告警：`Phase1HostMemoryAvailableLow`（可用内存连续 15 分钟低于 200MiB）、`Phase1HostSwapPressure`（有交换分区且已用超过一半，连续 15 分钟）。

这台机器大约 3.6GiB 内存，容器限额加起来比物理内存大，所以不要把「用了 80%」当成故障。只有可用内存掉到 200MiB 以下，或交换分区用过一半，才说明已经在挤。

1. `docker stats --no-stream` 看哪个容器的内存最高。
2. 先停不在对外服务的容器（模拟器、Tempo）。Tempo 只在 `observability-full` 档，这台正式机器不要开这一档。
3. 不要为了腾内存去删 PostgreSQL 或 ClickHouse 的数据目录。

### 容器反复重启或不健康

告警：`Phase1ContainerRestartLoop`（30 分钟内重启超过 3 次）、`Phase1ContainerUnhealthy`（健康检查失败满 5 分钟）、`Phase1ContainerStopped`（常驻 `always`/`unless-stopped` 容器连续 5 分钟非运行）、`Phase1ContainerMetricsMissing`（主机脚本读不到 Docker）。

指标由主机上的 `hvac-host-metrics.timer` 写进 node-exporter 的 textfile 目录，一分钟一次。一次性迁移/初始化容器（`restart: "no"`）不会计入 `hvac_container_running`。

1. `docker ps -a --filter label=com.docker.compose.project=hvac-platform` 看是哪一个服务。
2. `docker logs --tail 80 <容器>`。日志里的 `error` 字段是 `[REDACTED]`，要看原因就按 `AGENTS.md` 写一个直接调用那个函数的测试，或临时打 `[DEBUG-xxxx]`。
3. 健康检查失败而进程还在：多半是依赖（数据库、证书）没准备好，先看同时间的数据库和证书告警。
4. 不要为了消掉重启次数把 `restart: unless-stopped` 改掉。

### 备份太旧

告警：`Phase1BackupTooOld`（成功时间早于 26 小时）、`Phase1BackupMissing`（还没有一份）、`Phase1BackupMetricMissing`（三小时都没有这个指标）。

夜间备份是 `hvac-backup.timer`（每天 03:30，上海时间）。成功之后 `run-scheduled-backups.sh` 把当前时间写到运行目录的 `observability/postgres-backup.success` 和 `observability/clickhouse-backup.success`。还没有这两份标记时，指标退回用备份目录里最新一份的修改时间；目录也没有就是 0。

26 小时是「每天一次，再留两小时」。例如昨天 03:30 成功，今天 05:30 还没有新的成功标记，就会报。

1. `systemctl status hvac-backup.timer hvac-backup.service` 看昨晚有没有跑、有没有失败。
2. 失败日志在 `journalctl -u hvac-backup.service -n 80`。
3. 磁盘满是常见原因，先处理「主机磁盘和 PostgreSQL 的 WAL」。
4. 指标一直缺失：确认 `hvac-host-metrics.timer` 已安装并在跑，而且 node-exporter 挂了 `observability/textfile`。

### 公网入口和证书

告警：`Phase1PublicEndpointDown`（`/healthz`、`/sign-in` 或 `/identity/.well-known/openid-configuration` 两分钟没有 200）、`Phase1TlsCertificateExpiring`（证书剩余不到 14 天）、`Phase1TlsCertificateExpiresSoon`（不到 3 天）。

探测从 `blackbox-exporter` 访问 `https://hvac.qlhtech.com`。登录页是 `/sign-in`，不是 `/login`。

1. 在服务器上 `curl -fsS --resolve hvac.qlhtech.com:443:127.0.0.1 https://hvac.qlhtech.com/healthz`，期望正文是 `ok`。
2. 证书是 Let's Encrypt（Cloudflare DNS-01 自动续期）。看到期日：`echo | openssl s_client -servername hvac.qlhtech.com -connect 127.0.0.1:443 2>/dev/null | openssl x509 -noout -enddate`。
3. 续期由主机上的证书工具完成（仓库里没有 certbot 配置）。续期后把新的 `fullchain.pem` 和私钥放到主机 nginx 正在用的目录，再重载主机 nginx。不要把私钥提交进仓库。
4. 只换了容器里的网页、没动主机 nginx 时，公网探测失败要先看主机 nginx 到 `127.0.0.1:18443` 的转发。

### PostgreSQL 进程不可用

告警：`Phase1PostgresDown`。`postgres-exporter` 抓不到，或它连不上数据库（`pg_up == 0`）。这和「PostgreSQL 不可用」（业务进程报的依赖）不是同一条：那条看的是遥测进程的探测，这条看的是数据库自己。

1. `docker ps --filter name=postgres` 看容器在不在、是不是在重启。
2. 日志里出现 `No space left on device` 或 `PANIC`：先按「主机磁盘和 PostgreSQL 的 WAL」腾出空间，再启动。不要手工删 `pg_wal` 里的文件。
3. 导出器在、数据库不在：看 `DATA_SOURCE_URI` 是不是还指向 `postgres:5432`。密码用的是 `POSTGRES_ADMIN_PASSWORD`，由导出器自己做转义，不写进仓库。

### ClickHouse 不可用

告警：`Phase1ClickHouseDown`。Prometheus 抓不到 ClickHouse HTTP 端口上的 `/metrics`。

1. `docker ps --filter name=clickhouse`。
2. 在 ClickHouse 容器里 `clickhouse-client --query 'SELECT 1'`。
3. 磁盘满时 ClickHouse 会拒绝写入。腾出空间后它会自己接受新的写入；历史读数的补写由遥测重试，不用改库。
4. 指标挂在已经给内部服务用的 8123 端口上，没有单独映射到主机。

### Redis 进程不可用

告警：`Phase1RedisDown`。Redis 只做缓存和实时推送，坏了可以重建，不能用旧数据或假数据顶上。设备当前读数在 Redis 没有时会改读 PostgreSQL 里的快照。

1. `docker ps --filter name=redis`，`docker exec <redis> redis-cli ping` 期望 `PONG`。
2. 这台机器上的 Redis 没有密码。导出器地址是 `redis://redis:6379`。

### MQTT 服务器连不上

告警：`Phase1MqttDown`。从 `blackbox-exporter` 连 `mqtt-broker:8883` 的 TCP 失败。没开 `integration` 档位的环境会一直亮着这条，正式机器开着。

1. `docker ps --filter name=mqtt`。
2. 现场网关走主机 `8884`，由主机 nginx 转到 Mosquitto。容器端口通、网关仍不上报时，再看主机 `8884` 和证书。
3. 接入服务自己的「接入服务的 MQTT 断开」仍然有效：那条看的是接入进程，这条看的是 Mosquitto 端口。

### 平台进程没有指标

告警：`Phase1CoreProcessDown`（平台网关、身份、调度、维护、遥测、指标，两分钟）、`Phase1ProcessDown`（接入、预测、优化、故障诊断、节能验证、报告、AI 助手、Centrifugo，五分钟，警告）。

抓的是各进程诊断端口上的 `/metrics`。预测、优化、故障诊断、节能验证、报告的诊断端口同时提供 `/healthz` 和 `/metrics`。AI 助手的诊断端口提供 `/health/ready` 和 `/metrics`。

Centrifugo（v6.8.1）不走 8000。8000 是客户端端口，正式环境只开 TLS：浏览器的实时连接和遥测的发布接口都在这。用明文去抓它会得到 HTTP 400，Centrifugo 每 15 秒记一条 TLS 握手错误，`up{job="centrifugo"}` 一直是 0，这条警告就会误报。指标和健康检查在容器网络里的明文 9000（`/metrics`、`/health`），不映射到主机。`http_server.internal_port` 把这两个内部端点挪过去，`http_server.tls_external` 让 8000 上的 TLS 不包住 9000，`http_api.external` 让发布接口留在 8000，地址不用改。正式机器的 `runtime/config/centrifugo.json` 会盖住仓库里的那份配置，所以这三个值也写在 Compose 的环境变量里（环境变量优先）。`Phase1ProcessDown` 的表达式仍然是 `up{job=~"…|centrifugo"} == 0`，它看的是抓取成不成功，不看端口；9000 能抓到之后，8000 的握手错误不再让它亮。

1. `docker ps` 看对应容器是不是 `unhealthy` 或 `Restarting`。
2. 没启用 `intelligence` 或 `integration` 时，对应的警告会一直在。正式机器这两档都开着。
3. 核心进程的告警是要有人看到的（`page`）。先恢复进程，再看它依赖的数据库告警。

### 定时任务

告警：`SchedulerNotRunning`、`JobQueueAgeTooHigh`、`DeadJobDetected`、`RepeatedJobFailure`、`LeaseExpirySpike`。

调度器只负责到点把任务交给执行的程序。队列变老或任务进了 DEAD，先看调度器日志和它的 PostgreSQL，再看对应的执行程序（指标、预测、优化）。不要在库里把 DEAD 改回 READY 来消告警；先把失败的原因修掉。

演示站点的定时任务是停用的（模拟器没开）。那不会让调度器本身的 `up == 0`。

## 控制告警死信队列积压

触发阈值：`hvac_command_control_alarm_outbox_depth{state="dead_letter"} > 0` 持续 5 分钟。

排查与处置：
1. 在控制台冷站控制页点击「控制告警死信」或在接口 `/api/v1/sites/{siteId}/control-alarms/dead-letters` 查看失败原因码与失败次数。
2. 先确认 `alarm-service` 进程健康与数据库连通，修掉根因后再单条点击「重新投递」使记录回到待发送队列。

## 规则动作死信队列积压

触发阈值：`hvac_alarm_action_outbox_depth{state="dead_letter"} > 0` 持续 5 分钟。

排查与处置：
1. 在告警页面查看规则动作死信列表及 `lastErrorCode`（例如 `ssrf_blocked`、`http_5xx`、`timeout`）。
2. 对配置了非法内网地址的 Webhook 规则先修正目标地址，确认接收端恢复后点击「重新投递」。

## 遥测告警评估死信积压

触发阈值：`hvac_alarm_evaluation_outbox_depth{state="dead_letter"} > 0` 持续 5 分钟。

排查与处置：
1. 检查 `telemetry-worker` 日志、`hvac_alarm_evaluation_dead_letter_total` 的 `reason_family` 标签（`scope` / `transport` / `dependency`）与 `alarm-service` `/internal/v1/alarm-evaluations` mTLS 状态。
2. 修复契约或连接问题后按租户重放遥测评估死信记录。

## 告警路由配置重载失败

触发阈值：`increase(hvac_alarm_routing_reloads_total{outcome="failed"}[15m]) > 0`。

说明：服务已在内存保留上一版合法路由快照，现有告警投递不会中断，但本次变更未生效。
排查与处置：
1. 在告警页面路由配置卡片检查 `lastReloadErrorCode` 与收件人/站点路由 JSON 文件语法、时间窗、接收人引用一致性。
2. 修正磁盘配置后在页面触发「热重载路由配置」或向 `energy-api` 发送 `SIGHUP` 验证摘要更新。

## 告警怎么送到人

Prometheus 把告警交给 Alertmanager。Alertmanager 和转出告警的 `wecom-alert-adapter` 在 `alert-egress` 上，只有它们能访问外网。仓库里的 `deploy/platform/phase1/observability/alertmanager.yaml` 仍然是空接收方（`receiver: none`）。容器启动时用 `render-alertmanager-config.sh` 看运行目录里的文件：什么都没放，就原样用这个空接收方，告警留在 Alertmanager 里，不发出去。

密钥放在 `${PHASE1_RUNTIME_DIR}/alert-receiver/`（正式机器上是 `deploy/platform/phase1/runtime/server/alert-receiver/`）。这个目录在被忽略的 `runtime/` 下面，不要提交。样例在 `deploy/platform/phase1/observability/alert-receiver.example/`。

微信公众号 / 官方测试号模板消息：把样例 `wechat-mp.env.example` 和 `wechat-mp-secret.example` 复制并去掉 `.example`（权限 `0640`、属组 `65532`）。既可填入已认证微信服务号的 `AppID`/`AppSecret`/模板 ID/关注人 OpenID，也可直接使用[微信公众平台测试号](https://mp.weixin.qq.com/debug/cgi-bin/sandbox?t=sandbox/login)免费扫码开通（4 个模板字段默认 `title`、`severity`、`summary`、`time`，支持 `WECHAT_MP_KEY_*` 映射）。`Alertmanager` 配置里只写内网地址 `http://wecom-alert-adapter:9095/alertmanager`，不出现 `AppSecret` 或 `OpenID`。

企业微信群机器人：把样例 `wecom-webhook-url.example` 复制成 `wecom-webhook-url`，里面只留一行 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...`。适配器每次发送时读这个文件，Alertmanager 的配置里同样不会出现 key。

邮件：把 `smtp.env.example` 复制成 `smtp.env`，把 `smtp-password.example` 复制成 `smtp-password`（文件内容就是密码，不要加引号）。465 端口一连上就是 TLS，样例里 `SMTP_REQUIRE_TLS=false` 就是这种连法。密码只出现在 `smtp-password` 里，生成的配置用 `smtp_auth_password_file` 指过去。

配了哪几条渠道就会同时往哪些渠道投递（默认 `warning` 与 `ticket` 分流至 `none` 避免低级别波动轰炸，仅 `page` 与 `critical` 以及手工测试告警会推送；`page` 与 `critical` 每小时再提醒一次，其他级别每 4 小时一次，恢复时也会发送）。改完文件后重建这两个容器（要加 `--force-recreate`：Compose 定义没变时，光 `up -d` 不会重建，Alertmanager 仍用旧配置）：

```bash
node scripts/phase1-wsl-compose.mjs --integration --intelligence up -d --no-deps --force-recreate alertmanager wecom-alert-adapter
```

`page` 和 `critical` 每小时再提醒一次，恢复时也会发。

Prometheus 的抓取配置用仓库里的 `deploy/platform/phase1/observability/prometheus.yaml`。`wsl.override.yaml` 把这份和告警规则目录挂进容器，不再读运行目录里手改的那份。

## 发布时配置怎么生效

`prometheus.yaml`、`alertmanager.yaml` 和两个渲染脚本是按单个文件挂进容器的。发布解压 `source.tar` 时这些文件被换成新文件，正在跑的容器还读着旧的那一份；Compose 定义没变，部署脚本里的 `up -d` 也不会重建它们。所以以前改了告警规则或接收方，合并、发布之后并不生效，要等容器哪天重启。

现在 `deploy/platform/phase1/cd/observability-config.sh` 在发布里做三步，`apply-on-server.sh` 各调一次：

1. **解压之前（`check`）**：把这次发布里 Prometheus 和 Alertmanager 的配置文件算 sha256，和服务器上 `/opt/hvac-platform/observability-applied.tsv` 记的上次生效的那份比。变了的，用正在跑的那个镜像里的 `promtool check config`（连同 `alerts/*.yaml` 规则）和 `amtool check-config`（先按 `render-and-run.sh` 的方式带着 `alert-receiver/` 渲染一遍）检查。不合法就停下：文件没解压、镜像没换、什么都没重启，GitHub 上的部署失败，日志里有 promtool 或 amtool 的报错。
2. **解压之后（`sync`）**：解压 tar 只会新增和覆盖文件，不会删。以前从仓库删掉的规则文件会一直留在服务器的 `infra/observability/alerts/` 里，Prometheus 按 `alerts/*.yaml` 继续加载它。现在解压后把下面三个目录对齐成发布里的样子：发布里没有的文件删掉（日志里每个一行 `observability: removed …`），删空的子目录也删掉。
   - `infra/observability/alerts/`（Prometheus 规则）
   - `infra/observability/dashboards/`（Grafana 看板 JSON，Grafana 每 30 秒自己重读；provider 设了 `disableDeletion: true`，删了文件的看板会留在 Grafana 里变成普通看板，要的话在界面上手删）
   - `deploy/platform/phase1/observability/grafana/provisioning/`（Grafana 数据源和看板 provider，Grafana 重启时才读）

   只动这三个目录里的普通文件和符号链接（不跟进符号链接，指向的文件不动）；`runtime/`、`environments/*.env`、备份、`observability-applied.tsv` 等其他文件一概不碰。发布里这个目录一个文件都没有（tar 不完整）时不删，写一行 `left as is`；目录本身是符号链接或经符号链接指到平台目录外面时也不删，只打警告，不让部署失败。Alertmanager 没有模板目录，配置都是单个文件，解压时已经整份覆盖。第 1 步 `check` 校验的正是发布里的这一套规则，所以删完之后加载的规则和校验过的一致；删掉规则文件会让 Prometheus 的指纹变化，第 3 步会重启它。回滚（`rollback.sh`）只换镜像，不重新解压，也不恢复删掉的规则。
3. **部署和冒烟检查都通过之后（`apply`）**：重启配置变了的容器（重启会按路径重新挂载，读到新文件），等 `/-/ready`，再看 `prometheus_config_last_reload_successful` 或 `alertmanager_config_last_reload_successful` 是 1，然后把这次的 sha256 记进 `observability-applied.tsv`。默认等 180 秒（`HVAC_OBSERVABILITY_READY_SECONDS`）。

没有记录的时候（第一次带上这个脚本的发布）两个都会检查并重启一次。没有在跑的容器（比如没开 observability 档）会跳过。

`apply` 失败时，业务服务已经是新版本，不会因此退回镜像；部署标成失败，记录不更新，下一次发布会再试。先看：

```bash
docker logs hvac-platform-prometheus-1 --since 10m
docker logs hvac-platform-alertmanager-1 --since 10m
```

改好配置再发一次；要马上生效，也可以在服务器上手工重建：

```bash
node scripts/phase1-wsl-compose.mjs --integration --intelligence up -d --no-deps --force-recreate prometheus alertmanager
```

只改了 `alert-receiver/` 里的密钥文件不会触发这一步（它们不在发布里），按上面「告警怎么送到人」手工重建。

## 追踪队列丢弃跨度

告警：`Phase1TelemetrySpansDropped`（`increase(s0_telemetry_dropped_spans[5m]) > 0` 连续成立 5 分钟）。

各 Go 服务把追踪跨度放进有固定上限的异步队列再发往 OpenTelemetry 收集器（`OTEL_EXPORTER_OTLP_ENDPOINT`）。队列满时为了不拖慢或卡死业务请求，新产生的跨度会被直接丢弃并累加 `s0_telemetry_dropped_spans`。业务功能照常运行，只是排查问题时追踪链路会缺段。

常见原因：

1. `otel-collector` 容器停止、重启或后端处理变慢，导致每次导出都卡满 750ms 超时，把队列堵死。
2. 观测档位没开 `otel-collector`（例如只开了核心指标档），却仍配置了指向 `otel-collector:4318` 的导出地址。
3. 短时间内请求或后台任务突然暴增，跨度产生速度持续超过异步队列消费速度。

现场排查动作：

1. 先确认对应服务的业务接口和核心指标是否正常（丢弃跨度不会阻塞数据库事务和接口响应）。
2. 访问或查看该服务诊断端口的 `/diagnostics`（`telemetry.droppedSpans` 与 `telemetry.failedExports`）以及 `/metrics` 中的 `s0_telemetry_dropped_spans`、`s0_telemetry_failed_exports`，确认是否伴随 `S0TelemetryExportFailures` 告警。
3. 在服务器上执行 `docker ps -a --filter name=otel-collector` 和 `docker logs --tail 80 hvac-platform-otel-collector-1`，确认收集器与网络是否通畅；若开了全量追踪档，同时检查 `tempo` 容器状态和磁盘余量。
4. 只有确认收集器完全健康且队列仍持续打满时，再评估内存余量后调整队列大小，不要靠盲目调大队列掩盖收集器堵塞。

## 核心服务就绪探针依赖异常

告警：`Phase1DependencyReadinessDegraded`（`min by (service, dependency) (s0_dependency_up{required="true"}) == 0` 连续成立 2 分钟）。

各 Go 服务的诊断端口 `/health/ready` 会并发探测自身依赖。标为必需（`required="true"`）的依赖一旦连续探测失败，`/health/ready` 会返回 HTTP 503 并把 `s0_dependency_up{required="true"}` 置为 `0`，让容器或网关把该实例摘出就绪状态；非必需依赖（`required="false"`）异常只标为降级（`degraded`），不会触发本告警。

常见原因：

1. 对应依赖（如 PostgreSQL、ClickHouse、Redis、身份服务或下游核心服务）进程宕机、连接池打满或正在重启。
2. 数据库表结构预检未通过、密码或内部 TLS 证书过期/权限不对，导致探测连接被拒或超时（单次探针超时 1 秒）。
3. Docker 内部网络异常或容器 DNS 解析失败。

现场排查动作：

1. 从告警标签看清是哪一个 `service` 的哪一个 `dependency` 失败（如 `service="energy-api"`、`dependency="postgres-session"`）。
2. `/health/ready` 返回体里的错误详情已脱敏为 `[REDACTED]`，要看真实原因直接查对应服务容器日志里的 `readiness_dependency_failed` 记录：`docker logs --tail 100 <容器名> | grep readiness_dependency_failed`。
3. 核对被指出的依赖容器状态与同时间段告警（`Phase1PostgresDown`、`Phase1ClickHouseDown`、`Phase1RedisDown`、`Phase1ContainerUnhealthy`），优先恢复底层数据库或依赖服务。
4. 若底层服务正常而探针仍失败，检查该服务环境变量里的连接地址、内部证书目录（`INTERNAL_PKI_DIR`）挂载与文件权限，确认恢复后 `/health/ready` 返回 `ready` 且 `s0_dependency_up` 回到 `1`。
