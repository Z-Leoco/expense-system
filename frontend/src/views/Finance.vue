<template>
  <div class="card">
    <div class="toolbar mb">
      <div class="flex">
        <button v-for="t in tabs" :key="t.key" class="btn tab-btn" :class="{ 'btn-primary': tab === t.key }"
                @click="switchTab(t.key)">
          {{ t.label }}
          <span v-if="counts[t.key] && t.key !== 'archived'" class="tab-badge">{{ counts[t.key] > 99 ? '99+' : counts[t.key] }}</span>
        </button>
      </div>
      <div v-if="tab === 'archived'" class="archive-search">
        <input v-model="search.dateFrom" type="date" title="申请开始日期" @keyup.enter="applySearch" />
        <span class="muted">至</span>
        <input v-model="search.dateTo" type="date" title="申请结束日期" @keyup.enter="applySearch" />
        <input v-model="search.title" placeholder="标题模糊匹配" @keyup.enter="applySearch" />
        <input v-model="search.applicant" placeholder="申请人" @keyup.enter="applySearch" />
        <button class="btn btn-sm btn-primary" @click="applySearch">搜索</button>
        <button class="btn btn-sm" @click="resetSearch">重置</button>
      </div>
      <button v-if="tab === 'approved' && isCashier && !isBranchPage" class="btn btn-primary btn-sm"
              :disabled="!selected.length" @click="openPay(selectedApps)">
        💰 {{ selected.length > 1 ? `合并付款（${selected.length} 笔）` : '付款所选申请' }}
      </button>
    </div>
    <p v-if="tab === 'approved' && isCashier && !isBranchPage" class="muted mb">
      可勾选多笔申请使用同一个交易流水号合并付款，也可在单行点击“付款”单独处理。
    </p>
    <div class="table-wrap">
      <table class="list-table">
        <thead><tr>
          <th v-if="tab === 'approved' && isCashier && !isBranchPage" style="width:42px">
            <input type="checkbox" :checked="allSelected" @change="toggleAll" title="全选本页" />
          </th>
          <th class="col-no">单号</th><th class="col-type mobile-hide">类型</th><th class="col-title">标题</th><th class="col-person mobile-hide">申请人</th>
          <th v-if="tab === 'archived'" class="col-time mobile-hide">申请时间</th>
          <th class="col-amount">金额</th><th class="col-payee mobile-hide">收款单位</th><th class="col-num mobile-hide">发票数</th><th class="col-action">操作</th>
        </tr></thead>
        <tbody>
          <tr v-for="a in list" :key="a.id">
            <td v-if="tab === 'approved' && isCashier && !isBranchPage"><input type="checkbox" :value="a.id" v-model="selected" /></td>
            <td class="col-no"><a href="javascript:;" :title="a.app_no" @click="$router.push(`/apply/${a.id}`)">{{ a.app_no }}</a></td>
            <td class="col-type mobile-hide"><span class="tag" :class="a.type === 'expense' ? 'tag-purple' : 'tag-blue'">{{ a.type === 'expense' ? '报销' : '付款' }}</span></td>
            <td class="col-title"><span class="ellipsis" :title="a.title">{{ a.title }}</span></td><td class="col-person mobile-hide" :title="a.applicant_name">{{ a.applicant_name }}</td>
            <td v-if="tab === 'archived'" class="col-time mobile-hide" :title="fmtTime(a.submitted_at)">{{ fmtTime(a.submitted_at) }}</td>
            <td class="col-amount" :title="fmtMoney(a.amount)">{{ fmtMoney(a.amount) }}</td>
            <td class="col-payee mobile-hide"><span class="ellipsis" :title="a.payee_name || '-'">{{ a.payee_name || '-' }}</span></td><td class="mobile-hide">{{ a.invoice_count }}</td>
            <td class="col-action action-cell">
              <template v-if="tab === 'finance_review' && isCashier">
                <button class="btn btn-sm btn-primary" @click="review(a, 'approve')">审核通过</button>
                <button class="btn btn-sm btn-danger" @click="review(a, 'reject')">驳回</button>
              </template>
              <button v-else-if="tab === 'approved' && isCashier" class="btn btn-sm btn-primary" @click="openPay([a])">付款</button>
              <button v-else-if="tab === 'paid' && isFinance" class="btn btn-sm btn-primary" @click="archive(a)">归档</button>
              <span v-else class="muted">{{ tab === 'archived' ? '已归档' : '等待下一环节' }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="!list.length" class="empty">{{ tab === 'archived' ? '暂无符合条件的已归档申请' : '暂无待处理事项' }}</div>
    </div>

    <div v-if="tab === 'archived'" class="pagination mt">
      <span class="muted">共 {{ total }} 条</span>
      <label>每页
        <select v-model.number="pageSize" @change="page = 1; load()">
          <option :value="20">20</option><option :value="50">50</option><option :value="100">100</option>
        </select>
        条
      </label>
      <button class="btn btn-sm" :disabled="page <= 1" @click="page--; load()">上一页</button>
      <span>第 {{ page }} / {{ pageCount }} 页</span>
      <button class="btn btn-sm" :disabled="page >= pageCount" @click="page++; load()">下一页</button>
    </div>

    <div v-if="payTargets.length" class="modal-mask" @click.self="closePay">
      <div class="modal">
        <h3>{{ payTargets.length > 1 ? `合并付款（${payTargets.length} 笔）` : `付款登记 — ${payTargets[0].app_no}` }}</h3>
        <div v-if="payTargets.length > 1" class="batch-list">
          {{ payTargets.map(a => a.app_no).join('、') }}
        </div>
        <div class="form-row"><label>付款合计（元）</label><input :value="payTotal.toFixed(2)" readonly /></div>
        <div class="form-row"><label>付款方式</label>
          <select v-model="pay.method"><option>银行转账</option><option>对公转账</option><option>电汇</option><option>其他</option></select>
        </div>
        <div v-if="!isBranchPage" class="form-row"><label>交易流水号 <span class="req">*</span></label>
          <input v-model="pay.transaction_no" maxlength="100" placeholder="同一个流水号只能用于一次单笔或合并付款" />
        </div>
        <div class="form-row"><label>付款时间</label><input v-model="pay.paid_at" type="datetime-local" /></div>
        <div class="form-row"><label>{{ isBranchPage ? "付款意见（选填，将显示在审批进度）" : "备注" }}</label><input v-model="pay.remark" maxlength="500" /></div>
        <p class="muted">{{ isBranchPage ? "分公司备用金付款无需交易流水号，确认后进入本人待归档。" : "确认后进入财务待归档；流水号重复时整批不会付款。" }}</p>
        <div class="flex mt">
          <button class="btn" @click="closePay">取消</button>
          <button class="btn btn-primary" :disabled="paying" @click="submitPay">{{ paying ? '处理中…' : '确认付款' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, inject, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { store, fmtMoney, fmtTime } from '../store';

const toast = inject('toast');
const route = useRoute();
const isCashierPage = computed(() => route.path === '/cashier');
const isBranchPage = computed(() => route.path === '/branch-finance');
const isCashier = computed(() => (isCashierPage.value && store.hasRole('cashier')) || isBranchPage.value);
const isFinance = computed(() => (!isCashierPage.value && store.hasRole('finance')) || isBranchPage.value);
const workspace = computed(() => isBranchPage.value ? 'branch' : '');
const tabs = computed(() => {
  const t = [];
  if (isBranchPage.value) {
    t.push({ key: 'finance_review', label: '待审核' }, { key: 'approved', label: '待付款' },
      { key: 'paid', label: '已付款（待归档）' }, { key: 'archived', label: '已归档' });
    return t;
  }
  if (isCashier.value) t.push({ key: 'finance_review', label: '待出纳审核' }, { key: 'approved', label: '待付款' });
  if (isFinance.value) t.push({ key: 'paid', label: '已付款（待归档）' });
  t.push({ key: 'archived', label: '已归档' });
  return t;
});
const tab = ref((isCashier.value || isBranchPage.value) ? 'finance_review' : 'paid');
const list = ref([]);
const selected = ref([]);
const counts = ref({});
const payTargets = ref([]);
const pay = ref({});
const paying = ref(false);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const search = ref({ dateFrom: '', dateTo: '', title: '', applicant: '' });

const selectedApps = computed(() => list.value.filter(a => selected.value.includes(a.id)));
const allSelected = computed(() => list.value.length > 0 && selected.value.length === list.value.length);
const payTotal = computed(() => Math.round(payTargets.value.reduce((s, a) => s + Number(a.amount || 0), 0) * 100) / 100);
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));

async function load() {
  const params = new URLSearchParams({ status: tab.value });
  if (workspace.value) params.set('workspace', workspace.value);
  if (tab.value === 'archived') {
    params.set('page', String(page.value));
    params.set('pageSize', String(pageSize.value));
    if (search.value.dateFrom) params.set('dateFrom', search.value.dateFrom);
    if (search.value.dateTo) params.set('dateTo', search.value.dateTo);
    if (search.value.title.trim()) params.set('title', search.value.title.trim());
    if (search.value.applicant.trim()) params.set('applicant', search.value.applicant.trim());
  }
  const [queue, todoCounts] = await Promise.all([
    api.get(`/finance/queue?${params}`), api.get(`/finance/counts${workspace.value ? '?workspace=branch' : ''}`)
  ]);
  list.value = queue.list; counts.value = todoCounts; selected.value = [];
  total.value = Number(queue.total || queue.list.length || 0);
  window.dispatchEvent(new Event('finance-todo-refresh'));
}
function switchTab(key) {
  tab.value = key;
  page.value = 1;
  load();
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
  pageSize.value = 20;
  page.value = 1;
  load();
}
function toggleAll(e) { selected.value = e.target.checked ? list.value.map(a => a.id) : []; }

async function review(a, action) {
  let comment = '';
  if (action === 'reject') {
    comment = prompt(`驳回「${a.app_no}」，请填写原因（必填）：`) || '';
    if (!comment.trim()) return;
  } else comment = prompt('出纳审核意见（可选）：') || '';
  try {
    await api.post(`/finance/${a.id}/review`, { action, comment, workspace: workspace.value });
    toast('已处理'); load();
  } catch (e) { toast(e.message, 'err'); }
}
function currentLocalDateTime() {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}
function openPay(apps) {
  payTargets.value = apps;
  pay.value = { method: isBranchPage.value ? '备用金付款' : '银行转账', transaction_no: '', remark: '', paid_at: currentLocalDateTime() };
}
function closePay() { if (!paying.value) payTargets.value = []; }
async function submitPay() {
  if (!isBranchPage.value && !pay.value.transaction_no?.trim()) { toast('请填写交易流水号', 'err'); return; }
  paying.value = true;
  try {
    const body = { ...pay.value, workspace: workspace.value, application_ids: payTargets.value.map(a => a.id) };
    const r = await (isBranchPage.value
      ? api.post(`/finance/${payTargets.value[0].id}/pay`, body)
      : api.post('/finance/batch-pay', body));
    toast(`付款成功：${r.count} 笔，合计 ${fmtMoney(r.total)}`);
    payTargets.value = []; load();
  } catch (e) { toast(e.message, 'err'); }
  finally { paying.value = false; }
}
async function archive(a) {
  if (!confirm(`确认归档「${a.app_no}」？归档后不可再变更。`)) return;
  try { await api.post(`/finance/${a.id}/archive`, { workspace: workspace.value }); toast('已归档'); load(); }
  catch (e) { toast(e.message, 'err'); }
}
onMounted(load);
watch(() => route.path, () => {
  payTargets.value = [];
  tab.value = (isCashierPage.value || isBranchPage.value) ? 'finance_review' : 'paid';
  page.value = 1;
  load();
});
</script>

<style scoped>
.toolbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.archive-search { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.archive-search input { width: auto; min-width: 128px; padding: 7px 9px; }
.archive-search input[placeholder] { width: 150px; }
.tab-btn { position: relative; }
.tab-badge { position: absolute; top: -8px; right: -8px; min-width: 19px; height: 19px; padding: 0 5px;
  border-radius: 999px; background: #e5484d; color: #fff; font-size: 11px; font-weight: 700;
  line-height: 19px; text-align: center; box-shadow: 0 0 0 2px #fff; }
.batch-list { background: #f5f7fa; border-radius: 6px; padding: 10px; margin-bottom: 12px; line-height: 1.7; }
.pagination { display: flex; align-items: center; justify-content: flex-end; gap: 10px; flex-wrap: wrap; }
.pagination select { width: auto; padding: 6px 8px; }
input[type="checkbox"] { width: auto; }
@media (max-width: 900px) {
  .toolbar, .archive-search { flex-direction: column; align-items: stretch; }
  .archive-search input { width: 100%; }
}
</style>
