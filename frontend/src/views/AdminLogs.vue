<template>
  <div class="card">
    <div class="flex-between mb">
      <h3 style="margin:0">操作日志</h3>
      <div class="flex">
        <input v-model="q" placeholder="搜索操作人 / 动作 / 内容" style="max-width:280px" @keyup.enter="load" />
        <button class="btn" @click="load">查询</button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>详情</th><th>IP</th></tr></thead>
        <tbody>
          <tr v-for="l in list" :key="l.id">
            <td>{{ fmtTime(l.created_at) }}</td>
            <td>{{ l.user_name || '-' }}</td>
            <td><span class="tag tag-blue">{{ l.action }}</span></td>
            <td>{{ l.entity_type }} #{{ l.entity_id }}</td>
            <td style="white-space:normal;max-width:360px">{{ l.detail }}</td>
            <td>{{ l.ip }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="!list.length" class="empty">暂无日志</div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { api } from '../api';
import { fmtTime } from '../store';

const q = ref('');
const list = ref([]);
async function load() {
  const r = await api.get('/admin/audit-logs' + (q.value.trim() ? `?q=${encodeURIComponent(q.value.trim())}` : ''));
  list.value = r.list;
}
onMounted(load);
</script>
