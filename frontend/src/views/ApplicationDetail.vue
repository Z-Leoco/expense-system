<template>
  <div v-if="app">
    <div class="card">
      <div class="flex-between mb">
        <h3 style="margin:0">
          <span class="tag" :class="app.type === 'expense' ? 'tag-purple' : 'tag-blue'" style="margin-right:8px">{{ app.type === 'expense' ? '报销申请' : '付款申请' }}</span>
          {{ app.app_no }} · {{ app.title }}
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
          <div class="muted">收款账户：{{ app.payee_bank }} {{ app.payee_account }}</div>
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
        <span class="muted">发票与{{ app.type === 'expense' ? '费用报销单' : '付款申请书' }}分文件夹保存，发票保留原始上传文件名</span>
      </p>
    </div>

    <div class="card" v-if="app.type === 'expense' && sheet?.data">
      <div class="flex-between mb">
        <h3 style="margin:0">随单费用报销单</h3>
        <span class="muted">随申请一同提交和审批</span>
      </div>
      <ExpenseSheet :model-value="sheet.data" readonly :actions="store.hasRole('finance')"
                    :file-name="`费用报销单-${app.app_no}`" />
      <p v-if="!store.hasRole('finance')" class="muted mt">仅财务人员可下载图片或打印 A4。</p>
    </div>

    <div class="card" v-if="app.type === 'payment' && sheet?.data">
      <div class="flex-between mb">
        <h3 style="margin:0">付款申请书</h3>
        <span class="muted">随申请一同提交和审批</span>
      </div>
      <PaymentSheet :model-value="sheet.data" readonly :actions="store.hasRole('finance')"
                    :file-name="`付款申请书-${app.app_no}`" />
      <p v-if="!store.hasRole('finance')" class="muted mt">仅财务人员可下载图片或打印 A4。</p>
    </div>

    <!-- 报销明细 -->
    <div class="card" v-if="app.type === 'expense' && items.length">
      <h3>报销明细（{{ items.length }} 行）</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>序号</th><th>业务发生时间</th><th>事由</th><th>数量</th><th>单位</th><th>单价</th><th>金额</th><th>有发票金额</th><th>无发票金额</th><th>备注</th><th>发票/凭证</th></tr></thead>
          <tbody>
            <tr v-for="it in items" :key="it.id">
              <td>{{ it.seq }}</td>
              <td>{{ it.biz_date ? String(it.biz_date).slice(0,10) : '-' }}</td>
              <td style="white-space:normal;min-width:140px">{{ it.reason }}</td>
              <td>{{ it.qty ?? '-' }}</td>
              <td>{{ it.unit || '-' }}</td>
              <td>{{ fmtMoney(it.price) }}</td>
              <td>{{ fmtMoney(it.amount) }}</td>
              <td>{{ fmtMoney(it.invoiced_amount) }}</td>
              <td>{{ fmtMoney(it.uninvoiced_amount) }}</td>
              <td>{{ it.remark || '-' }}</td>
              <td>
                <template v-if="it.invoice_id">
                  <a href="#" @click.prevent="openInvoice(it.invoice_id)">发票 {{ it.invoice_no }}</a>
                  <span v-if="it.invoice_dup" class="tag tag-red">重复</span>
                </template>
                <a v-else-if="it.attachment_id" href="#" @click.prevent="openAttachment({id: it.attachment_id})">{{ it.attachment_name || '附件' }}</a>
                <span v-else class="muted">-</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 发票台账 -->
    <div class="card" v-if="invoices.length">
      <h3>发票附件（{{ invoices.length }}）</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>发票号码</th><th>开票日期</th><th>销售方</th><th>价税合计</th><th>打印次数</th><th>追加理由</th><th>文件</th><th v-if="canAppend"></th></tr></thead>
          <tbody>
            <tr v-for="inv in invoices" :key="inv.id">
              <td>
                {{ inv.invoice_no || '-' }}
                <span v-if="inv.dup_flag" class="tag tag-red">重复</span>
                <span v-if="inv.added_after_submit" class="tag tag-orange">补充</span>
              </td>
              <td>{{ inv.invoice_date ? String(inv.invoice_date).slice(0,10) : '-' }}</td>
              <td>{{ inv.seller || '-' }}</td>
              <td>{{ fmtMoney(inv.amount) }}</td>
              <td>{{ inv.print_count }}</td>
              <td style="white-space:normal;min-width:130px">{{ inv.append_reason || '-' }}</td>
              <td><a href="#" @click.prevent="openInvoice(inv.id)">{{ inv.original_name }}</a></td>
              <td v-if="canAppend">
                <button v-if="app.applicant_id === store.user.id && ['draft','rejected'].includes(app.status)"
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
        <table>
          <thead><tr><th>文件名</th><th>大小</th><th>上传时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="att in otherAttachments" :key="att.id">
              <td style="white-space:normal">{{ att.original_name }}</td>
              <td>{{ fmtSize(att.file_size) }}</td>
              <td>{{ fmtTime(att.created_at) }}</td>
              <td><a href="#" @click.prevent="openAttachment(att, true)">查看/下载</a></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted mb">其他附件不做 OCR、不参与发票查重；随申请单一同审批。</p>
    </div>

    <!-- 待财务复核的追加发票 -->
    <div class="card" v-if="supplements.length">
      <h3>追加发票申请（待财务复核）</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>发票号码</th><th>金额</th><th>文件</th><th>追加理由</th><th>申请时间</th><th>状态</th></tr></thead>
          <tbody>
            <tr v-for="inv in supplements" :key="inv.id">
              <td>{{ inv.invoice_no || '-' }}</td>
              <td>{{ fmtMoney(inv.amount) }}</td>
              <td><a href="#" @click.prevent="openInvoice(inv.id)">{{ inv.original_name }}</a></td>
              <td style="white-space:normal;min-width:160px">{{ inv.append_reason }}</td>
              <td>{{ fmtTime(inv.append_requested_at) }}</td>
              <td><span class="tag tag-orange">待财务复核</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted mb">财务同意前，这些发票不会计入正式发票台账、发票金额合计或打包下载。</p>
    </div>

    <!-- 追加发票（提交后 / 已归档补票） -->
    <div class="card" v-if="canAppend && app.applicant_id === store.user.id" id="append">
      <h3>{{ app.status === 'archived' ? '补充发票（已归档）' : '追加发票' }}</h3>
      <p class="muted mb">
        <template v-if="['approving', 'finance_review'].includes(app.status)">
          申请仍在审批流程中，追加的发票将随当前审批/财务流程一并审核，不进入单独的追加复核区。
        </template>
        <template v-else>
          本申请已完成审批{{ app.status === 'archived' ? '并归档' : '' }}。提交后由财务在「员工工作台 → 追加发票申请」复核：
          同意后正式加入本申请；驳回则删除该发票，您可重新上传。
        </template>
      </p>
      <div class="form-row">
        <label>追加理由 <span class="req">*</span></label>
        <textarea v-model="appendReason" rows="2" maxlength="500"
                  placeholder="请说明为什么需要追加这张发票，例如：报销时遗漏、后补收到电子发票等"></textarea>
      </div>
      <label class="btn btn-sm btn-primary">
        {{ uploading ? '识别中...' : (appendNeedsReview ? '📤 提交追加发票申请' : '📎 上传发票（图片/PDF/OFD）') }}
        <input type="file" hidden accept=".jpg,.jpeg,.png,.bmp,.webp,.pdf,.ofd" :disabled="uploading" @change="appendInvoice" />
      </label>
      <p class="muted" style="margin:8px 0 0">重复发票会被直接拒绝，不会保存到本申请。</p>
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
                       current: s.status === 'pending' && s.step_order === app.current_step && app.status === 'approving' }">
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
        <div class="item" :class="{ done: ['approved','paid','archived'].includes(app.status), current: app.status === 'finance_review', reject: app.status === 'rejected' && app.finance_comment }">
          <div><strong>出纳审核</strong></div>
          <div v-if="app.finance_comment" class="muted">意见：{{ app.finance_comment }}</div>
        </div>
        <div class="item" :class="{ done: ['paid','archived'].includes(app.status), current: app.status === 'approved' }">
          <div><strong>出纳付款登记</strong></div>
          <div v-if="payment" class="muted">
            {{ fmtMoney(payment.amount) }} · {{ payment.method }} · 流水号 {{ payment.transaction_no }} ·
            {{ fmtTime(payment.paid_at) }} · 经办 {{ payment.operator_name }}
          </div>
        </div>
        <div class="item" :class="{ done: app.status === 'archived', current: app.status === 'paid' }"><div><strong>财务归档</strong></div></div>
      </div>
    </div>

    <div class="flex">
      <button class="btn" @click="$router.back()">返回</button>
      <button v-if="['draft','rejected'].includes(app.status) && app.applicant_id === store.user.id"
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

