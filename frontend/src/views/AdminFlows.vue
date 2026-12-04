<template>
  <div class="card">
    <div class="flex-between mb">
      <h3 style="margin:0">审批流程配置</h3>
      <button class="btn btn-primary btn-sm" @click="openEdit(null)">➕ 新增流程</button>
    </div>
    <p class="muted mb">普通审批、出纳审核、付款登记和财务归档均为可增删节点，按列表顺序执行。人力费用与普通流程分开匹配。</p>
    <p class="muted mb">先按申请人所属部门匹配，再按金额区间匹配；部门专属流程优先于通用流程。一条流程可绑定多个部门，同一部门可配置多条不重叠金额区间的流程。未绑定部门的流程作为通用兜底。</p>
    <div v-for="f in list" :key="f.id" class="flow-item">
      <div class="flex-between">
        <div>
          <strong>{{ f.name }}</strong>
          <span class="tag" :class="f.enabled ? 'tag-green' : 'tag-gray'" style="margin-left:8px">{{ f.enabled ? '启用' : '停用' }}</span>
          <span v-if="f.is_hr" class="tag tag-purple" style="margin-left:6px">人力费用流程</span>
          <div class="muted mt"><strong>适用部门：</strong>{{ f.departments?.length ? f.departments.map(d => d.name).join('、') : '通用兜底（未绑定部门）' }}</div>
          <div class="muted">金额区间：{{ f.min_amount }} ~ {{ f.max_amount ?? '不限' }} 元 · 兜底审批人：{{ f.fallback_approver_name || '-' }}</div>
          <div class="muted">
            <template v-for="(l, i) in f.levels" :key="l.id">
              <span v-if="i"> → </span>{{ l.name }}（{{ levelText(l) }}<template v-if="l.substitute_name">，替代人 {{ l.substitute_name }}</template>）
            </template>
          </div>
        </div>
        <div class="flex">
          <button class="btn btn-sm" @click="openEdit(f)">编辑</button>
          <button class="btn btn-sm btn-danger" @click="remove(f)">删除</button>
        </div>
      </div>
    </div>
    <div v-if="!list.length" class="empty">暂无流程</div>

    <div v-if="editing" class="modal-mask" @click.self="editing = null">
      <div class="modal">
        <h3>{{ editing.id ? '编辑流程' : '新增流程' }}</h3>
        <div class="grid grid-2">
          <div class="form-row"><label>流程名称 *</label><input v-model="editing.name" /></div>
          <div class="form-row"><label>兜底审批人</label>
            <select v-model="editing.fallback_approver_id">
              <option :value="null">未设置</option>
              <option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }}</option>
            </select></div>
          <div class="form-row"><label>金额下限（含）</label><input v-model="editing.min_amount" type="number" /></div>
          <div class="form-row"><label>金额上限（留空不限）</label><input v-model="editing.max_amount" type="number" /></div>
          <div class="form-row"><label><input type="checkbox" style="width:auto" v-model="editing.is_hr" /> 人力费用审批流程（默认否）</label></div>
        </div>
        <div class="form-row">
          <label>适用部门（可多选；不选则为通用兜底流程）</label>
          <div class="department-options">
            <label v-for="d in departments" :key="d.id">
              <input type="checkbox" style="width:auto" :value="d.id" v-model="editing.department_ids" /> {{ d.name }}
            </label>
          </div>
          <p class="muted">例如宝安、罗湖、新疆乌市可共用一条流程。同一部门的启用流程金额区间不能重叠。</p>
        </div>
        <div class="form-row" v-if="editing.id">
          <label><input type="checkbox" style="width:auto" v-model="editing.enabledBool" /> 启用</label>
        </div>

        <h4 class="mb">审批级别（按顺序逐级审批）</h4>
        <div v-for="(l, i) in editing.levels" :key="i" class="level-item">
          <div class="flex-between mb">
            <strong>第 {{ i + 1 }} 级</strong>
            <button class="btn btn-sm btn-danger" @click="editing.levels.splice(i, 1)">移除</button>
          </div>
          <div class="grid grid-2">
            <div class="form-row"><label>节点类型</label>
              <select v-model="l.node_type" @change="nodeTypeChanged(l)">
                <option value="approval">普通审批</option><option value="cashier_review">出纳/分公司财务审核</option>
                <option value="payment">付款登记</option><option value="archive">财务归档</option>
              </select></div>
            <div class="form-row"><label>级别名称</label><input v-model="l.name" placeholder="如：部门负责人审批" /></div>
            <div class="form-row"><label>审批人类型</label>
              <select v-model="l.approver_type">
                <option value="user">指定人员</option>
                <option value="role">指定角色（任一成员）</option>
                <option v-if="l.node_type === 'approval'" value="dept_manager">申请人部门负责人</option>
              </select></div>
            <div class="form-row" v-if="l.approver_type === 'user'"><label>审批人</label>
              <select v-model="l.approver_user_id">
                <option :value="null">请选择</option>
                <option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }}</option>
              </select></div>
            <div class="form-row" v-if="l.approver_type === 'role'"><label>所需角色</label>
              <select v-model="l.approver_role">
                <template v-if="l.node_type === 'approval'">
                  <option value="approver">审批人</option><option value="cashier">出纳</option>
                  <option value="finance">财务</option><option value="branch_finance">分公司财务</option>
                  <option value="admin">管理员</option>
                </template>
                <template v-else-if="l.node_type === 'archive'">
                  <option value="finance">财务</option><option value="branch_finance">分公司财务</option>
                </template>
                <template v-else>
                  <option value="cashier">出纳</option><option value="branch_finance">分公司财务</option>
                </template>
              </select></div>
            <div class="form-row"><label>替代审批人（自审跳过时）</label>
              <select v-model="l.substitute_user_id">
                <option :value="null">未设置（无可用替代人则跳过本级）</option>
                <option v-for="u in users" :key="u.id" :value="u.id">{{ u.name }}</option>
              </select></div>
          </div>
        </div>
        <button class="btn btn-sm" @click="addLevel('approval')">➕ 普通审批</button>
        <button class="btn btn-sm" @click="addLevel('cashier_review')">➕ 出纳/分公司审核</button>
        <button class="btn btn-sm" @click="addLevel('payment')">➕ 付款登记</button>
        <button class="btn btn-sm" @click="addLevel('archive')">➕ 财务归档</button>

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

