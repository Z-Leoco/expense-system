<template>
  <div class="card">
    <div class="flex-between mb">
      <h3 style="margin:0">部门管理</h3>
      <button class="btn btn-primary btn-sm" @click="openEdit(null)">➕ 新增部门</button>
    </div>
    <div class="table-wrap">
      <table class="list-table">
        <thead><tr><th class="col-title">部门名称</th><th class="col-person mobile-hide">负责人（审批转交上级）</th><th class="col-num">人数</th><th class="col-action">操作</th></tr></thead>
        <tbody>
          <tr v-for="d in list" :key="d.id">
            <td class="col-title"><span class="ellipsis" :title="d.name">{{ d.name }}</span></td><td class="col-person mobile-hide" :title="d.manager_name || '-'">{{ d.manager_name || '-' }}</td><td class="col-num">{{ d.user_count }}</td>
            <td class="col-action action-cell">
              <button class="btn btn-sm" @click="openEdit(d)">编辑</button>
              <button class="btn btn-sm btn-danger" @click="remove(d)">删除</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <Pagination :total="total" :page="page" :page-size="pageSize" :options="[20, 50, 100]" @change="changePage" />

    <div v-if="editing" class="modal-mask" @click.self="editing = null">
      <div class="modal">
        <h3>{{ editing.id ? '编辑部门' : '新增部门' }}</h3>
        <div class="form-row"><label>部门名称 *</label><input v-model="editing.name" /></div>
        <div class="form-row"><label>部门负责人</label>
          <select v-model="editing.manager_id">
            <option :value="null">未设置</option>
            <option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }}（{{ u.username }}）</option>
          </select>
        </div>
        <div class="flex mt">
          <button class="btn" @click="editing = null">取消</button>
          <button class="btn btn-primary" @click="save">保存</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, inject } from 'vue';
import { api } from '../api';
import Pagination from '../components/Pagination.vue';

const toast = inject('toast');
const list = ref([]);
const users = ref([]);
const editing = ref(null);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);

async function load() {
  const params = new URLSearchParams({ paginate: '1', page: String(page.value), pageSize: String(pageSize.value) });
  const [d, u] = await Promise.all([api.get(`/admin/departments?${params}`), api.get('/admin/user-options')]);
  list.value = d.list;
  users.value = u.list;
  total.value = Number(d.total ?? d.list.length);
  if (!list.value.length && total.value > 0 && page.value > 1) {
    page.value -= 1;
    await load();
  }
}
function changePage({ page: p, pageSize: size }) {
  page.value = p;
  pageSize.value = size;
  load();
}
function openEdit(d) {
  editing.value = d ? { ...d } : { name: '', manager_id: null };
}
async function save() {
  try {
    if (editing.value.id) await api.put(`/admin/departments/${editing.value.id}`, editing.value);
    else await api.post('/admin/departments', editing.value);
    toast('已保存');
    editing.value = null;
    load();
  } catch (e) { toast(e.message, 'err'); }
}
async function remove(d) {
  if (!confirm(`删除部门「${d.name}」？`)) return;
  try {
    await api.del(`/admin/departments/${d.id}`);
    toast('已删除');
    load();
  } catch (e) { toast(e.message, 'err'); }
}
onMounted(load);
</script>
