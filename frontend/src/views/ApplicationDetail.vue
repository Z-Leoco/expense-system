<template>
  <div v-if="app">
    <div class="card">
      <div class="flex-between mb">
        <h3 style="margin:0">
          <span class="tag" :class="app.type === 'expense' ? 'tag-purple' : 'tag-blue'" style="margin-right:8px">{{ app.type === 'expense' ? '报销申请' : '付款申请' }}</span>
          {{ app.app_no }} · {{ app.title }}
          <span v-if="app.is_hr" class="tag tag-orange">人力费用</span>
          <span v-if="app.finance_scope==='branch'" class="tag tag-purple">分公司财务流程</span>
        </h3>
        <span class="tag" :class="STATUS[app.status]?.cls">{{ STATUS[app.status]?.label }}</span>
      </div>
      <div class="grid grid-2">
        <div class="muted">提交账号：{{ app.applicant_name }}（{{ app.department_name || '未分配部门' }}）</div>
        <div class="muted">
          金额：<strong style="color:var(--text)">{{ fmtMoney(app.amount) }}</strong>
          <span class="invoice-total">
            发票金额：<strong style="color:var(--text)">{{ fmtMoney(app.invoice_amount_total || 0) }}</strong>
            <span class="muted">（OCR 合计）</span>
          </span>
        </div>
        <template v-if="app.type === 'expense'">
          <div class="muted">报销人：{{ app.declared_applicant || '-' }}</div>
          <div class="muted">所属部门：{{ app.declared_department || '-' }}</div>
          <div class="muted">报销时间：{{ app.expense_date ? String(app.expense_date).slice(0,10) : '-' }}</div>
        </template>
        <template v-else>
          <div class="muted">收款单位：{{ app.payee_name }}</div>
          <div class="muted">收款账号：{{ app.payee_account || '-' }}</div>
          <div class="muted">开户行：{{ app.payee_bank || '-' }}</div>
        </template>
        <div class="muted">提交时间：{{ fmtTime(app.submitted_at) }}</div>
        <div class="muted" v-if="app.finance_comment">出纳意见：{{ app.finance_comment }}</div>
      </div>
      <p class="mt" v-if="app.reason">事由：{{ app.reason }}</p>
      <p class="mt" v-if="sourceFile">
        报销源表：<a href="#" @click.prevent="openAttachment(sourceFile, true)">📥 {{ sourceFile.original_name }}</a>
        <span class="muted">（申请人/审批人/财务/管理员均可下载）</span>
      </p>
      <p class="mt" v-if="canDownloadPackage">
        <a class="btn btn-sm" href="#" @click.prevent="openZip">🗂️ 一键打包下载发票/报销单</a>
      </p>
    </div>

    <div class="card" v-if="app.type === 'expense' && sheetList.length">
      <div class="flex-between mb">
        <h3 style="margin:0">随单费用报销单</h3>
        <span class="muted">随申请一同提交和审批</span>
      </div>
      <div class="flex-between mb no-print" v-if="sheetList.length > 1">
        <button type="button" class="btn btn-sm" :disabled="sheetCur <= 0" @click="sheetCur--">← 上一张</button>
        <span class="muted">共 {{ sheetList.length }} 张 · 当前第 {{ sheetCur + 1 }} 张</span>
        <button type="button" class="btn btn-sm" :disabled="sheetCur >= sheetList.length - 1" @click="sheetCur++">下一张 →</button>
      </div>
      <ExpenseSheet :model-value="currentSheet" readonly :actions="store.hasRole('finance','branch_finance')"
                    :file-name="`费用报销单-${app.app_no}${sheetList.length > 1 ? '-' + (sheetCur + 1) : ''}`" />
      <p v-if="!store.hasRole('finance','branch_finance')" class="muted mt">仅财务人员可下载图片或打印 A4。</p>
    </div>

    <div class="card" v-if="app.type === 'payment' && sheet?.data">
      <div class="flex-between mb">
        <h3 style="margin:0">付款申请书</h3>
        <span class="muted">随申请一同提交和审批</span>
      </div>
      <PaymentSheet :model-value="sheet.data" readonly :actions="store.hasRole('finance','branch_finance')"
                    :file-name="`付款申请书-${app.app_no}`" />
      <p v-if="!store.hasRole('finance','branch_finance')" class="muted mt">仅财务人员可下载图片或打印 A4。</p>
    </div>

    <!-- 报销明细 -->
    <div class="card" v-if="app.type === 'expense' && items.length">
      <h3>报销明细（{{ items.length }} 行）</h3>
      <div class="table-wrap">
        <table class="list-table">
          <thead><tr><th class="col-num">序号</th><th class="col-date">业务发生时间</th><th class="col-title">事由</th><th class="col-num">数量</th><th class="col-num">单位</th><th class="col-amount">单价</th><th class="col-amount">金额</th><th class="col-amount">有发票金额</th><th class="col-amount">无发票金额</th><th class="col-detail">备注</th><th class="col-detail">发票</th><th class="col-detail">凭证</th></tr></thead>
          <tbody>
            <tr v-for="it in items" :key="it.id">
              <td class="col-num">{{ it.seq }}</td>
              <td class="col-date">{{ it.biz_date ? String(it.biz_date).slice(0,10) : '-' }}</td>
              <td class="col-title"><span class="ellipsis" :title="it.reason">{{ it.reason }}</span></td>
              <td class="col-num">{{ it.qty ?? '-' }}</td>
              <td class="col-num">{{ it.unit || '-' }}</td>
              <td class="col-amount" :title="fmtMoney(it.price)">{{ fmtMoney(it.price) }}</td>
              <td class="col-amount" :title="fmtMoney(it.amount)">{{ fmtMoney(it.amount) }}</td>
              <td class="col-amount" :title="fmtMoney(it.invoiced_amount)">{{ fmtMoney(it.invoiced_amount) }}</td>
              <td class="col-amount" :title="fmtMoney(it.uninvoiced_amount)">{{ fmtMoney(it.uninvoiced_amount) }}</td>
              <td class="col-detail"><span class="ellipsis" :title="it.remark || '-'">{{ it.remark || '-' }}</span></td>
              <td class="col-detail"><div v-for="f in it.invoice_files || []" :key="f.id"><a class="ellipsis" :title="f.original_name" href="#" @click.prevent="openInvoice(f.id)">📄 {{ f.original_name }}</a></div></td>
              <td class="col-detail"><div v-for="f in it.voucher_files || []" :key="f.id"><a class="ellipsis" :title="f.original_name" href="#" @click.prevent="openAttachment(f)">📎 {{ f.original_name }}</a></div></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 发票台账 -->
    <div class="card" v-if="invoices.length">
      <h3>发票附件（{{ invoices.length }}）</h3>
      <div class="table-wrap">
        <table class="list-table">
          <thead><tr><th class="col-no">发票号码</th><th class="col-date">开票日期</th><th class="col-payee">销售方</th><th class="col-amount">价税合计</th><th class="col-num">打印次数</th><th class="col-detail">追加理由</th><th class="col-title">文件</th><th v-if="canAppend" class="col-num"></th></tr></thead>
          <tbody>
            <tr v-for="inv in invoices" :key="inv.id">
              <td class="col-no" :title="inv.invoice_no || '-'">
                {{ inv.invoice_no || '-' }}
                <span v-if="inv.dup_flag" class="tag tag-red">重复</span>
                <span v-if="inv.added_after_submit" class="tag tag-orange">补充</span>
              </td>
              <td class="col-date">{{ inv.invoice_date ? String(inv.invoice_date).slice(0,10) : '-' }}</td>
              <td class="col-payee"><span class="ellipsis" :title="inv.seller || '-'">{{ inv.seller || '-' }}</span></td>
              <td class="col-amount" :title="fmtMoney(inv.amount)">{{ fmtMoney(inv.amount) }}</td>
              <td class="col-num">{{ inv.print_count }}</td>
              <td class="col-detail"><span class="ellipsis" :title="inv.append_reason || '-'">{{ inv.append_reason || '-' }}</span></td>
              <td class="col-title"><a class="ellipsis" :title="inv.original_name" href="#" @click.prevent="openInvoice(inv.id)">{{ inv.original_name }}</a></td>
              <td v-if="canAppend">
                <button v-if="app.applicant_id === store.user.id && ['draft','rejected','cancelled'].includes(app.status)"
                        class="btn btn-sm btn-danger" @click="removeInvoice(inv)">删除</button>
                <span v-else class="muted">已冻结</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 付款申请其他附件：不 OCR，与发票并列展示，审批链可查看/下载 -->
    <div class="card" v-if="app.type === 'payment' && otherAttachments.length">
      <h3>其他附件（{{ otherAttachments.length }}）</h3>
      <div class="table-wrap">
        <table class="list-table">
          <thead><tr><th class="col-title">文件名</th><th class="col-method">大小</th><th class="col-time">上传时间</th><th class="col-action">操作</th></tr></thead>
          <tbody>
            <tr v-for="att in otherAttachments" :key="att.id">
              <td class="col-title"><span class="ellipsis" :title="att.original_name">{{ att.original_name }}</span></td>
              <td class="col-method" :title="fmtSize(att.file_size)">{{ fmtSize(att.file_size) }}</td>
              <td class="col-time" :title="fmtTime(att.created_at)">{{ fmtTime(att.created_at) }}</td>
              <td class="col-action action-cell"><a href="#" @click.prevent="openAttachment(att, true)">查看/下载</a></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 待财务复核的追加发票 -->
    <div class="card" v-if="supplements.length">
      <h3>追加发票申请（待财务复核）</h3>
      <div class="table-wrap">
        <table class="list-table">
          <thead><tr><th class="col-no">发票号码</th><th class="col-amount">金额</th><th class="col-title">文件</th><th class="col-detail">追加理由</th><th class="col-time">申请时间</th><th class="col-status">状态</th></tr></thead>
          <tbody>
            <tr v-for="inv in supplements" :key="inv.id">
              <td class="col-no" :title="inv.invoice_no || '-'">{{ inv.invoice_no || '-' }}</td>
              <td class="col-amount" :title="fmtMoney(inv.amount)">{{ fmtMoney(inv.amount) }}</td>
              <td class="col-title"><a class="ellipsis" :title="inv.original_name" href="#" @click.prevent="openInvoice(inv.id)">{{ inv.original_name }}</a></td>
              <td class="col-detail"><span class="ellipsis" :title="inv.append_reason">{{ inv.append_reason }}</span></td>
              <td class="col-time" :title="fmtTime(inv.append_requested_at)">{{ fmtTime(inv.append_requested_at) }}</td>
              <td class="col-status"><span class="tag tag-orange">待财务复核</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted mb">财务同意前，这些发票不会计入正式发票台账、发票金额合计或打包下载。</p>
    </div>

    <!-- 追加发票：批量 PDF 上传后先暂存，核对修改并点击提交后才冻结 -->
    <div class="card" v-if="canAppend && app.applicant_id === store.user.id" id="append">
      <h3>{{ app.status === 'archived' ? '补充发票（已归档）' : '追加发票' }}</h3>
      <p class="muted mb">
        上传后仅暂存，不会立即冻结或进入正式台账。请核对 OCR 信息并填写每张发票的追加理由，再点击“提交发票”。
        {{ ['approved', 'paid', 'archived'].includes(app.status) ? '提交后由财务复核，同意后正式加入本申请。' : '提交后随当前审批流程处理。' }}
      </p>
      <div class="flex mb">
        <label class="btn btn-sm btn-primary">
          {{ uploading ? '识别中...' : '📎 上传发票（仅 PDF，可多选）' }}
          <input type="file" hidden multiple accept=".pdf,application/pdf" :disabled="uploading || submittingAppend" @change="appendInvoice" />
        </label>
        <button class="btn btn-sm btn-primary" :disabled="!stagedInvoices.length || uploading || submittingAppend" @click="submitStagedInvoices">
          {{ submittingAppend ? '提交中...' : '提交发票' }}
        </button>
      </div>
      <p class="muted mb">单次最多 20 个 PDF；带 * 字段均为必填，重复发票号码会在正式提交时拦截。税额已包含在价税合计中，无需单独填写。</p>

      <div v-for="inv in stagedInvoices" :key="inv.id" class="append-invoice">
        <div class="flex-between">
          <div><a href="#" @click.prevent="openInvoice(inv.id)">{{ inv.original_name }}</a> <span class="tag tag-orange">暂存</span></div>
          <button class="btn btn-sm btn-danger" :disabled="submittingAppend" @click="removeInvoice(inv)">删除</button>
        </div>
        <div class="grid grid-3 mt">
          <div class="form-row"><label>发票号码 <span class="req">*</span></label><input v-model="inv.invoice_no" maxlength="40" @change="saveStaged(inv)" /></div>
          <div class="form-row"><label>开票日期 <span class="req">*</span></label><input v-model="inv.invoice_date" type="date" @change="saveStaged(inv)" /></div>
          <div class="form-row"><label>价税合计 <span class="req">*</span></label><input v-model="inv.amount" type="number" min="0" step="0.01" @change="saveStaged(inv)" /></div>
          <div class="form-row"><label>销售方 <span class="req">*</span></label><input v-model="inv.seller" @change="saveStaged(inv)" /></div>
          <div class="form-row"><label>购买方 <span class="req">*</span></label><input v-model="inv.buyer" @change="saveStaged(inv)" /></div>
          <div class="form-row">
            <label>识别可信度</label>
            <div class="conf-badge" :class="'conf-' + (inv.ocr_confidence || 'manual')">{{ confidenceText(inv.ocr_confidence) }}</div>
          </div>
        </div>
        <div class="form-row">
          <label>追加理由 <span class="req">*</span></label>
          <textarea v-model="inv.append_reason" rows="2" maxlength="500" @change="saveStaged(inv)"
                    placeholder="例如：报销时遗漏、后补收到电子发票等"></textarea>
        </div>
      </div>
      <div v-if="app.type === 'expense' && stagedInvoices.length" class="append-sheet">
        <h3>追加发票费用报销单 <span class="req">*</span></h3>
        <p class="muted mb">本批追加发票须随单填写一张费用报销单，说明发票金额用途；报销人、领款人必填，提交追加发票前需填完整。</p>
        <ExpenseSheet v-model="appendSheet" />
      </div>
      <div v-if="!stagedInvoices.length" class="empty">暂无待提交的暂存发票</div>
    </div>

    <div class="card">
      <h3>审批进度</h3>
      <div class="timeline">
        <div class="item done">
          <div><strong>{{ app.applicant_name }}</strong> 提交申请</div>
          <div class="muted">{{ fmtTime(app.submitted_at) }}</div>
        </div>
        <div v-for="s in steps" :key="s.id" class="item"
             :class="{ done: ['approved','skipped'].includes(s.status), reject: s.status === 'rejected',
                       current: s.status === 'pending' && s.step_order === app.current_step && ['approving','finance_review','approved','paid'].includes(app.status) }">
          <div>
            <strong>{{ s.step_name }}</strong>
            <span v-if="s.status === 'skipped'" class="muted"> — {{ skippedLabel(s) }}</span>
            <span v-else class="muted"> — {{ assigneeLabel(s) }}</span>
            <span v-if="s.original_approver_name && s.status !== 'skipped'" class="tag tag-orange">由 {{ s.original_approver_name }} 转交（自审跳过）</span>
          </div>
          <div class="muted">
            {{ stepLabel(s) }}<template v-if="s.acted_at"> · {{ fmtTime(s.acted_at) }}</template>
          </div>
          <div v-if="s.comment" class="muted">意见：{{ s.comment }}</div>
        </div>
        <div v-if="payment" class="payment-summary muted">
          实际付款：{{ fmtMoney(payment.amount) }} · {{ payment.method }} · {{ fmtTime(payment.paid_at) }} · 经办 {{ payment.operator_name }}
          <template v-if="payment.transaction_no"> · 流水号 {{ payment.transaction_no }}</template>
          <template v-if="payment.remark"> · 付款意见 {{ payment.remark }}</template>
        </div>
      </div>
    </div>

    <div class="flex">
      <button class="btn" @click="$router.back()">返回</button>
      <button v-if="['draft','rejected','cancelled'].includes(app.status) && app.applicant_id === store.user.id"
              class="btn btn-primary"
              @click="$router.push(app.type === 'expense' ? `/expense/${app.id}/edit` : `/apply/${app.id}/edit`)">编辑并重新提交</button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, inject } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { store, STATUS, ROLE_LABEL, fmtMoney, fmtTime } from '../store';
