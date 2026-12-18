<template>
  <div>
    <div class="card">
      <div class="flex-between mb">
        <h3 style="margin:0">{{ isEdit ? '编辑报销申请' : '报销申请' }}</h3>
        <div class="flex">
          <a class="btn btn-sm" href="/templates/expense-template.xlsx" download="报销单模版.xlsx">⬇️ 下载模版</a>
          <label class="btn btn-primary btn-sm">
            {{ parsing ? '解析中...' : '📊 上传报销单（xlsx/xls）' }}
            <input type="file" hidden accept=".xlsx,.xls" :disabled="parsing" @change="uploadXlsx" />
          </label>
        </div>
      </div>
      <p class="muted mb">上传报销单时，请保持原表格格式不变，不要修改或删除任何格式。请仔细核对并填写报销内容（包括主题、所属部门、报销人、报销时间等），确认无误后再上传。</p>
      <div v-if="loaded" class="grid grid-4">
        <div class="stat"><div class="label">主题</div><div class="info-text">{{ appInfo.title }}</div></div>
        <div class="stat"><div class="label">所属部门</div><div class="num small">{{ appInfo.declared_department || '-' }}</div></div>
        <div class="stat"><div class="label">报销人</div><div class="num small">{{ appInfo.declared_applicant || '-' }}</div></div>
        <div class="stat"><div class="label">报销时间</div><div class="num small">{{ appInfo.expense_date || '-' }}</div></div>
      </div>
    </div>

    <div class="card" v-if="loaded">
      <div class="flex-between mb">
        <h3 style="margin:0">报销明细（{{ items.length }} 行，合计 {{ fmtMoney(total) }}）</h3>
        <button class="btn btn-sm" @click="addRow">➕ 添加一行</button>
      </div>
      <div class="table-wrap">
        <table class="items-table">
          <thead><tr>
            <th>序号</th><th>业务发生时间</th><th>事由</th><th>数量</th><th>单位</th><th>单价</th>
            <th>金额</th><th>有发票金额</th><th>无发票金额</th><th>备注</th>
            <th class="file-col">发票（仅 PDF）</th><th class="file-col">凭证（不限格式）</th><th></th>
          </tr></thead>
          <tbody>
            <tr v-for="(it, idx) in items" :key="it._key">
              <td><input v-model="it.seq" type="number" /></td>
              <td><input v-model="it.biz_date" type="date" /></td>
              <td><input v-model="it.reason" /></td>
              <td><input v-model="it.qty" type="number" step="0.01" /></td>
              <td><input v-model="it.unit" /></td>
              <td><input v-model="it.price" type="number" step="0.01" /></td>
              <td><input v-model="it.amount" type="number" step="0.01" /></td>
              <td><input v-model="it.invoiced_amount" type="number" step="0.01" /></td>
              <td><input v-model="it.uninvoiced_amount" type="number" step="0.01" /></td>
              <td><input v-model="it.remark" /></td>
              <td class="file-cell">
                <div v-for="inv in it.invoice_files" :key="inv.id" class="file-row">
                  <a href="#" @click.prevent="openInvoice(inv.id)">📄 {{ inv.original_name }}</a>
                  <button class="link-danger" @click="removeInvoice(inv, it)">删</button>
                  <input v-model="inv.invoice_no" placeholder="补录发票号码" @change="saveInvoiceNo(inv)" />
                </div>
                <button class="btn btn-sm btn-primary" :disabled="it._uploading" @click="pickFile(idx, 'invoice')">上传发票</button>
                <div v-if="Number(it.invoiced_amount) > 0 && !it.invoice_files.length" class="tag tag-red">有发票金额，发票必传</div>
              </td>
              <td class="file-cell">
                <div v-for="att in it.voucher_files" :key="att.id" class="file-row">
                  <a href="#" @click.prevent="openAttachment(att.id)">📎 {{ att.original_name }}</a>
                  <button class="link-danger" @click="removeVoucher(att, it)">删</button>
                </div>
                <button class="btn btn-sm" :disabled="it._uploading" @click="pickFile(idx, 'voucher')">上传凭证</button>
                <div v-if="Number(it.uninvoiced_amount) > 0 && !it.voucher_files.length" class="tag tag-red">无发票金额，凭证必传</div>
              </td>
              <td><button class="btn btn-sm btn-danger" @click="items.splice(idx, 1)">删</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted mt">每行发票与凭证合计最多 <strong>20 个文件、50MB</strong>；可一次多选。发票只接受 .pdf，凭证不限制格式。</p>
      <input ref="invoiceInput" type="file" hidden accept=".pdf" multiple @change="uploadItemFiles" />
      <input ref="voucherInput" type="file" hidden multiple @change="uploadItemFiles" />
    </div>

    <div class="card" v-if="loaded && hasInvoiced">
      <div class="flex-between mb">
        <h3 style="margin:0">费用报销单（随本申请一起提交审批）</h3>
        <div class="flex no-print">
          <button type="button" class="btn btn-sm" @click="addSheet">＋ 新增</button>
          <button v-if="sheets.length >= 2" type="button" class="btn btn-sm btn-danger" @click="removeSheet">删除</button>
          <button v-else type="button" class="btn btn-sm" @click="resetSheet">重置</button>
        </div>
      </div>
      <p class="muted mb">存在有发票金额，需填写费用报销单说明发票金额用途；报销人、领款人提交前必填，大写金额前置空位自动用 ⊗ 封口。可新增多张，用左右箭头或鼠标滚轮切换。</p>
      <div class="sheet-carousel" @wheel.prevent="onSheetWheel">
        <div class="flex-between mb no-print">
          <button type="button" class="btn btn-sm" :disabled="cur <= 0" @click="cur--">← 上一张</button>
          <span class="muted">共 {{ sheets.length }} 张 · 当前第 {{ cur + 1 }} 张</span>
          <button type="button" class="btn btn-sm" :disabled="cur >= sheets.length - 1" @click="cur++">下一张 →</button>
        </div>
        <ExpenseSheet v-if="sheets[cur]" v-model="sheets[cur]" />
      </div>
    </div>

    <div class="flex mt">
      <button class="btn" @click="$router.back()">返回</button>
      <button class="btn btn-primary" :disabled="!loaded || saving" @click="save(false)">保存草稿</button>
      <button class="btn btn-primary" :disabled="!loaded || saving" @click="save(true)">{{ saving ? '处理中...' : '提交审批' }}</button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, inject } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { fmtMoney } from '../store';
