<template>
  <div class="card">
    <h3>付款记录</h3>
    <div class="table-wrap">
      <table>
        <thead><tr><th>单号</th><th>标题</th><th>申请人</th><th>收款单位</th><th>付款金额</th><th>方式</th><th>流水号</th><th>付款时间</th><th>经办人</th></tr></thead>
        <tbody>
          <tr v-for="p in list" :key="p.id">
            <td><a href="javascript:;" @click="$router.push(`/apply/${p.application_id}`)">{{ p.app_no }}</a></td>
            <td>{{ p.title }}</td><td>{{ p.applicant_name }}</td><td>{{ p.payee_name }}</td>
            <td>{{ fmtMoney(p.amount) }}</td><td>{{ p.method }}</td><td>{{ p.transaction_no || '-' }}</td>
            <td>{{ fmtTime(p.paid_at) }}</td><td>{{ p.operator_name }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="!list.length" class="empty">暂无付款记录</div>
    </div>
    <Pagination :total="total" :page="page" :page-size="pageSize" :options="[20, 50, 100]" @change="changePage" />
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { api } from '../api';
import { fmtMoney, fmtTime } from '../store';
import Pagination from '../components/Pagination.vue';

const list = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
async function load() {
  const r = await api.get(`/finance/payments?page=${page.value}&pageSize=${pageSize.value}`);
  list.value = r.list;
  total.value = Number(r.total ?? r.list.length);
}
function changePage({ page: p, pageSize: size }) {
  page.value = p;
  pageSize.value = size;
  load();
}
onMounted(load);
</script>
