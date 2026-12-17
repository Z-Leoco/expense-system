<template>
  <div class="card">
    <div class="flex-between mb">
      <h3 style="margin:0">付款记录</h3>
      <div class="payment-search">
        <input v-model="search.dateFrom" type="date" title="申请开始日期" @keyup.enter="applySearch" />
        <span class="muted">至</span>
        <input v-model="search.dateTo" type="date" title="申请结束日期" @keyup.enter="applySearch" />
        <input v-model="search.title" placeholder="标题模糊匹配" @keyup.enter="applySearch" />
        <input v-model="search.applicant" placeholder="申请人" @keyup.enter="applySearch" />
        <button class="btn btn-sm btn-primary" @click="applySearch">搜索</button>
        <button class="btn btn-sm" @click="resetSearch">重置</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="list-table">
        <thead><tr><th class="col-no">单号</th><th class="col-title">标题</th><th class="col-person mobile-hide">申请人</th><th class="col-payee mobile-hide">收款单位</th><th class="col-amount">付款金额</th><th class="col-method mobile-hide">方式</th><th class="col-serial mobile-hide">流水号</th><th class="col-time mobile-hide">付款时间</th><th class="col-person mobile-hide">经办人</th></tr></thead>
        <tbody>
          <tr v-for="p in list" :key="p.id">
            <td class="col-no"><a href="javascript:;" :title="p.app_no" @click="$router.push(`/apply/${p.application_id}`)">{{ p.app_no }}</a></td>
            <td class="col-title"><span class="ellipsis" :title="p.title">{{ p.title }}</span></td><td class="col-person mobile-hide" :title="p.applicant_name">{{ p.applicant_name }}</td><td class="col-payee mobile-hide"><span class="ellipsis" :title="p.payee_name || '-'">{{ p.payee_name || '-' }}</span></td>
            <td class="col-amount" :title="fmtMoney(p.amount)">{{ fmtMoney(p.amount) }}</td><td class="col-method mobile-hide" :title="p.method">{{ p.method }}</td><td class="col-serial mobile-hide"><span class="ellipsis" :title="p.transaction_no || '-'">{{ p.transaction_no || '-' }}</span></td>
            <td class="col-time mobile-hide" :title="fmtTime(p.paid_at)">{{ fmtTime(p.paid_at) }}</td><td class="col-person mobile-hide" :title="p.operator_name">{{ p.operator_name }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="!list.length" class="empty">暂无付款记录</div>
    </div>
    <Pagination :total="total" :page="page" :page-size="pageSize" :options="[20, 50, 100]" @change="changePage" />
  </div>
</template>

<script setup>
import { ref, onMounted, inject } from 'vue';
import { api } from '../api';
import { fmtMoney, fmtTime } from '../store';
import Pagination from '../components/Pagination.vue';

const toast = inject('toast');
const list = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const search = ref({ dateFrom: '', dateTo: '', title: '', applicant: '' });
async function load() {
  const params = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize.value) });
  if (search.value.dateFrom) params.set('dateFrom', search.value.dateFrom);
  if (search.value.dateTo) params.set('dateTo', search.value.dateTo);
  if (search.value.title.trim()) params.set('title', search.value.title.trim());
  if (search.value.applicant.trim()) params.set('applicant', search.value.applicant.trim());
  const r = await api.get(`/finance/payments?${params}`);
  list.value = r.list;
  total.value = Number(r.total ?? r.list.length);
}
function applySearch() {
  if (search.value.dateFrom && search.value.dateTo && search.value.dateFrom > search.value.dateTo) {
    toast('申请开始日期不能晚于结束日期', 'err');
    return;
  }
  page.value = 1;
  load();
}
function resetSearch() {
  search.value = { dateFrom: '', dateTo: '', title: '', applicant: '' };
  page.value = 1;
  load();
}
function changePage({ page: p, pageSize: size }) {
  page.value = p;
  pageSize.value = size;
  load();
}
onMounted(load);
</script>

<style scoped>
.payment-search { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.payment-search input { width: auto; min-width: 130px; padding: 7px 9px; }
.payment-search input[placeholder] { width: 150px; }
@media (max-width: 900px) {
  .payment-search { justify-content: flex-start; }
  .payment-search input, .payment-search input[placeholder] { width: 100%; }
}
</style>
