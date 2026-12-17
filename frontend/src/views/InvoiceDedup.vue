<template>
  <div class="card">
    <h3>发票查重查询</h3>
    <div class="flex mb">
      <input v-model="q" placeholder="输入发票号码 / 销售方 / 申请单号" style="max-width:360px" @keyup.enter="search" />
      <button class="btn btn-primary" @click="search">查询</button>
    </div>
    <p class="muted mb">查询某张发票是否已在系统中报销过，防止重复报销。</p>
    <div class="table-wrap" v-if="searched">
      <table class="list-table">
        <thead><tr><th class="col-no">发票号码</th><th class="col-date mobile-hide">开票日期</th><th class="col-payee">销售方</th><th class="col-amount">价税合计</th><th class="col-no mobile-hide">所属申请单</th><th class="col-person mobile-hide">申请人</th><th class="col-status mobile-hide">申请状态</th><th class="col-status mobile-hide">重复标记</th></tr></thead>
        <tbody>
          <tr v-for="i in list" :key="i.id">
            <td class="col-no" :title="i.invoice_no || '-'">{{ i.invoice_no || '-' }}</td>
            <td class="col-date mobile-hide">{{ i.invoice_date ? String(i.invoice_date).slice(0,10) : '-' }}</td>
            <td class="col-payee"><span class="ellipsis" :title="i.seller || '-'">{{ i.seller || '-' }}</span></td>
            <td class="col-amount" :title="fmtMoney(i.amount)">{{ fmtMoney(i.amount) }}</td>
            <td class="col-no mobile-hide"><a href="javascript:;" :title="i.app_no" @click="$router.push(`/apply/${i.application_id}`)">{{ i.app_no }}</a></td>
            <td class="col-person mobile-hide" :title="i.applicant_name">{{ i.applicant_name }}</td>
            <td class="col-status mobile-hide" :title="STATUS[i.status]?.label"><span class="tag" :class="STATUS[i.status]?.cls">{{ STATUS[i.status]?.label }}</span></td>
            <td class="col-status mobile-hide"><span v-if="i.dup_flag" class="tag tag-red">重复</span><span v-else class="tag tag-green">正常</span></td>
          </tr>
        </tbody>
      </table>
      <div v-if="!list.length" class="empty">未查询到相关发票记录</div>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { api } from '../api';
import { STATUS, fmtMoney } from '../store';

const q = ref('');
const list = ref([]);
const searched = ref(false);

async function search() {
  if (!q.value.trim()) return;
  const r = await api.get(`/invoices/search?q=${encodeURIComponent(q.value.trim())}`);
  list.value = r.list;
  searched.value = true;
}
</script>