const toast = inject('toast');
const list = ref([]);
const users = ref([]);
const departments = ref([]);
const editing = ref(null);

const levelText = (l) =>
  l.approver_type === 'user' ? l.approver_name || '未指定'
  : l.approver_type === 'role' ? `角色：${ROLE_LABEL[l.approver_role]}`
  : '申请人部门负责人';

async function load() {
  const [f, u, d] = await Promise.all([
    api.get('/admin/flows'), api.get('/admin/user-options'), api.get('/admin/departments')
  ]);
  list.value = f.list;
  users.value = u.list;
  departments.value = d.list;
}

function openEdit(f) {
  editing.value = f
    ? {
        id: f.id, name: f.name, min_amount: f.min_amount, max_amount: f.max_amount,
        is_hr: !!f.is_hr,
        fallback_approver_id: f.fallback_approver_id, enabledBool: !!f.enabled,
        department_ids: (f.departments || []).map(d => d.id),
        levels: f.levels.map(l => ({
          name: l.name, node_type: l.node_type || 'approval', approver_type: l.approver_type,
          approver_user_id: l.approver_user_id, approver_role: l.approver_role,
          substitute_user_id: l.substitute_user_id
        }))
      }
    : { name: '', min_amount: 0, max_amount: null, is_hr: false, fallback_approver_id: null, department_ids: [], levels: [newLevel()] };
}
function newLevel(type = 'approval') {
  const defaults = {
    approval: ['', 'dept_manager', 'approver'], cashier_review: ['出纳审核', 'role', 'cashier'],
    payment: ['出纳付款登记', 'role', 'cashier'], archive: ['财务归档', 'role', 'finance']
  }[type] || ['', 'dept_manager', 'approver'];
  return { name: defaults[0], node_type: type, approver_type: defaults[1], approver_user_id: null,
    approver_role: defaults[2], substitute_user_id: null };
}
function addLevel(type) { editing.value.levels.push(newLevel(type)); }
function nodeTypeChanged(level) {
  const defaults = newLevel(level.node_type);
  // 切换节点时同步切换合法岗位默认值，避免把“财务归档”角色残留到付款节点。
  level.approver_type = defaults.approver_type;
  level.approver_user_id = null;
  level.approver_role = defaults.approver_role;
}

async function save() {
  const e = editing.value;
  if (!e.levels.length) return toast('至少保留一级审批', 'err');
  const minAmount = Number(e.min_amount ?? 0);
  const maxAmount = e.max_amount === null || e.max_amount === undefined || e.max_amount === '' ? null : Number(e.max_amount);
  if (!Number.isFinite(minAmount) || minAmount < 0 || (maxAmount !== null && maxAmount < minAmount)) {
    return toast('金额区间无效：上限不能小于下限', 'err');
  }
  try {
    const body = { ...e, enabled: e.id ? e.enabledBool : true, min_amount: minAmount, max_amount: maxAmount };
    if (e.id) await api.put(`/admin/flows/${e.id}`, body);
    else await api.post('/admin/flows', body);
    toast('已保存');
    editing.value = null;
    load();
  } catch (err) { toast(err.message, 'err'); }
}

async function remove(f) {
  if (!confirm(`删除/停用流程「${f.name}」？`)) return;
  try {
    const r = await api.del(`/admin/flows/${f.id}`);
    toast(r.note || '已删除');
    load();
  } catch (e) { toast(e.message, 'err'); }
}

onMounted(load);
</script>

<style scoped>
.flow-item { border: 1px solid var(--border); border-radius: 10px; padding: 14px; margin-bottom: 12px; }
.level-item { border: 1px dashed var(--border); border-radius: 8px; padding: 12px; margin-bottom: 12px; }
.department-options { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 8px; max-height: 220px; overflow: auto; padding: 10px; border: 1px solid var(--border); border-radius: 8px; }
.department-options label { display: flex; align-items: center; gap: 6px; font-weight: 400; }
</style>
