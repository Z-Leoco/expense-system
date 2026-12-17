<template>
  <div class="card">
    <div class="flex-between mb">
      <h3 style="margin:0">用户管理</h3>
      <button class="btn btn-primary btn-sm" @click="openEdit(null)">➕ 新增用户</button>
    </div>
    <div class="table-wrap">
      <table class="list-table">
        <thead><tr><th class="col-person">用户名</th><th class="col-person">姓名</th><th class="col-dept mobile-hide">部门</th><th class="col-detail mobile-hide">角色</th><th class="col-status mobile-hide">状态</th><th class="col-action">操作</th></tr></thead>
        <tbody>
          <tr v-for="u in list" :key="u.id">
            <td class="col-person"><span class="ellipsis" :title="u.username">{{ u.username }}</span></td><td class="col-person"><span class="ellipsis" :title="u.name">{{ u.name }}</span></td><td class="col-dept mobile-hide" :title="u.department_name || '-'">{{ u.department_name || '-' }}</td>
            <td class="col-detail mobile-hide">
              <span v-for="r in u.roles" :key="r" class="tag tag-blue" style="margin-right:4px">{{ ROLE_LABEL[r] }}</span>
            </td>
            <td class="col-status mobile-hide"><span class="tag" :class="u.status ? 'tag-green' : 'tag-red'">{{ u.status ? '启用' : '停用' }}</span></td>
            <td class="col-action action-cell">
              <button class="btn btn-sm" @click="openEdit(u)">编辑</button>
              <button class="btn btn-sm btn-danger" @click="remove(u)">删除</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <Pagination :total="total" :page="page" :page-size="pageSize" :options="[20, 50, 100]" @change="changePage" />

    <div v-if="editing" class="modal-mask" @click.self="editing = null">
      <div class="modal">
        <h3>{{ editing.id ? '编辑用户' : '新增用户' }}</h3>
        <div class="grid grid-2">
          <div class="form-row"><label>用户名 <span class="req">*</span></label>
            <input v-model="editing.username" maxlength="50" placeholder="登录用户名" /></div>
          <div class="form-row"><label>姓名 <span class="req">*</span></label><input v-model="editing.name" /></div>
          <div class="form-row"><label>{{ editing.id ? '重置密码（留空不改）' : '初始密码 *' }}</label>
            <input v-model="editing.password" type="password" autocomplete="new-password" /></div>
          <div class="form-row"><label>部门</label>
            <select v-model="editing.department_id">
              <option :value="null">未分配</option>
              <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}</option>
            </select></div>
          <div class="form-row"><label>邮箱</label><input v-model="editing.email" /></div>
          <div class="form-row"><label>手机</label><input v-model="editing.phone" /></div>
        </div>
        <div class="form-row">
          <label>角色（可多选，审批人也可发起申请）</label>
          <div class="flex" style="flex-wrap:wrap">
            <label v-for="r in ROLES" :key="r" style="display:flex;align-items:center;gap:4px;font-weight:400">
              <input type="checkbox" style="width:auto" :value="r" v-model="editing.roles" /> {{ ROLE_LABEL[r] }}
            </label>
          </div>
        </div>
        <p v-if="editing.roles.includes('branch_finance')" class="muted">
          分公司财务必须分配所属部门：角色级资金节点仅显示该部门（所属分公司）的单据；跨部门处理需在审批流中明确指定人员。
        </p>
        <div class="form-row" v-if="editing.id">
          <label><input type="checkbox" style="width:auto" v-model="editing.statusBool" /> 启用该账号</label>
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
import { ROLE_LABEL } from '../store';
import Pagination from '../components/Pagination.vue';

const toast = inject('toast');
const ROLES = ['applicant', 'approver', 'cashier', 'finance', 'branch_finance', 'admin'];
const list = ref([]);
const departments = ref([]);
const editing = ref(null);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);

async function load() {
  const params = new URLSearchParams({ paginate: '1', page: String(page.value), pageSize: String(pageSize.value) });
  const [u, d] = await Promise.all([api.get(`/admin/users?${params}`), api.get('/admin/departments')]);
  list.value = u.list;
  departments.value = d.list;
  total.value = Number(u.total ?? u.list.length);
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

function openEdit(u) {
  editing.value = u
    ? { ...u, password: '', roles: [...u.roles], statusBool: !!u.status }
    : { username: '', name: '', password: '', email: '', phone: '', department_id: null, roles: ['applicant'] };
}

async function save() {
  const e = editing.value;
  try {
    if (e.id) {
      await api.put(`/admin/users/${e.id}`, { ...e, status: e.statusBool });
    } else {
      await api.post('/admin/users', e);
    }
    toast('已保存');
    editing.value = null;
    load();
  } catch (err) { toast(err.message, 'err'); }
}

async function remove(u) {
  if (!confirm(`确认删除用户「${u.name}（${u.username}）」？\n若该用户有历史业务数据，将自动改为停用。`)) return;
  try {
    const r = await api.del(`/admin/users/${u.id}`);
    toast(r.message || '已删除');
    load();
  } catch (err) { toast(err.message, 'err'); }
}

onMounted(load);
</script>