const route = useRoute();
const toast = inject('toast');
const app = ref(null);
const steps = ref([]);
const invoices = ref([]);
const items = ref([]);
const attachments = ref([]);
const payment = ref(null);
const supplements = ref([]);
const sheet = ref(null);
const uploading = ref(false);
const appendReason = ref('');

const canAppend = computed(() => app.value && ['approving', 'finance_review', 'approved', 'paid'].includes(app.value.status));
const appendNeedsReview = computed(() => app.value && ['approved', 'paid'].includes(app.value.status));
const sourceFile = computed(() => attachments.value.find(a => a.kind === 'source'));
const otherAttachments = computed(() => attachments.value.filter(a => a.kind === 'other'));
const canDownloadPackage = computed(() => invoices.value.length > 0 || !!sheet.value?.data);
const openInvoice = (id) => openFile(`/api/files/invoice/${id}`);
const openAttachment = (a, download = false) => openFile(`/api/files/attachment/${a.id}`, download);
const openZip = () => openFile(`/api/files/application/${app.value?.id}/zip`);
const roleLabel = (r) => ROLE_LABEL[r] || r;
const skippedLabel = (s) => String(s.comment || '').includes('本人') ? '自审跳过，无需处理' : '审批人不可用，已跳过';
const assigneeLabel = (s) => {
  if (s.approver_name) return s.approver_name;
  if (s.role_required) return `需「${roleLabel(s.role_required)}」角色处理`;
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
  sheet.value = r.sheet || null;
}

async function appendInvoice(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!appendReason.value.trim()) {
    toast('请先填写追加理由，再选择发票文件', 'err');
    return;
  }
  uploading.value = true;
  try {
    const fd = new FormData();
    fd.append('application_id', app.value.id);
    fd.append('append_reason', appendReason.value.trim());
    fd.append('file', file);
    const r = await api.upload('/invoices/upload', fd);
    if (r.warning) toast(r.warning, 'err');
    else toast(r.message || (r.requires_finance_review ? '已提交追加发票申请，待财务复核' : '发票已补充上传'));
    appendReason.value = '';
    load();
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    uploading.value = false;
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
@media (max-width: 768px) {
  .invoice-total { display: block; margin-left: 0; margin-top: 6px; }
}
</style>
