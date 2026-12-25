<template>
  <div class="card">
    <div class="flex-between mb">
      <div class="flex">
        <select v-model="status" @change="load" style="width:auto">
          <option value="">全部状态</option>
          <option v-for="(v, k) in STATUS" :key="k" :value="k">{{ v.label }}</option>
        </select>
      </div>
      <div class="flex">
        <button class="btn btn-sm" @click="$router.push('/apply/new')">💸 付款申请</button>
        <button class="btn btn-primary btn-sm" @click="$router.push('/expense/new')">🧾 报销申请</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="list-table">
        <thead><tr><th class="col-no">单号</th><th class="col-type mobile-hide">类型</th><th class="col-title">标题</th><th class="col-amount">金额</th><th class="col-status mobile-hide">发票</th><th class="col-status mobile-hide">状态</th><th class="col-time mobile-hide">提交时间</th><th class="col-action">操作</th></tr></thead>
        <tbody>
          <tr v-for="a in list" :key="a.id">
            <td class="col-no" :title="a.app_no">{{ a.app_no }}</td>
            <td class="col-type mobile-hide"><span class="tag" :class="a.type === 'expense' ? 'tag-purple' : 'tag-blue'">{{ a.type === 'expense' ? '报销' : '付款' }}</span></td>
            <td class="col-title"><a class="ellipsis" :title="a.title" href="javascript:;" @click="$router.push(`/apply/${a.id}`)">{{ a.title }}</a></td>
            <td class="col-amount" :title="fmtMoney(a.amount)">{{ fmtMoney(a.amount) }}</td>
            <td class="col-status mobile-hide">
              {{ a.invoice_count }}
              <span v-if="a.dup_count" class="tag tag-red">重复{{ a.dup_count }}</span>
            </td>
            <td class="col-status mobile-hide" :title="STATUS[a.status]?.label"><span class="tag" :class="STATUS[a.status]?.cls">{{ STATUS[a.status]?.label }}</span></td>
            <td class="col-time mobile-hide" :title="fmtTime(a.submitted_at)">{{ fmtTime(a.submitted_at) }}</td>
            <td class="col-action action-cell">
              <button v-if="['draft','rejected','cancelled'].includes(a.status)" class="btn btn-sm"
                      @click="$router.push(a.type === 'expense' ? `/expense/${a.id}/edit` : `/apply/${a.id}/edit`)">编辑</button>
              <button v-if="['draft','cancelled'].includes(a.status)" class="btn btn-sm btn-danger" @click="remove(a)">删除</button>
              <button v-if="a.status === 'approving'" class="btn btn-sm btn-danger" @click="cancel(a)">撤回</button>
              <button v-if="['approving','finance_review','approved','paid','archived'].includes(a.status)"
                      class="btn btn-sm" @click="$router.push(`/apply/${a.id}#append`)">追加发票</button>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="!list.length" class="empty">暂无申请</div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, inject } from 'vue';
import { api } from '../api';
import { STATUS, fmtMoney, fmtTime } from '../store';

const toast = inject('toast');
const list = ref([]);
const status = ref('');

async function load() {
  const r = await api.get('/applications/mine' + (status.value ? `?status=${status.value}` : ''));
  list.value = r.list;
}
async function cancel(a) {
  if (!confirm(`确认撤回申请 ${a.app_no}？`)) return;
  try {
    await api.post(`/applications/${a.id}/cancel`);
    toast('已撤回');
    load();
  } catch (e) { toast(e.message, 'err'); }
}
async function remove(a) {
  const label = a.status === 'cancelled' ? '已撤回申请' : '草稿';
  if (!confirm(`确认删除${label} ${a.app_no}「${a.title}」？\n删除后不可恢复，已上传的附件将一并删除。`)) return;
  try {
    await api.del(`/applications/${a.id}`);
    toast(`${label}已删除`);
    load();
  } catch (e) { toast(e.message, 'err'); }
}
onMounted(load);
</script>