import ExpenseSheet from '../components/ExpenseSheet.vue';
import { blankSheet, mergeSheet } from '../expenseSheet';
import { openFile } from '../fileLink';

const route = useRoute();
const router = useRouter();
const toast = inject('toast');
const isEdit = computed(() => !!route.params.id);
const appId = ref(null);
const loaded = ref(false);
const parsing = ref(false);
const saving = ref(false);
const appInfo = ref({ title: '', declared_department: '', declared_applicant: '', expense_date: '' });
const items = ref([]);
const sheets = ref([]);
const cur = ref(0);
// 存在“有发票金额”时才需要随单费用报销单（无发票金额的凭证必传逻辑不变）
const hasInvoiced = computed(() => items.value.some(i => Number(i.invoiced_amount) > 0));
// 出现费用报销单且为空时自动补一张空白单
watch(hasInvoiced, v => { if (v && !sheets.value.length) { sheets.value = [blankSheet()]; cur.value = 0; } }, { immediate: true });
watch(() => sheets.value.length, n => { if (cur.value > n - 1) cur.value = Math.max(0, n - 1); });
function addSheet() { sheets.value.push(blankSheet()); cur.value = sheets.value.length - 1; }
function removeSheet() { if (sheets.value.length >= 2) { sheets.value.splice(cur.value, 1); cur.value = Math.max(0, Math.min(cur.value, sheets.value.length - 1)); } }
function resetSheet() { sheets.value[cur.value] = blankSheet(); }
function onSheetWheel(e) {
  if (sheets.value.length < 2) return;
  if (e.deltaY > 0 && cur.value < sheets.value.length - 1) cur.value++;
  else if (e.deltaY < 0 && cur.value > 0) cur.value--;
}
const invoiceInput = ref(null);
const voucherInput = ref(null);
const pickIdx = ref(-1);
const pickKind = ref('invoice');
let keySeq = 1;

