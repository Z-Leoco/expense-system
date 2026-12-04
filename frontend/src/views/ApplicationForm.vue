<template>
  <div>
    <div class="card">
      <div class="flex-between mb">
        <h3 style="margin:0">付款申请书（随本申请一起提交审批）</h3>
        <label class="hr-toggle"><input v-model="isHr" type="checkbox" /> 人力费用</label>
      </div>
      <p class="muted mb">年/月/日自动填入当天且不可修改；合计金额与 9 位金额大写自动联动，其他选框均可填写。</p>
      <PaymentSheet v-model="sheet" />
    </div>

    <div class="card">
      <div class="flex-between mb">
        <h3 style="margin:0">发票附件</h3>
        <label class="btn btn-sm" :class="{ 'btn-primary': true }">
          {{ uploading ? '识别中...' : '📎 上传发票（图片/PDF/OFD）' }}
          <input type="file" hidden accept=".jpg,.jpeg,.png,.bmp,.webp,.pdf,.ofd"
                 :disabled="uploading" @change="uploadInvoice" />
        </label>
      </div>
      <p class="muted mb">首次上传会自动先保存草稿；系统将自动 OCR 识别发票信息并查重。</p>
      <div v-for="inv in invoices" :key="inv.id" class="invoice-item" :class="{ dup: inv.dup_flag }">
        <div class="flex-between">
          <div>
            <a href="#" @click.prevent="openInvoice(inv.id)">{{ inv.original_name }}</a>
            <span class="tag" :class="ocrTag(inv.ocr_status).cls" style="margin-left:8px">{{ ocrLabel(inv.ocr_status) }}</span>
            <span v-if="inv.dup_flag" class="tag tag-red" style="margin-left:6px">⚠ 重复报销</span>
          </div>
          <button class="btn btn-sm btn-danger" @click="removeInvoice(inv)">删除</button>
        </div>
        <div class="grid grid-3 mt">
          <div class="form-row"><label>发票号码</label><input v-model="inv.invoice_no" @change="saveInvoice(inv)" /></div>
          <div class="form-row"><label>开票日期</label><input v-model="inv.invoice_date" type="date" @change="saveInvoice(inv)" /></div>
          <div class="form-row"><label>价税合计</label><input v-model="inv.amount" type="number" step="0.01" @change="saveInvoice(inv)" /></div>
          <div class="form-row"><label>销售方</label><input v-model="inv.seller" @change="saveInvoice(inv)" /></div>
          <div class="form-row"><label>税额</label><input v-model="inv.tax_amount" type="number" step="0.01" @change="saveInvoice(inv)" /></div>
        </div>
      </div>
      <div v-if="!invoices.length && appId" class="empty">尚未上传发票附件</div>
    </div>

    <div class="card">
      <div class="flex-between mb">
        <div>
          <h3 style="margin:0">其他附件</h3>
          <p class="muted" style="margin:6px 0 0">不限文件类型，不做 OCR；合计大小不超过 20MB（当前 {{ fmtSize(otherSize) }} / 20MB）。</p>
        </div>
        <label class="btn btn-sm btn-primary">
          {{ otherUploading ? '上传中...' : '📎 上传其他附件' }}
          <input type="file" hidden multiple :disabled="otherUploading" @change="uploadOther" />
        </label>
      </div>
      <div v-for="att in otherAttachments" :key="att.id" class="attachment-item">
        <div>
          <a href="#" @click.prevent="openAttachment(att.id, true)">{{ att.original_name }}</a>
          <span class="muted" style="margin-left:8px">{{ fmtSize(att.file_size) }}</span>
        </div>
        <button class="btn btn-sm btn-danger" @click="removeOther(att)">删除</button>
      </div>
      <div v-if="!otherAttachments.length" class="empty">暂无其他附件</div>
    </div>

    <div class="flex mt">
      <button class="btn" @click="$router.back()">返回</button>
      <button class="btn btn-primary" :disabled="saving" @click="save(false)">保存草稿</button>
      <button class="btn btn-primary" :disabled="saving" @click="save(true)">
        {{ saving ? '处理中...' : '提交审批' }}
      </button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, inject } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { store } from '../store';
import PaymentSheet from '../components/PaymentSheet.vue';
import { blankPaymentSheet, mergePaymentSheet, paymentAmount, paymentTitle, PAYMENT_MAX } from '../paymentSheet';
import { openFile } from '../fileLink';

const route = useRoute();
const router = useRouter();
const toast = inject('toast');

const appId = ref(null);
const isEdit = computed(() => !!route.params.id);
const sheet = ref(blankPaymentSheet());
const isHr = ref(false);
const invoices = ref([]);
const attachments = ref([]);
const saving = ref(false);
const uploading = ref(false);
const otherUploading = ref(false);
const OTHER_LIMIT = 20 * 1024 * 1024;

const payload = computed(() => ({
  title: paymentTitle(sheet.value),
  amount: paymentAmount(sheet.value),
  payee_name: sheet.value.payeeName,
  payee_bank: sheet.value.bank,
  payee_account: sheet.value.account,
  reason: sheet.value.reason,
  is_hr: isHr.value,
  sheet: sheet.value
}));
const otherAttachments = computed(() => attachments.value.filter(a => a.kind === 'other'));
const otherSize = computed(() => otherAttachments.value.reduce((s, a) => s + Number(a.file_size || 0), 0));

