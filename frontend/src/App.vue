<template>
  <Login v-if="isLoginPage" />
  <div v-else-if="store.user" class="layout">
    <aside class="sidebar">
      <div class="logo">付款报销系统<span class="logo-version">v{{ APP_VERSION }}</span></div>
      <nav>
        <template v-for="g in navGroups" :key="g.title">
          <div v-if="g.items.length" class="nav-group">{{ g.title }}</div>
          <a v-for="item in g.items" :key="item.to" href="javascript:;"
             :class="{ active: isActive(item.to) }" @click="go(item.to)">
            <span>{{ item.icon }}</span>{{ item.label }}
            <span v-if="badgeCount(item.to)" class="nav-badge">{{ badgeCount(item.to) > 99 ? '99+' : badgeCount(item.to) }}</span>
          </a>
        </template>
      </nav>
    </aside>
    <div class="main">
      <div class="topbar">
        <div class="flex">
          <strong>{{ pageTitle }}</strong>
        </div>
        <div class="flex">
          <span class="muted">{{ store.user?.name }}（{{ roleText }}）</span>
          <button class="btn btn-sm" @click="changePwd">改密码</button>
          <button class="btn btn-sm btn-danger" @click="logout">退出</button>
        </div>
      </div>
      <div class="content">
        <router-view />
      </div>
      <nav class="bottom-nav">
        <a v-for="item in mobileNav" :key="item.to" href="javascript:;"
           :class="{ active: isActive(item.to) }" @click="go(item.to)">
          <span class="ico">{{ item.icon }}</span>{{ item.label }}
          <span v-if="badgeCount(item.to)" class="mobile-badge">{{ badgeCount(item.to) > 99 ? '99+' : badgeCount(item.to) }}</span>
        </a>
      </nav>
    </div>
  </div>
  <div v-if="toast.show" class="toast" :class="toast.type">{{ toast.text }}</div>
</template>