const total = computed(() => Math.round(items.value.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0) * 100) / 100);
const openInvoice = id => openFile(`/api/files/invoice/${id}`);
const openAttachment = id => openFile(`/api/files/attachment/${id}`);
const fmtSize = n => Number(n) >= 1048576 ? `${(Number(n) / 1048576).toFixed(2)}MB` : `${Math.round(Number(n || 0) / 1024)}KB`;

function normItem(it) {
  return { ...it, _key: it.id || `new-${keySeq++}`, _uploading: false,
    invoice_files: it.invoice_files || [], voucher_files: it.voucher_files || [],
    biz_date: it.biz_date ? String(it.biz_date).slice(0, 10) : '' };
}

onMounted(async () => {
  if (!isEdit.value) return;
  const r = await api.get(`/applications/${route.params.id}`);
  const a = r.application;
  appId.value = a.id;
  appInfo.value = { title: a.title, declared_department: a.declared_department,
    declared_applicant: a.declared_applicant, expense_date: a.expense_date ? String(a.expense_date).slice(0, 10) : '' };
  items.value = (r.items || []).map(normItem);
  const sd = r.sheet?.data;
  const arr = sd == null ? [] : (Array.isArray(sd) ? sd : [sd]);
  sheets.value = arr.map(s => mergeSheet(s)); cur.value = 0;
  loaded.value = true;
});

async function ensureDraft() {
  if (appId.value) return appId.value;
  const r = await api.post('/expense/draft');
  appId.value = r.id;
  return r.id;
}

async function uploadXlsx(e) {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  parsing.value = true;
  try {
    const id = await ensureDraft();
    const fd = new FormData(); fd.append('file', file);
    const r = await api.upload(`/expense/${id}/parse`, fd);
    appInfo.value = { title: r.application.title, declared_department: r.application.declared_department,
      declared_applicant: r.application.declared_applicant,
      expense_date: r.application.expense_date ? String(r.application.expense_date).slice(0, 10) : '' };
    items.value = r.items.map(normItem);
    sheets.value = []; cur.value = 0; loaded.value = true;
    toast(`解析成功：${r.items.length} 行，合计 ${fmtMoney(r.application.amount)}`);
  } catch (err) { toast(err.message, 'err'); } finally { parsing.value = false; }
}

function addRow() {
  items.value.push(normItem({ seq: items.value.length ? Math.max(...items.value.map(i => parseInt(i.seq) || 0)) + 1 : 1,
    biz_date: '', reason: '', qty: null, unit: '', price: null, amount: null,
    invoiced_amount: null, uninvoiced_amount: null, remark: '' }));
}

async function saveItems() {
  const r = await api.put(`/expense/${appId.value}/items`, {
    items: items.value.map(({ _key, _uploading, invoice_files, voucher_files, ...it }) => it), sheets: hasInvoiced.value ? sheets.value : [] });
  items.value = r.items.map(normItem);
  return r;
}

async function save(submit) {
  saving.value = true;
  try {
    await saveItems();
    if (!submit) { toast('草稿及费用报销单已保存'); router.push('/my'); return; }
    if (hasInvoiced.value) {
      if (!sheets.value.length) { toast('存在有发票金额，请至少填写一张费用报销单', 'err'); return; }
      for (let i = 0; i < sheets.value.length; i++) {
        const s = sheets.value[i];
        if (!String(s.dept || '').trim() || !s.rows.some(r => String(r.purpose || '').trim() && Number(r.amount) > 0)) {
          cur.value = i; toast(`第 ${i + 1} 张费用报销单未填完整：请填写部门，并至少一行用途和有效金额`, 'err'); return;
        }
        if (!String(s.sig.applicant || '').trim() || !String(s.sig.receiver || '').trim()) {
          cur.value = i; toast(`第 ${i + 1} 张费用报销单的“报销人”和“领款人”均为必填项`, 'err'); return;
        }
      }
    }
    const missingInvoice = items.value.filter(i => Number(i.invoiced_amount) > 0 && !i.invoice_files.length).map(i => i.seq);
    const missingVoucher = items.value.filter(i => Number(i.uninvoiced_amount) > 0 && !i.voucher_files.length).map(i => i.seq);
    const missingAny = items.value.filter(i => !(Number(i.invoiced_amount) > 0) && !(Number(i.uninvoiced_amount) > 0)
      && !i.invoice_files.length && !i.voucher_files.length).map(i => i.seq);
    if (missingInvoice.length) { toast(`第 ${missingInvoice.join('、')} 行必须上传 PDF 发票`, 'err'); return; }
    if (missingVoucher.length) { toast(`第 ${missingVoucher.join('、')} 行必须上传凭证`, 'err'); return; }
    if (missingAny.length) { toast(`第 ${missingAny.join('、')} 行未上传发票或凭证`, 'err'); return; }
    await api.post(`/applications/${appId.value}/submit`);
    toast('已提交审批'); router.push(`/apply/${appId.value}`);
  } catch (e) { toast(e.message, 'err'); } finally { saving.value = false; }
}

