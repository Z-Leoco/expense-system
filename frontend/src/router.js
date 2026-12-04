import { createRouter, createWebHashHistory } from 'vue-router';
import { store } from './store';

const routes = [
  { path: '/login', component: () => import('./views/Login.vue'), meta: { public: true } },
  { path: '/', component: () => import('./views/Dashboard.vue') },
  { path: '/my', component: () => import('./views/MyApplications.vue') },
  { path: '/apply/new', component: () => import('./views/ApplicationForm.vue') },
  { path: '/apply/:id', component: () => import('./views/ApplicationDetail.vue') },
  { path: '/apply/:id/edit', component: () => import('./views/ApplicationForm.vue') },
  { path: '/expense/new', component: () => import('./views/ExpenseForm.vue') },
  { path: '/expense/:id/edit', component: () => import('./views/ExpenseForm.vue') },
  { path: '/approvals', component: () => import('./views/Approvals.vue'), meta: { roles: ['approver', 'cashier', 'finance', 'branch_finance', 'admin'] } },
  { path: '/cashier', component: () => import('./views/Finance.vue'), meta: { roles: ['cashier'] } },
  { path: '/finance', component: () => import('./views/Finance.vue'), meta: { roles: ['finance'] } },
  { path: '/branch-finance', component: () => import('./views/Finance.vue'), meta: { roles: ['branch_finance'] } },
  { path: '/payments', component: () => import('./views/Payments.vue'), meta: { roles: ['cashier', 'finance'] } },
  { path: '/invoices', component: () => import('./views/InvoiceDedup.vue') },
  { path: '/backups', component: () => import('./views/Backups.vue'), meta: { roles: ['admin'] } },
  { path: '/admin/users', component: () => import('./views/AdminUsers.vue'), meta: { roles: ['admin'] } },
  { path: '/admin/departments', component: () => import('./views/AdminDepartments.vue'), meta: { roles: ['admin'] } },
  { path: '/admin/flows', component: () => import('./views/AdminFlows.vue'), meta: { roles: ['admin'] } },
  { path: '/admin/logs', component: () => import('./views/AdminLogs.vue'), meta: { roles: ['admin'] } },
  { path: '/:pathMatch(.*)*', redirect: '/' }
];

export const router = createRouter({ history: createWebHashHistory(), routes });

router.beforeEach((to) => {
  if (to.meta.public) return true;
  if (!store.token) return '/login';
  if (to.meta.roles && !store.hasRole(...to.meta.roles)) return '/';
  return true;
});