import ExpenseSheet from '../components/ExpenseSheet.vue';
import PaymentSheet from '../components/PaymentSheet.vue';
import { openFile } from '../fileLink';
import { blankSheet } from '../expenseSheet';

const route = useRoute();
const toast = inject('toast');
const app = ref(null);
const steps = ref([]);
const invoices = ref([]);
const items = ref([]);
const attachments = ref([]);
const payment = ref(null);
const supplements = ref([]);
const stagedInvoices = ref([]);
const sheet = ref(null);
const sheetCur = ref(0);
// 随单费用报销单统一按数组处理（多张轮播；历史单对象视为 1 张）
const sheetList = computed(() => { const d = sheet.value?.data; return d == null ? [] : (Array.isArray(d) ? d : [d]); });
const currentSheet = computed(() => sheetList.value[Math.min(sheetCur.value, sheetList.value.length - 1)]);
// 追加发票随单费用报销单（仅报销申请）
const appendSheet = ref(blankSheet());
const uploading = ref(false);
const submittingAppend = ref(false);

const canAppend = computed(() => app.value && ['approving', 'finance_review', 'approved', 'paid', 'archived'].includes(app.value.status));
const sourceFile = computed(() => attachments.value.find(a => a.kind === 'source'));
const otherAttachments = computed(() => attachments.value.filter(a => a.kind === 'other'));
const canDownloadPackage = computed(() => invoices.value.length > 0 || attachments.value.some(a => ['voucher','item'].includes(a.kind)) || sheetList.value.length > 0);
const openInvoice = (id) => openFile(`/api/files/invoice/${id}`);
const openAttachment = (a, download = false) => openFile(`/api/files/attachment/${a.id}`, download);
const openZip = () => openFile(`/api/files/application/${app.value?.id}/zip`);
const roleLabel = (r) => ROLE_LABEL[r] || r;
const skippedLabel = (s) => String(s.comment || '').includes('本人') ? '自审跳过，无需处理' : '审批人不可用，已跳过';
const assigneeLabel = (s) => {
  if (s.acted_by_name && s.status !== 'pending') return `处理人：${s.acted_by_name}`;
  if (s.approver_name) return s.approver_name;
  if (s.role_required) return `需「${roleLabel(s.role_required)}」处理`;
  return s.approver_id ? '审批人账号不可用' : '审批人未配置';
};
const stepLabel = (s) => ({ pending: '待处理', approved: '已通过', rejected: '已驳回', skipped: '已跳过' }[s.status] || s.status);
function fmtSize(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)}MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${n}B`;
}

async function load() {
  const r = await api.get(`/applications/${route.params.id}`);
  app.value = r.application;
  steps.value = r.steps;
  invoices.value = r.invoices || [];
  items.value = r.items || [];
  attachments.value = r.attachments || [];
  payment.value = r.payment;
  supplements.value = r.supplements || [];
  stagedInvoices.value = (r.stagedInvoices || []).map(i => ({
    ...i, invoice_date: i.invoice_date ? String(i.invoice_date).slice(0, 10) : ''
  }));
  sheet.value = r.sheet || null;
}

async function appendInvoice(e) {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  if (files.length > 20) { toast('一次最多上传 20 个 PDF 文件', 'err'); return; }
  if (files.some(f => !f.name.toLowerCase().endsWith('.pdf'))) {
    toast('追加发票仅支持 .pdf 文件，请重新选择', 'err');
    return;
  }
  uploading.value = true;
  try {
    const fd = new FormData();
    fd.append('application_id', app.value.id);
    files.forEach(f => fd.append('files', f));
    const r = await api.upload('/invoices/append-upload', fd);
    stagedInvoices.value = (r.list || []).map(i => ({
      ...i, invoice_date: i.invoice_date ? String(i.invoice_date).slice(0, 10) : ''
    }));
    toast(r.message || `已暂存 ${files.length} 个 PDF`);
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    uploading.value = false;
  }
}

function confidenceText(c) {
  return {
    high: '高 · 金额已交叉验证',
    medium: '中 · 请核对金额',
    low: '低 · 请补录信息',
    manual: '未识别 · 请人工填写'
  }[c] || '未识别 · 请人工填写';
}

async function saveStaged(inv) {
  try {
    const r = await api.put(`/invoices/${inv.id}`, inv);
    Object.assign(inv, r.invoice, {
      invoice_date: r.invoice.invoice_date ? String(r.invoice.invoice_date).slice(0, 10) : ''
    });
  } catch (err) { toast(err.message, 'err'); }
}

async function submitStagedInvoices() {
  // 与后端一致：所有可更正的关键字段均必填，提前在前端拦截并定位到具体发票
  const requiredFields = [
    ['invoice_no', '发票号码'], ['invoice_date', '开票日期'], ['amount', '价税合计'],
    ['seller', '销售方'], ['buyer', '购买方'], ['append_reason', '追加理由']
  ];
  for (const inv of stagedInvoices.value) {
    for (const [key, label] of requiredFields) {
      const v = inv[key];
      const empty = v === null || v === undefined || String(v).trim() === '' || (key === 'amount' && !(Number(v) > 0));
      if (empty) { toast(`请填写发票 ${inv.original_name} 的${label}`, 'err'); return; }
    }
  }
  if (app.value.type === 'expense') {
    const s = appendSheet.value;
    if (!String(s.dept || '').trim() || !s.rows.some(r => String(r.purpose || '').trim() && Number(r.amount) > 0)) {
      toast('追加发票需随单填写费用报销单：报销部门及至少一行用途和有效金额为必填', 'err'); return;
    }
    if (!String(s.sig.applicant || '').trim() || !String(s.sig.receiver || '').trim()) {
      toast('追加发票的费用报销单中“报销人”和“领款人”均为必填项', 'err'); return;
    }
  }
  if (!confirm(`确认提交 ${stagedInvoices.value.length} 张发票？提交后将冻结本批发票信息。`)) return;
  submittingAppend.value = true;
  try {
    const r = await api.post('/invoices/supplements/submit', {
      application_id: app.value.id,
      sheet: app.value.type === 'expense' ? appendSheet.value : undefined,
      invoices: stagedInvoices.value.map(i => ({
        id: i.id, invoice_no: i.invoice_no, invoice_date: i.invoice_date,
        seller: i.seller, buyer: i.buyer, amount: i.amount, tax_amount: i.tax_amount,
        append_reason: i.append_reason
      }))
    });
    toast(r.message || '发票已提交');
    appendSheet.value = blankSheet(); sheetCur.value = 0;
    await load();
    window.dispatchEvent(new Event('finance-todo-refresh'));
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    submittingAppend.value = false;
  }
}

async function removeInvoice(inv) {
  if (!confirm(`删除发票 ${inv.invoice_no || inv.original_name}？`)) return;
  try {
    await api.del(`/invoices/${inv.id}`);
    toast('已删除');
    load();
  } catch (e) { toast(e.message, 'err'); }
}

onMounted(load);
</script>

<style scoped>
.invoice-total { display: inline-block; margin-left: 24px; }
.append-invoice { border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 12px; }
.conf-badge { min-height: 38px; display: flex; align-items: center; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; font-size: 13px; }
.conf-high { color: var(--green); background: #f0fdf4; border-color: #bbf7d0; }
.conf-medium { color: var(--orange); background: #fff7ed; border-color: #fed7aa; }
.conf-low, .conf-manual { color: var(--red); background: #fef2f2; border-color: #fecaca; }
@media (max-width: 768px) {
  .invoice-total { display: block; margin-left: 0; margin-top: 6px; }
}
</style>
