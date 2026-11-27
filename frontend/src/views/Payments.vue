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
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { api } from '../api';
import { fmtMoney, fmtTime } from '../store';

const list = ref([]);
onMounted(async () => {
  const r = await api.get('/finance/payments');
  list.value = r.list;
});
</script>
