<template>
  <div>
    <div v-if="status.scheduler && !status.scheduler.alive" class="card" style="border-color:#f5a623;background:#fff8ec">
      <strong>⚠️ 备份调度未运行</strong>
      <p class="muted" style="margin:6px 0 0">
        备份容器最近一次心跳：{{ status.scheduler.heartbeat_at || '从未收到' }}。
        请在服务器执行 <code>docker compose ps</code> 查看 <code>expense-backup</code> 是否为 Up，
        或直接手动备份：<code>docker compose exec backup /opt/backup/backup-db.sh</code>。
      </p>
    </div>

    <div v-if="info && !info.db_reachable" class="card" style="border-color:#ffccc7;background:#fff1f0">
      <strong>❌ 备份容器连接数据库失败</strong>
      <p class="muted" style="margin:6px 0 0">
        {{ info.db_user }}@{{ info.host }}:{{ info.port }}/{{ info.database }} —— {{ info.db_ping || '无返回' }}
      </p>
    </div>

    <div class="grid grid-2 mb">
      <div class="card">
        <div class="flex-between">
          <h3 style="margin:0">数据库备份</h3>
          <span v-if="status.pending?.db" class="tag tag-orange">排队执行中…</span>
        </div>
        <template v-if="status.db">
          <p class="muted">最近备份：{{ status.db.finished_at || '-' }}</p>
          <p class="muted">文件：{{ status.db.file }}</p>
          <p class="muted">大小：{{ fmtSize(status.db.size) }} · 校验：<span :class="status.db.verified ? 'tag tag-green' : 'tag tag-red'">{{ status.db.verified ? 'SHA256 通过' : '未通过' }}</span></p>
          <p class="muted">NAS 同步：{{ status.db.nas_synced ? '✅ 已同步' : '未配置/未同步' }}</p>
        </template>
        <p v-else class="muted">暂无成功备份记录</p>
        <div v-if="status.errors?.db" class="err-box">
          <strong>最近一次失败：</strong>{{ status.errors.db.message }}
          <div class="muted" style="margin-top:4px">{{ status.errors.db.at }}</div>
        </div>
        <button class="btn btn-primary mt" :disabled="busy" @click="trigger('db')">立即备份数据库</button>
      </div>

      <div class="card">
        <div class="flex-between">
          <h3 style="margin:0">发票附件备份</h3>
          <span v-if="status.pending?.files" class="tag tag-orange">排队执行中…</span>
        </div>
        <template v-if="status.files">
          <p class="muted">最近备份：{{ status.files.finished_at || '-' }}</p>
          <p class="muted">文件：{{ status.files.file }}</p>
          <p class="muted">大小：{{ fmtSize(status.files.size) }} · 校验：<span :class="status.files.verified ? 'tag tag-green' : 'tag tag-red'">{{ status.files.verified ? 'SHA256 通过' : '未通过' }}</span></p>
          <p class="muted">NAS 同步：{{ status.files.nas_synced ? '✅ 已同步' : '未配置/未同步' }}</p>
        </template>
        <p v-else class="muted">暂无成功备份记录</p>
        <div v-if="status.errors?.files" class="err-box">
          <strong>最近一次失败：</strong>{{ status.errors.files.message }}
          <div class="muted" style="margin-top:4px">{{ status.errors.files.at }}</div>
        </div>
        <button class="btn btn-primary mt" :disabled="busy" @click="trigger('files')">立即备份附件</button>
      </div>
    </div>

    <div class="card">
      <div class="flex-between mb">
        <h3 style="margin:0">备份文件（磁盘实际大小）</h3>
        <button class="btn btn-sm" :disabled="busy" @click="load">刷新</button>
      </div>
      <div class="table-wrap">
        <table class="list-table">
          <thead><tr><th class="col-detail">文件</th><th class="col-method">类型</th><th class="col-method">大小</th><th class="col-status mobile-hide">状态</th><th class="col-time mobile-hide">修改时间</th></tr></thead>
          <tbody>
            <tr v-for="f in status.archives" :key="f.name">
              <td class="col-detail"><span class="ellipsis" :title="f.name">{{ f.name }}</span></td>
              <td class="col-method">{{ f.type === 'db' ? '数据库' : '附件' }}</td>
              <td class="col-method" :title="fmtSize(f.size)">{{ fmtSize(f.size) }}</td>
              <td class="col-status mobile-hide"><span class="tag" :class="f.valid ? 'tag-green' : 'tag-red'">{{ f.valid ? '有效' : '空文件/异常' }}</span></td>
              <td class="col-time mobile-hide" :title="fmtTime(f.mtime)">{{ fmtTime(f.mtime) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="!status.archives?.length" class="empty">备份目录中暂无文件</div>
      </div>
      <p class="muted mt">正常数据库备份大小通常为几十 KB ~ 数百 MB；若长期显示 KB 级以下或"空文件"，请查看上方失败原因。</p>
    </div>

    <div class="card">
      <h3>备份历史（最近 60 条）</h3>
      <div class="table-wrap">
        <table class="list-table">
          <thead><tr><th class="col-method">类型</th><th class="col-detail">文件</th><th class="col-method">大小</th><th class="col-status mobile-hide">SHA256 校验</th><th class="col-status mobile-hide">NAS 同步</th><th class="col-time mobile-hide">完成时间</th></tr></thead>
          <tbody>
            <tr v-for="h in status.history" :key="h.file">
              <td class="col-method">{{ h.type === 'db' ? '数据库' : '附件' }}</td>
              <td class="col-detail"><span class="ellipsis" :title="h.file">{{ h.file }}</span></td>
              <td class="col-method" :title="fmtSize(h.size)">{{ fmtSize(h.size) }}</td>
              <td class="col-status mobile-hide"><span class="tag" :class="h.verified ? 'tag-green' : 'tag-red'">{{ h.verified ? '通过' : '失败' }}</span></td>
              <td class="col-status mobile-hide">{{ h.nas_synced ? '已同步' : '-' }}</td>
              <td class="col-time mobile-hide" :title="h.finished_at">{{ h.finished_at }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="!status.history?.length" class="empty">暂无备份历史</div>
      </div>
      <p class="muted mt">恢复操作请在宿主机执行 scripts/restore-db.sh 与 scripts/restore-files.sh，详见部署文档。</p>
    </div>

    <div class="card">
      <div class="flex-between mb">
        <h3 style="margin:0">备份容器自检与日志</h3>
        <button class="btn btn-sm" :disabled="busy" @click="load">刷新</button>
      </div>
      <div class="diag">
        <div><span class="muted">备份目录</span><code>{{ status.dir || '-' }}</code></div>
        <div><span class="muted">调度心跳</span>
          <span class="tag" :class="status.scheduler?.alive ? 'tag-green' : 'tag-red'">
            {{ status.scheduler?.alive ? '运行中' : '未运行' }}
          </span>
          <span class="muted" style="margin-left:8px">{{ status.scheduler?.heartbeat_at || '无' }}</span>
        </div>
        <div><span class="muted">mysqldump</span><code>{{ info?.mysqldump || '未探测到（容器未启动？）' }}</code></div>
        <div><span class="muted">备份目录可写</span>
          <span class="tag" :class="info?.backup_dir_writable ? 'tag-green' : 'tag-red'">{{ info ? (info.backup_dir_writable ? '是' : '否') : '-' }}</span>
        </div>
        <div><span class="muted">附件目录</span>
          <span class="tag" :class="info?.upload_dir_present ? 'tag-green' : 'tag-red'">{{ info ? (info.upload_dir_present ? '已挂载' : '缺失') : '-' }}</span>
        </div>
        <div><span class="muted">数据库连接</span>
          <span class="tag" :class="info?.db_reachable ? 'tag-green' : 'tag-red'">{{ info ? (info.db_reachable ? '正常' : '失败') : '-' }}</span>
        </div>
      </div>
      <pre class="log">{{ (status.scheduler?.log || []).join('\n') || '（暂无日志。若此处为空，说明备份容器未运行新版本：请执行 docker compose up -d --build 重建）' }}</pre>
      <p class="muted mt">
        仍无备份时可手动执行：<code>docker compose exec backup /opt/backup/backup-db.sh</code>；
        或 <code>./scripts/backup-now.sh all</code>。日志文件在宿主机 <code>data/backups/backup.log</code>。
      </p>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, inject, onUnmounted } from 'vue';
import { api } from '../api';
import { fmtTime } from '../store';

const toast = inject('toast');
const status = ref({});
const busy = ref(false);
let pollTimer = null;

const info = computed(() => status.value.scheduler?.info || null);

const fmtSize = (n) => n == null ? '-' : n >= 1048576 ? (n / 1048576).toFixed(2) + ' MB'
  : n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B';

async function load() {
  try {
    status.value = await api.get('/backups/status');
  } catch (e) {
    toast(e.message, 'err');
  }
}

function startPolling(prevStamp) {
  stopPolling();
  let ticks = 0;
  pollTimer = setInterval(async () => {
    ticks++;
    await load();
    const changed = (status.value.db?.finished_at !== prevStamp.db)
      || (status.value.files?.finished_at !== prevStamp.files);
    if (changed || ticks >= 30) {
      stopPolling();
      if (changed) toast('备份已完成');
    }
  }, 6000);
}
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

async function trigger(type) {
  busy.value = true;
  try {
    const r = await api.post('/backups/trigger', { type });
    toast(r.message, r.scheduler_alive ? 'ok' : 'err');
    const prev = { db: status.value.db?.finished_at, files: status.value.files?.finished_at };
    await load();
    startPolling(prev);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    busy.value = false;
  }
}

onMounted(load);
onUnmounted(stopPolling);
</script>

<style scoped>
.err-box {
  margin-top: 12px; padding: 10px 12px; border-radius: 8px;
  background: #fff1f0; border: 1px solid #ffccc7; color: #a8071a; font-size: 13px;
  word-break: break-all;
}
code { background: #f2f3f5; padding: 1px 5px; border-radius: 4px; }
.diag {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 8px 20px; font-size: 13px; margin-bottom: 12px;
}
.diag > div { display: flex; align-items: center; gap: 8px; }
.diag .muted { min-width: 84px; }
.log {
  margin: 0; padding: 10px 12px; max-height: 320px; overflow: auto;
  background: #0f172a; color: #cbd5e1; border-radius: 8px;
  font-size: 12px; line-height: 1.55; white-space: pre-wrap; word-break: break-all;
}
</style>
