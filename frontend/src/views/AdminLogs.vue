<template>
  <div class="card">
    <div class="flex-between mb">
      <h3 style="margin:0">操作日志</h3>
      <div class="flex">
        <input v-model="q" placeholder="搜索操作人 / 动作 / 内容" style="max-width:280px" @keyup.enter="search" />
        <button class="btn" @click="search">查询</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="list-table">
        <thead><tr><th class="col-time">时间</th><th class="col-person mobile-hide">操作人</th><th class="col-method">动作</th><th class="col-no mobile-hide">对象</th><th class="col-detail">详情</th><th class="col-date mobile-hide">IP</th></tr></thead>
        <tbody>
          <tr v-for="l in list" :key="l.id">
            <td class="col-time" :title="fmtTime(l.created_at)">{{ fmtTime(l.created_at) }}</td>
            <td class="col-person mobile-hide" :title="l.user_name || '-'">{{ l.user_name || '-' }}</td>
            <td class="col-method"><span class="tag tag-blue">{{ l.action }}</span></td>
            <td class="col-no mobile-hide" :title="l.entity_type + ' #' + l.entity_id">{{ l.entity_type }} #{{ l.entity_id }}</td>
            <td class="col-detail"><span class="ellipsis" :title="l.detail">{{ l.detail }}</span></td>
            <td class="col-date mobile-hide" :title="l.ip">{{ l.ip }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="!list.length" class="empty">暂无日志</div>
    </div>
    <Pagination :total="total" :page="page" :page-size="pageSize" :options="[50, 100, 200]" @change="changePage" />
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { api } from '../api';
import { fmtTime } from '../store';
import Pagination from '../components/Pagination.vue';

const q = ref('');
const list = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(50);
async function load() {
  const params = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize.value) });
  if (q.value.trim()) params.set('q', q.value.trim());
  const r = await api.get(`/admin/audit-logs?${params}`);
  list.value = r.list;
  total.value = Number(r.total ?? r.list.length);
}
function search() { page.value = 1; load(); }
function changePage({ page: p, pageSize: size }) {
  page.value = p;
  pageSize.value = size;
  load();
}
onMounted(load);
</script>
