<template>
  <div>
    <div class="grid grid-4 mb">
      <div class="stat"><div class="label">审批中</div><div class="num" style="color:var(--primary)">{{ s.my?.approving || 0 }}</div></div>
      <div class="stat"><div class="label">本月已批金额</div><div class="num">{{ fmtMoney(s.monthTotal) }}</div></div>
      <div class="stat" v-if="store.hasRole('approver','cashier','finance','branch_finance','admin')">
        <div class="label">待我审批</div><div class="num" style="color:var(--orange)">{{ s.pendingApproval || 0 }}</div>
      </div>
      <div class="stat" v-if="store.hasRole('cashier')">
        <div class="label">出纳待办（审核/付款）</div>
        <div class="num" style="color:var(--orange)">{{ (s.finance?.finance_review||0) + (s.finance?.approved||0) }}</div>
      </div>
      <div class="stat" v-if="store.hasRole('finance')">
        <div class="label">财务待办（已付款待归档）</div>
        <div class="num" style="color:var(--green)">{{ s.finance?.paid || 0 }}</div>
      </div>
    </div>

    <!-- 财务：审批完成/已归档单据的追加发票复核 -->
    <div v-if="store.hasRole('finance','admin')" class="card mb">
      <div class="flex-between mb">
        <h3 style="margin:0">
          追加发票申请
          <span v-if="supplements.length" class="todo-badge">{{ supplements.length }}</span>
        </h3>
        <button class="btn btn-sm" @click="reload">刷新</button>
      </div>
      <p class="muted">仅显示已审批完成、已付款或已归档单据的追加申请；仍在审批流程中的追加发票随原审批流程处理。</p>
      <div class="table-wrap">
        <table class="list-table">
          <thead><tr><th class="col-no">申请单</th><th class="col-person mobile-hide">申请人</th><th class="col-detail mobile-hide">发票</th><th class="col-amount mobile-hide">金额</th><th class="col-title">追加理由</th><th class="col-time mobile-hide">申请时间</th><th class="col-action">操作</th></tr></thead>
          <tbody>
            <tr v-for="r in supplements" :key="r.id">
              <td class="col-no">
                <a href="javascript:;" :title="r.app_no" @click="$router.push(`/apply/${r.application_id}`)">{{ r.app_no }}</a>
                <div class="ellipsis muted" :title="r.title">{{ r.title }}</div>
              </td>
              <td class="col-person mobile-hide" :title="r.applicant_name">{{ r.applicant_name }}</td>
              <td class="col-detail mobile-hide">
                {{ r.invoice_no || '-' }}
                <div><a class="ellipsis" :title="r.original_name" href="#" @click.prevent="openInvoice(r.id)">{{ r.original_name }}</a></div>
              </td>
              <td class="col-amount mobile-hide" :title="fmtMoney(r.amount)">{{ fmtMoney(r.amount) }}</td>
              <td class="col-title"><span class="ellipsis" :title="r.append_reason">{{ r.append_reason }}</span></td>
              <td class="col-time mobile-hide" :title="fmtTime(r.append_requested_at)">{{ fmtTime(r.append_requested_at) }}</td>
              <td class="col-action action-cell">
                <button class="btn btn-sm btn-primary" @click="reviewSupplement(r, 'approve')">同意</button>
                <button class="btn btn-sm btn-danger" @click="reviewSupplement(r, 'reject')">驳回</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="!supplements.length" class="empty">暂无待复核的追加发票申请</div>
      </div>
    </div>

    <div class="card">
      <div class="flex-between mb">
        <h3 style="margin:0">最近申请</h3>
        <button class="btn btn-primary btn-sm" @click="$router.push('/apply/new')">➕ 发起付款申请</button>
      </div>
      <div class="table-wrap">
        <table class="list-table">
          <thead><tr><th class="col-no">单号</th><th class="col-title">标题</th><th class="col-amount">金额</th><th class="col-status mobile-hide">状态</th><th class="col-time mobile-hide">更新时间</th></tr></thead>
          <tbody>
            <tr v-for="a in s.recent" :key="a.id" style="cursor:pointer" @click="$router.push(`/apply/${a.id}`)">
              <td class="col-no" :title="a.app_no">{{ a.app_no }}</td><td class="col-title"><span class="ellipsis" :title="a.title">{{ a.title }}</span></td><td class="col-amount" :title="fmtMoney(a.amount)">{{ fmtMoney(a.amount) }}</td>
              <td class="col-status mobile-hide" :title="STATUS[a.status]?.label"><span class="tag" :class="STATUS[a.status]?.cls">{{ STATUS[a.status]?.label }}</span></td>
              <td class="col-time mobile-hide" :title="fmtTime(a.updated_at)">{{ fmtTime(a.updated_at) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-if="!s.recent?.length" class="empty">暂无申请，点击右上角发起第一笔付款申请</div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, inject } from 'vue';
import { api } from '../api';
import { store, STATUS, fmtMoney, fmtTime } from '../store';
import { openFile } from '../fileLink';

const toast = inject('toast');
const s = ref({ my: {}, finance: {}, recent: [] });
const supplements = ref([]);
const openInvoice = (id) => openFile(`/api/files/invoice/${id}`);

async function reload() {
  const [summary, pending] = await Promise.all([
    api.get('/dashboard/summary'),
    store.hasRole('finance', 'admin')
      ? api.get('/invoices/supplements/pending')
      : Promise.resolve({ list: [] })
  ]);
  s.value = summary;
  supplements.value = pending.list;
}

async function reviewSupplement(row, action) {
  let comment = '';
  if (action === 'approve') {
    if (!confirm(`同意将发票 ${row.invoice_no || row.original_name} 追加到 ${row.app_no}？`)) return;
  } else {
    comment = prompt(`驳回该追加发票申请，请填写驳回原因（必填）。\n驳回后发票记录和文件都会被删除，员工可重新上传。`) || '';
    if (!comment.trim()) return;
  }
  try {
    await api.post(`/invoices/supplements/${row.id}/${action}`, { comment });
    toast(action === 'approve' ? '已同意，发票已加入申请单' : '已驳回，发票记录与文件已删除');
    await reload();
  } catch (e) {
    toast(e.message, 'err');
  }
}

onMounted(() => {
  reload().catch(e => toast(e.message, 'err'));
});
</script>

<style scoped>
.todo-badge {
  display: inline-block; min-width: 20px; height: 20px; padding: 0 6px;
  border-radius: 999px; background: #e5484d; color: #fff;
  font-size: 12px; line-height: 20px; text-align: center; vertical-align: middle;
}
</style>