<script setup>
import { computed, reactive, provide, onMounted, onUnmounted, watch, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { store, ROLE_LABEL } from './store';
import Login from './views/Login.vue';

// 2.1.1：追加发票暂存/多选 PDF、详情拆分展示、分页与搜索等修正
const APP_VERSION = '2.1.1';

const route = useRoute();
const router = useRouter();

const toast = reactive({ show: false, text: '', type: 'ok' });
let timer;
function showToast(text, type = 'ok') {
  toast.text = text; toast.type = type; toast.show = true;
  clearTimeout(timer);
  timer = setTimeout(() => (toast.show = false), 2600);
}
provide('toast', showToast);

const isLoginPage = computed(() => route.path === '/login');
const pageTitle = computed(() => {
  const map = {
    '/': '员工工作台', '/my': '我的申请', '/apply/new': '付款申请',
    '/expense/new': '报销申请',
    '/approvals': '待我审批', '/cashier': '出纳工作台', '/finance': '财务工作台', '/branch-finance': '分公司财务工作台', '/payments': '付款记录',
    '/invoices': '发票查重查询', '/backups': '备份与恢复',
    '/admin/users': '用户管理', '/admin/departments': '部门管理', '/admin/flows': '审批流程配置',
    '/admin/logs': '操作日志'
  };
  if (map[route.path]) return map[route.path];
  if (route.path.startsWith('/expense/')) return '报销申请';
  if (route.path.startsWith('/apply/')) return '申请详情';
  return '付款报销系统';
});
const roleText = computed(() => (store.user?.roles || []).map(r => ROLE_LABEL[r] || r).join(' / '));

const allNav = [
  { group: '通用', items: [
    { to: '/', label: '员工工作台', icon: '🏠' },
    { to: '/my', label: '我的申请', icon: '📄' },
    { to: '/apply/new', label: '付款申请', icon: '💸' },
    { to: '/expense/new', label: '报销申请', icon: '🧾' },
    { to: '/invoices', label: '发票查重', icon: '🔍' }
  ]},
  { group: '审批', roles: ['approver', 'cashier', 'finance', 'branch_finance', 'admin'], items: [
    { to: '/approvals', label: '待我审批', icon: '✅' }
  ]},
  { group: '出纳', roles: ['cashier'], items: [
    { to: '/cashier', label: '出纳工作台', icon: '💵' }
  ]},
  { group: '财务', roles: ['finance'], items: [
    { to: '/finance', label: '财务工作台', icon: '💼' }
  ]},
  { group: '分公司财务', roles: ['branch_finance'], items: [
    { to: '/branch-finance', label: '分公司财务工作台', icon: '🏦' }
  ]},
  { group: '业务记录', roles: ['cashier', 'finance'], items: [
    { to: '/payments', label: '付款记录', icon: '💰' }
  ]},
  { group: '系统管理', roles: ['admin'], items: [
    { to: '/admin/users', label: '用户管理', icon: '👥' },
    { to: '/admin/departments', label: '部门管理', icon: '🏢' },
    { to: '/admin/flows', label: '审批流程', icon: '🔀' },
    { to: '/backups', label: '备份与恢复', icon: '🗄️' },
    { to: '/admin/logs', label: '操作日志', icon: '📜' }
  ]}
];

const navGroups = computed(() =>
  allNav
    .filter(g => !g.roles || store.hasRole(...g.roles))
    .map(g => ({ ...g }))
);

const mobileNav = computed(() => {
  const items = [
    { to: '/', label: '工作台', icon: '🏠' },
    { to: '/my', label: '我的', icon: '📄' },
    { to: '/apply/new', label: '付款', icon: '💸' },
    { to: '/expense/new', label: '报销', icon: '🧾' }
  ];
  if (store.hasRole('approver', 'cashier', 'finance', 'branch_finance', 'admin')) items.push({ to: '/approvals', label: '审批', icon: '✅' });
  if (store.hasRole('cashier')) items.push({ to: '/cashier', label: '出纳', icon: '💵' });
  else if (store.hasRole('finance')) items.push({ to: '/finance', label: '财务', icon: '💼' });
  if (store.hasRole('branch_finance')) items.push({ to: '/branch-finance', label: '分公司财务', icon: '🏦' });
  // 兼任审批人与出纳时同时保留两个入口，避免开放审批后挤掉付款工作台
  const hasApproval = store.hasRole('approver', 'cashier', 'finance', 'branch_finance', 'admin');
  return items.slice(0, (hasApproval && store.hasRole('cashier') ? 6 : 5) + (store.hasRole('branch_finance') ? 1 : 0));
});

function isActive(to) {
  if (to === '/') return route.path === '/';
  return route.path === to || route.path.startsWith(to + '/');
}
function go(to) { router.push(to); }
function logout() { store.logout(); router.push('/login'); }

/* ================= 30 分钟无操作自动退出 ================= */
const IDLE_LIMIT = 30 * 60 * 1000;
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'];
let idleTimer = null;
let lastActivityWrite = 0;

function recordActivity() {
  if (!store.token) return;
  const now = Date.now();
  // mousemove 等事件可能连续触发，最多每 5 秒写入一次 localStorage
  if (now - lastActivityWrite < 5000) return;
  lastActivityWrite = now;
  store.touchActivity();
}

function checkIdle() {
  if (!store.token) return;
  // 直接读 localStorage，确保多个标签页共享同一套活动时间
  const last = Number(localStorage.getItem('lastActivity') || store.lastActivity || 0);
  if (!last) { store.touchActivity(); return; }
  if (Date.now() - last < IDLE_LIMIT) return;
  store.logout();
  router.replace({ path: '/login', query: { reason: 'timeout' } });
  showToast('您已超过 30 分钟未操作，账户已自动退出，请重新登录', 'err');
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') checkIdle();
}

watch(() => store.token, (token) => {
  if (token) {
    store.touchActivity();
    loadFinanceCounts();
    loadApprovalCount();
  } else {
    financeCounts.value = { finance_review: 0, approved: 0, paid: 0, total: 0 };
    approvalCount.value = 0;
  }
});

/* 出纳/财务与待审批红点 */
const financeCounts = ref({ finance_review: 0, approved: 0, paid: 0, total: 0 });
const approvalCount = ref(0);
const badgeCount = (to) => {
  if (to === '/approvals') return approvalCount.value;
  if (to === '/cashier') return financeCounts.value.finance_review + financeCounts.value.approved;
  if (to === '/finance') return financeCounts.value.paid;
  if (to === '/branch-finance') return financeCounts.value.finance_review + financeCounts.value.approved + financeCounts.value.paid;
  return 0;
};
let financeCountTimer = null;
async function loadFinanceCounts() {
  if (!store.token || !store.hasRole('cashier', 'finance', 'branch_finance')) return;
  try {
    const { api } = await import('./api');
    financeCounts.value = await api.get(`/finance/counts${store.hasRole('branch_finance') && !store.hasRole('cashier','finance') ? '?workspace=branch' : ''}`);
  } catch { /* 计数失败不影响页面使用，下轮自动重试 */ }
}
async function loadApprovalCount() {
  if (!store.token || !store.hasRole('approver', 'cashier', 'finance', 'branch_finance', 'admin')) { approvalCount.value = 0; return; }
  try {
    const { api } = await import('./api');
    approvalCount.value = Number((await api.get('/approvals/count')).count || 0);
  } catch { /* 下轮自动重试 */ }
}

onMounted(() => {
  ACTIVITY_EVENTS.forEach(e => window.addEventListener(e, recordActivity, { passive: true }));
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (store.token && !store.lastActivity) store.touchActivity();
  checkIdle();
  idleTimer = window.setInterval(checkIdle, 10000);
  loadFinanceCounts();
  loadApprovalCount();
  window.addEventListener('finance-todo-refresh', loadFinanceCounts);
  window.addEventListener('approval-todo-refresh', loadApprovalCount);
  financeCountTimer = window.setInterval(() => { loadFinanceCounts(); loadApprovalCount(); }, 60000);
});

onUnmounted(() => {
  ACTIVITY_EVENTS.forEach(e => window.removeEventListener(e, recordActivity));
  document.removeEventListener('visibilitychange', onVisibilityChange);
  if (idleTimer) window.clearInterval(idleTimer);
  window.removeEventListener('finance-todo-refresh', loadFinanceCounts);
  window.removeEventListener('approval-todo-refresh', loadApprovalCount);
  if (financeCountTimer) window.clearInterval(financeCountTimer);
});

async function changePwd() {
  const oldP = prompt('请输入原密码');
  if (!oldP) return;
  const newP = prompt('请输入新密码（至少 8 位）');
  if (!newP) return;
  try {
    const { api } = await import('./api');
    await api.post('/auth/change-password', { old_password: oldP, new_password: newP });
    // 后端已吊销全部旧会话，需用新密码重新登录
    showToast('密码修改成功，请使用新密码重新登录');
    store.logout();
    location.hash = '#/login';
  } catch (e) { showToast(e.message, 'err'); }
}
</script>

<style scoped>
.sidebar a { position: relative; }
.logo-version { font-size: 11px; font-weight: 400; opacity: .55; margin-left: 6px; letter-spacing: .5px; }
.nav-badge, .mobile-badge {
  position: absolute; min-width: 18px; height: 18px; padding: 0 5px;
  border-radius: 999px; background: #e5484d; color: #fff;
  font-size: 11px; font-weight: 700; line-height: 18px; text-align: center;
  box-shadow: 0 0 0 2px #fff;
}
.nav-badge { right: 10px; top: 50%; transform: translateY(-50%); box-shadow: 0 0 0 2px var(--sidebar-bg, #1e293b); }
.mobile-badge { right: 8px; top: 2px; }
</style>
