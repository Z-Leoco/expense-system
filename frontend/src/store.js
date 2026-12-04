import { reactive } from 'vue';

export const store = reactive({
  user: JSON.parse(localStorage.getItem('user') || 'null'),
  token: localStorage.getItem('token') || '',
  lastActivity: Number(localStorage.getItem('lastActivity') || 0),

  hasRole(...roles) {
    if (!this.user) return false;
    return roles.some(r => this.user.roles.includes(r));
  },
  setAuth(token, user) {
    this.token = token;
    this.user = user;
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(user));
    this.touchActivity();
  },
  touchActivity() {
    this.lastActivity = Date.now();
    localStorage.setItem('lastActivity', String(this.lastActivity));
  },
  logout() {
    this.token = '';
    this.user = null;
    this.lastActivity = 0;
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('lastActivity');
  }
});

export const STATUS = {
  draft: { label: '草稿', cls: 'tag-gray' },
  approving: { label: '审批中', cls: 'tag-blue' },
  rejected: { label: '已驳回', cls: 'tag-red' },
  finance_review: { label: '待出纳审核', cls: 'tag-orange' },
  approved: { label: '待付款', cls: 'tag-purple' },
  paid: { label: '已付款', cls: 'tag-green' },
  archived: { label: '已归档', cls: 'tag-dark' },
  cancelled: { label: '已撤回', cls: 'tag-gray' }
};

export const ROLE_LABEL = {
  applicant: '申请人', approver: '审批人', cashier: '出纳', finance: '财务', branch_finance: '分公司财务', admin: '管理员'
};

export function fmtMoney(v) {
  if (v == null || v === '') return '-';
  return '¥' + Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2 });
}
export function fmtTime(v) {
  return v ? String(v).replace('T', ' ').slice(0, 16) : '-';
}
