<template>
  <div>
    <div class="card">
      <div class="flex mb">
        <button class="btn" :class="{ 'btn-primary': tab === 'pending' }" @click="tab = 'pending'; load()">待我审批</button>
        <button class="btn" :class="{ 'btn-primary': tab === 'done' }" @click="tab = 'done'; load()">我已办理</button>
      </div>

      <div class="table-wrap" v-if="tab === 'pending'">
        <table>
          <thead><tr><th>单号</th><th>类型</th><th>标题</th><th>申请人</th><th>部门</th><th>金额</th><th>当前环节</th><th>提交时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="a in list" :key="a.step_id">
              <td>{{ a.app_no }}</td>
              <td><span class="tag" :class="a.type === 'expense' ? 'tag-purple' : 'tag-blue'">{{ a.type === 'expense' ? '报销' : '付款' }}</span></td>
              <td><a href="javascript:;" @click="$router.push(`/apply/${a.id}`)">{{ a.title }}</a></td>
              <td>{{ a.applicant_name }}</td>
              <td>{{ a.department_name || '-' }}</td>
              <td>{{ fmtMoney(a.amount) }}</td>
              <td>{{ a.step_name }}</td>
              <td>{{ fmtTime(a.submitted_at) }}</td>
              <td class="flex">
                <button class="btn btn-sm btn-primary" @click="act(a, 'approve')">通过</button>
                <button class="btn btn-sm btn-danger" @click="act(a, 'reject')">驳回</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="!list.length" class="empty">暂无待审批事项</div>
      </div>

      <div class="table-wrap" v-else>
        <table>
          <thead><tr><th>单号</th><th>标题</th><th>申请人</th><th>环节</th><th>我的处理</th><th>意见</th><th>处理时间</th><th>当前状态</th></tr></thead>
          <tbody>
            <tr v-for="a in list" :key="a.step_name + a.id">
              <td><a href="javascript:;" @click="$router.push(`/apply/${a.id}`)">{{ a.app_no }}</a></td>
              <td>{{ a.title }}</td><td>{{ a.applicant_name }}</td><td>{{ a.step_name }}</td>
              <td><span class="tag" :class="a.step_status === 'approved' ? 'tag-green' : 'tag-red'">{{ a.step_status === 'approved' ? '已通过' : '已驳回' }}</span></td>
              <td>{{ a.comment || '-' }}</td>
              <td>{{ fmtTime(a.acted_at) }}</td>
              <td><span class="tag" :class="STATUS[a.status]?.cls">{{ STATUS[a.status]?.label }}</span></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!list.length" class="empty">暂无办理记录</div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, inject } from 'vue';
import { api } from '../api';
import { STATUS, fmtMoney, fmtTime } from '../store';

const toast = inject('toast');
const tab = ref('pending');
const list = ref([]);

async function load() {
  const r = await api.get(`/approvals/${tab.value}`);
  list.value = r.list;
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
