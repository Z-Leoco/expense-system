<template>
  <div>
    <div class="card">
      <div class="flex-between mb">
        <div class="flex">
          <button class="btn" :class="{ 'btn-primary': tab === 'pending' }" @click="switchTab('pending')">待我审批</button>
          <button class="btn" :class="{ 'btn-primary': tab === 'done' }" @click="switchTab('done')">我已办理</button>
        </div>
        <div v-if="tab === 'done'" class="done-search">
          <input v-model="search.date" type="date" title="我的处理日期（年月日）" @keyup.enter="applySearch" />
          <input v-model="search.title" placeholder="标题模糊匹配" @keyup.enter="applySearch" />
          <input v-model="search.applicant" placeholder="申请人姓名或账号" @keyup.enter="applySearch" />
          <button class="btn btn-sm btn-primary" @click="applySearch">搜索</button>
          <button class="btn btn-sm" @click="resetSearch">重置</button>
        </div>
      </div>

      <div class="table-wrap" v-if="tab === 'pending'">
        <table class="list-table">
          <thead><tr><th class="col-no">单号</th><th class="col-type mobile-hide">类型</th><th class="col-title">标题</th><th class="col-person mobile-hide">申请人</th><th class="col-dept mobile-hide">部门</th><th class="col-amount">金额</th><th class="col-status mobile-hide">当前环节</th><th class="col-time mobile-hide">提交时间</th><th class="col-action">操作</th></tr></thead>
          <tbody>
            <tr v-for="a in list" :key="a.step_id">
              <td class="col-no" :title="a.app_no">{{ a.app_no }}</td>
              <td class="col-type mobile-hide"><span class="tag" :class="a.type === 'expense' ? 'tag-purple' : 'tag-blue'">{{ a.type === 'expense' ? '报销' : '付款' }}</span></td>
              <td class="col-title"><a class="ellipsis" :title="a.title" href="javascript:;" @click="$router.push(`/apply/${a.id}`)">{{ a.title }}</a></td>
              <td class="col-person mobile-hide" :title="a.applicant_name">{{ a.applicant_name }}</td>
              <td class="col-dept mobile-hide" :title="a.department_name || '-'">{{ a.department_name || '-' }}</td>
              <td class="col-amount" :title="fmtMoney(a.amount)">{{ fmtMoney(a.amount) }}</td>
              <td class="col-status mobile-hide" :title="a.step_name">{{ a.step_name }}</td>
              <td class="col-time mobile-hide" :title="fmtTime(a.submitted_at)">{{ fmtTime(a.submitted_at) }}</td>
              <td class="col-action action-cell">
                <button class="btn btn-sm btn-primary" @click="act(a, 'approve')">通过</button>
                <button class="btn btn-sm btn-danger" @click="act(a, 'reject')">驳回</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="!list.length" class="empty">暂无待审批事项</div>
      </div>

      <div class="table-wrap" v-else>
        <table class="list-table">
          <thead><tr><th class="col-no">单号</th><th class="col-title">标题</th><th class="col-person mobile-hide">申请人</th><th class="col-status mobile-hide">环节</th><th class="col-status">我的处理</th><th class="col-detail mobile-hide">意见</th><th class="col-time mobile-hide">处理时间</th><th class="col-status">当前状态</th></tr></thead>
          <tbody>
            <tr v-for="a in list" :key="a.step_id">
              <td class="col-no"><a href="javascript:;" :title="a.app_no" @click="$router.push(`/apply/${a.id}`)">{{ a.app_no }}</a></td>
              <td class="col-title"><span class="ellipsis" :title="a.title">{{ a.title }}</span></td><td class="col-person mobile-hide" :title="a.applicant_name">{{ a.applicant_name }}</td><td class="col-status mobile-hide" :title="a.step_name">{{ a.step_name }}</td>
              <td class="col-status"><span class="tag" :class="a.step_status === 'approved' ? 'tag-green' : 'tag-red'">{{ a.step_status === 'approved' ? '已通过' : '已驳回' }}</span></td>
              <td class="col-detail mobile-hide"><span class="ellipsis" :title="a.comment || '-'">{{ a.comment || '-' }}</span></td>
              <td class="col-time mobile-hide" :title="fmtTime(a.acted_at)">{{ fmtTime(a.acted_at) }}</td>
              <td class="col-status" :title="STATUS[a.status]?.label"><span class="tag" :class="STATUS[a.status]?.cls">{{ STATUS[a.status]?.label }}</span></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!list.length" class="empty">暂无办理记录</div>
      </div>
      <Pagination :total="total" :page="page" :page-size="pageSize" :options="[20, 50, 100]" @change="changePage" />
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, inject } from 'vue';
import { api } from '../api';
import { STATUS, fmtMoney, fmtTime } from '../store';
import Pagination from '../components/Pagination.vue';

const toast = inject('toast');
const tab = ref('pending');
const list = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const search = ref({ date: '', title: '', applicant: '' });

async function load() {
  const params = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize.value) });
  if (tab.value === 'done') {
    if (search.value.date) params.set('date', search.value.date);
    if (search.value.title.trim()) params.set('title', search.value.title.trim());
    if (search.value.applicant.trim()) params.set('applicant', search.value.applicant.trim());
  }
  const r = await api.get(`/approvals/${tab.value}?${params}`);
  list.value = r.list;
  total.value = Number(r.total ?? r.list.length);
  if (!list.value.length && total.value > 0 && page.value > 1) {
    page.value -= 1;
    await load();
  }
}
function switchTab(value) { tab.value = value; page.value = 1; load(); }
function applySearch() { page.value = 1; load(); }
function resetSearch() {
  search.value = { date: '', title: '', applicant: '' };
  page.value = 1;
  load();
}
function changePage({ page: p, pageSize: size }) {
  page.value = p;
  pageSize.value = size;
  load();
}

async function act(a, action) {
  let comment = '';
  if (action === 'reject') {
    comment = prompt(`驳回「${a.app_no}」，请填写驳回原因（必填）：`) || '';
    if (!comment.trim()) return;
  } else if (!confirm(`确认通过「${a.app_no}」（${fmtMoney(a.amount)}）？`)) return;
  try {
    await api.post(`/approvals/${a.id}/act`, { action, comment });
    toast(action === 'approve' ? '已通过' : '已驳回');
    window.dispatchEvent(new Event('approval-todo-refresh'));
    load();
  } catch (e) { toast(e.message, 'err'); }
}

onMounted(load);
</script>

<style scoped>
.done-search { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.done-search input { width: auto; min-width: 130px; padding: 7px 9px; }
.done-search input[placeholder] { width: 150px; }
@media (max-width: 900px) {
  .done-search { justify-content: flex-start; }
  .done-search input, .done-search input[placeholder] { width: 100%; }
}
</style>