const openInvoice = (id) => openFile(`/api/files/invoice/${id}`);
const openAttachment = (id, download = false) => openFile(`/api/files/attachment/${id}`, download);
const ocrLabel = (s) => ({ success: 'OCR 识别成功', partial: 'OCR 部分识别', manual: '待人工填写', failed: '识别失败' }[s] || s);
const ocrTag = (s) => ({ success: { cls: 'tag-green' }, partial: { cls: 'tag-orange' }, manual: { cls: 'tag-gray' }, failed: { cls: 'tag-red' } }[s] || { cls: 'tag-gray' });

onMounted(async () => {
  if (isEdit.value) {
    const r = await api.get(`/applications/${route.params.id}`);
    const a = r.application;
    appId.value = a.id;
    isHr.value = !!a.is_hr;
    sheet.value = mergePaymentSheet(r.sheet?.data || {}, a);
    invoices.value = r.invoices.map(i => ({ ...i, invoice_date: i.invoice_date ? String(i.invoice_date).slice(0, 10) : '' }));
    attachments.value = r.attachments || [];
  }
});

async function ensureSaved() {
  if (!payload.value.payee_name.trim() || !(payload.value.amount > 0)) {
    throw new Error('请先在付款申请书中填写收款单位和合计金额');
  }
  if (payload.value.amount > PAYMENT_MAX) {
    throw new Error(`合计金额不能超过 ${PAYMENT_MAX.toLocaleString('zh-CN')} 元`);
  }
  if (appId.value) {
    const r = await api.put(`/applications/${appId.value}`, payload.value);
    if (r.sheet) sheet.value = mergePaymentSheet(r.sheet, {});
    return appId.value;
  }
  const r = await api.post('/applications', payload.value);
  appId.value = r.id;
  if (r.sheet) sheet.value = mergePaymentSheet(r.sheet, {});
  return r.id;
}

async function save(submit) {
  saving.value = true;
  try {
    const id = await ensureSaved();
    if (!submit) { toast('草稿及付款申请书已保存'); router.push('/my'); return; }
    if (!String(sheet.value.sig.maker || '').trim()) {
      toast('付款申请书的“制单”为必填项，请填写后再提交审批', 'err');
      return;
    }
    if (!invoices.value.length && !confirm('未上传发票附件（非必选），确定直接提交审批？')) return;
    await api.post(`/applications/${id}/submit`);
    toast('已提交审批');
    router.push(`/apply/${id}`);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    saving.value = false;
  }
}

async function uploadInvoice(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  uploading.value = true;
  try {
    if (!appId.value) {
      toast('正在自动保存草稿...');
      await ensureSaved();
    }
    const fd = new FormData();
    fd.append('application_id', appId.value);
    fd.append('file', file);
    const r = await api.upload('/invoices/upload', fd);
    const inv = { ...r.invoice, invoice_date: r.invoice.invoice_date ? String(r.invoice.invoice_date).slice(0, 10) : '' };
    invoices.value.push(inv);
    if (r.warning) toast(r.warning, 'err');
    else toast(`上传完成（${ocrLabel(inv.ocr_status)}）`);
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    uploading.value = false;
  }
}

async function uploadOther(e) {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  const incoming = files.reduce((s, f) => s + f.size, 0);
  if (otherSize.value + incoming > OTHER_LIMIT) {
    toast('其他附件合计大小不能超过 20MB，请删除部分附件或压缩后重试', 'err');
    return;
  }
  otherUploading.value = true;
  try {
    if (!appId.value) {
      toast('正在自动保存草稿...');
      await ensureSaved();
    }
    const fd = new FormData();
    files.forEach(f => fd.append('files', f));
    const r = await api.upload(`/files/application/${appId.value}/other-attachments`, fd);
    attachments.value = [...attachments.value.filter(a => a.kind !== 'other'), ...(r.list || [])];
    toast(`已上传 ${files.length} 个其他附件`);
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    otherUploading.value = false;
  }
}

async function removeOther(att) {
  if (!confirm(`删除附件「${att.original_name}」？`)) return;
  try {
    await api.del(`/files/attachment/${att.id}`);
    attachments.value = attachments.value.filter(a => a.id !== att.id);
    toast('已删除');
  } catch (e) { toast(e.message, 'err'); }
}

async function saveInvoice(inv) {
  try {
    const r = await api.put(`/invoices/${inv.id}`, inv);
    Object.assign(inv, r.invoice, { invoice_date: r.invoice.invoice_date ? String(r.invoice.invoice_date).slice(0, 10) : '' });
    toast(inv.dup_flag ? '发票号码与其他申请重复！' : '发票信息已保存', inv.dup_flag ? 'err' : 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

async function removeInvoice(inv) {
  if (!confirm('删除该发票附件？')) return;
  try {
    await api.del(`/invoices/${inv.id}`);
    invoices.value = invoices.value.filter(i => i.id !== inv.id);
    toast('已删除');
  } catch (e) { toast(e.message, 'err'); }
}

function fmtSize(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)}MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${n}B`;
}
</script>

<style scoped>
.invoice-item, .attachment-item { border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 12px; }
.hr-toggle { display:flex; align-items:center; gap:7px; font-weight:600; color:var(--primary); white-space:nowrap; }
.hr-toggle input { width:auto; }
.invoice-item.dup { border-color: #fca5a5; background: #fff5f5; }
.attachment-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
</style>