function pickFile(idx, kind) {
  pickIdx.value = idx; pickKind.value = kind;
  (kind === 'invoice' ? invoiceInput.value : voucherInput.value).click();
}

async function uploadItemFiles(e) {
  const files = [...e.target.files]; e.target.value = '';
  const idx = pickIdx.value, kind = pickKind.value;
  if (!files.length || idx < 0) return;
  let it = items.value[idx];
  if (kind === 'invoice' && files.some(f => !/\.pdf$/i.test(f.name))) {
    toast('发票仅支持 .pdf 文件，其他格式请上传到“凭证”', 'err'); return;
  }
  const existing = [...it.invoice_files, ...it.voucher_files];
  const used = existing.reduce((s, f) => s + Number(f.file_size || 0), 0);
  const incoming = files.reduce((s, f) => s + f.size, 0);
  if (existing.length + files.length > 20 || used + incoming > 50 * 1024 * 1024) {
    toast(`每行最多 20 个文件且总计 50MB（当前 ${existing.length} 个、${fmtSize(used)}）`, 'err'); return;
  }
  it._uploading = true;
  try {
    if (!it.id) await saveItems();
    let success = 0;
    for (const file of files) {
      const target = items.value[idx];
      const fd = new FormData(); fd.append('kind', kind); fd.append('file', file);
      const r = await api.upload(`/expense/items/${target.id}/file`, fd);
      Object.assign(target, normItem(r.item), { _key: target._key, _uploading: true });
      success++;
    }
    toast(`已上传 ${success} 个${kind === 'invoice' ? ' PDF 发票' : '凭证'}`);
  } catch (err) { toast(err.message, 'err'); }
  finally { if (items.value[idx]) items.value[idx]._uploading = false; }
}

async function saveInvoiceNo(inv) {
  try { await api.put(`/invoices/${inv.id}`, { invoice_no: (inv.invoice_no || '').trim() }); toast('发票号码已保存并查重'); }
  catch (e) { toast(e.message, 'err'); }
}
async function removeInvoice(inv, it) {
  if (!confirm(`删除发票「${inv.original_name}」？`)) return;
  try { await api.del(`/invoices/${inv.id}`); it.invoice_files = it.invoice_files.filter(f => f.id !== inv.id); }
  catch (e) { toast(e.message, 'err'); }
}
async function removeVoucher(att, it) {
  if (!confirm(`删除凭证「${att.original_name}」？`)) return;
  try { await api.del(`/files/attachment/${att.id}`); it.voucher_files = it.voucher_files.filter(f => f.id !== att.id); }
  catch (e) { toast(e.message, 'err'); }
}
</script>

<style scoped>
.items-table input { padding:5px 7px; font-size:13px; min-width:70px; }
.items-table td { padding:6px; vertical-align:top; }
.items-table th { white-space:nowrap; }
.file-col { min-width:230px; }
.file-cell { min-width:230px; }
.file-row { display:grid; grid-template-columns:1fr auto; gap:4px; margin-bottom:5px; }
.file-row a { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:185px; }
.file-row input { grid-column:1 / -1; width:100%; }
.link-danger { border:0; background:none; color:#e5484d; cursor:pointer; padding:0 3px; }
.info-text { font-size:13px; margin-top:6px; line-height:1.5; }
.num.small { font-size:16px; }
</style>
