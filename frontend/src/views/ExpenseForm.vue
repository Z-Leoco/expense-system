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
      <p class="muted mb">上传标准报销单后自动解析：A1 主题、C2 所属部门、E2 报销人、I2 报销时间，A5 起全部明细行。解析结果可在下方表格中修改。</p>
      <div v-if="loaded" class="grid grid-4">
        <div class="stat"><div class="label">主题</div><div style="font-size:13px;margin-top:6px;line-height:1.5">{{ appInfo.title }}</div></div>
        <div class="stat"><div class="label">所属部门</div><div class="num" style="font-size:16px">{{ appInfo.declared_department || '-' }}</div></div>
        <div class="stat"><div class="label">报销人</div><div class="num" style="font-size:16px">{{ appInfo.declared_applicant || '-' }}</div></div>
        <div class="stat"><div class="label">报销时间</div><div class="num" style="font-size:16px">{{ appInfo.expense_date || '-' }}</div></div>
      </div>
    </div>

    <div class="card" v-if="loaded">
      <div class="flex-between mb">
        <h3 style="margin:0">报销明细（{{ items.length }} 行，合计 {{ fmtMoney(total) }}）</h3>
        <button class="btn btn-sm" @click="addRow">➕ 添加一行</button>
      </div>
      <div class="table-wrap">
        <table class="items-table">
          <thead>
            <tr>
              <th style="width:52px">序号</th><th style="width:130px">业务发生时间</th><th>事由</th>
              <th style="width:70px">数量</th><th style="width:60px">单位</th><th style="width:90px">单价</th>
              <th style="width:100px">金额</th><th style="width:100px">有发票金额</th><th style="width:100px">无发票金额</th>
              <th style="width:90px">备注</th><th style="width:170px">发票/凭证 <span style="color:#e5484d">*</span></th><th style="width:56px"></th>
            </tr>
          </thead>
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
              <td>
                <template v-if="it.invoice_id">
                  <a href="#" @click.prevent="openInvoice(it.invoice_id)">📄 发票</a>
                  <input v-model="it.invoice_no" placeholder="发票号码（必填）" style="width:170px"
                         @change="saveInvoiceNo(it)" />
                  <button class="btn btn-sm" :disabled="it._uploading" @click="pickFile(idx)">更换</button>
                  <div v-if="!it.invoice_no" class="tag tag-orange mt">需补录发票号码才能提交</div>
                </template>
                <template v-else-if="it.attachment_id">
                  <a href="#" @click.prevent="openAttachment(it.attachment_id)">📎 {{ it.attachment_name || '附件' }}</a>
                  <button class="btn btn-sm" :disabled="it._uploading" @click="pickFile(idx)">更换</button>
                </template>
                <button v-else class="btn btn-sm btn-primary" :disabled="it._uploading" @click="pickFile(idx)">
                  {{ it._uploading ? '上传中...' : '上传（必传）' }}
                </button>
                <div v-if="it.invoice_dup" class="tag tag-red mt">发票重复</div>
              </td>
              <td><button class="btn btn-sm btn-danger" @click="items.splice(idx, 1)">删</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted mt">行附件为<strong>必传项</strong>：识别为发票（图片/PDF/OFD 且含发票号码）将自动 OCR 并纳入查重；收据、截图、表格等其他文件仅作凭证上传，不 OCR。</p>
      <input ref="fileInput" type="file" hidden accept=".jpg,.jpeg,.png,.bmp,.webp,.pdf,.ofd,.heic,.xls,.xlsx,.doc,.docx,.zip" @change="uploadItemFile" />
    </div>

    <div class="card" v-if="loaded">
      <h3>费用报销单（随本申请一起提交审批）</h3>
      <p class="muted mb">年/月/日自动填入当天且不可修改；其他内容由您自行填写；金额合计与大写自动生成，随“保存草稿/提交审批”一起保存。</p>
      <ExpenseSheet v-model="sheet" />
    </div>

    <div class="flex mt">
      <button class="btn" @click="$router.back()">返回</button>
      <button class="btn btn-primary" :disabled="!loaded || saving" @click="save(false)">保存草稿</button>
      <button class="btn btn-primary" :disabled="!loaded || saving" @click="save(true)">
        {{ saving ? '处理中...' : '提交审批' }}
      </button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, inject } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { store, fmtMoney } from '../store';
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
const sheet = ref(blankSheet());
const fileInput = ref(null);
const pickIdx = ref(-1);

let keySeq = 1;
const total = computed(() => Math.round(items.value.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0) * 100) / 100);

const openInvoice = (id) => openFile(`/api/files/invoice/${id}`);
const openAttachment = (id) => openFile(`/api/files/attachment/${id}`);

// 补录/修正发票号码：草稿与被驳回状态可改，后端会重新查重
async function saveInvoiceNo(it) {
  if (!it.invoice_id) return;
  try {
    await api.put(`/invoices/${it.invoice_id}`, { invoice_no: (it.invoice_no || '').trim() });
    toast('发票号码已保存并重新查重', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

function normItem(it) {
  return { ...it, _key: it.id || `new-${keySeq++}`, _uploading: false,
           biz_date: it.biz_date ? String(it.biz_date).slice(0, 10) : '' };
}

onMounted(async () => {
  if (isEdit.value) {
    const r = await api.get(`/applications/${route.params.id}`);
    const a = r.application;
    appId.value = a.id;
    appInfo.value = {
      title: a.title, declared_department: a.declared_department,
      declared_applicant: a.declared_applicant,
      expense_date: a.expense_date ? String(a.expense_date).slice(0, 10) : ''
    };
    items.value = (r.items || []).map(normItem);
    sheet.value = mergeSheet(r.sheet?.data || {});
    loaded.value = true;
  }
});

async function ensureDraft() {
  if (appId.value) return appId.value;
  const r = await api.post('/expense/draft');
  appId.value = r.id;
  return r.id;
}

async function uploadXlsx(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  parsing.value = true;
  try {
    const id = await ensureDraft();
    const fd = new FormData();
    fd.append('file', file);
    const r = await api.upload(`/expense/${id}/parse`, fd);
    appInfo.value = {
      title: r.application.title,
      declared_department: r.application.declared_department,
      declared_applicant: r.application.declared_applicant,
      expense_date: r.application.expense_date ? String(r.application.expense_date).slice(0, 10) : ''
    };
    items.value = r.items.map(normItem);
    // 费用报销单始终从空白开始，不从 Excel 或申请资料自动填写
    sheet.value = blankSheet();
    loaded.value = true;
    toast(`解析成功：${r.items.length} 行明细，合计 ${fmtMoney(r.application.amount)}`);
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    parsing.value = false;
  }
}

function addRow() {
  items.value.push(normItem({
    seq: items.value.length ? Math.max(...items.value.map(i => parseInt(i.seq) || 0)) + 1 : 1,
    biz_date: '', reason: '', qty: null, unit: '', price: null, amount: null,
    invoiced_amount: null, uninvoiced_amount: null, remark: ''
  }));
}

async function saveItems() {
  const r = await api.put(`/expense/${appId.value}/items`, {
    items: items.value.map(({ _key, _uploading, ...it }) => it), sheet: sheet.value
  });
  // 用服务端回传（含新行 id）刷新，保持附件上传可用
  items.value = r.items.map(normItem);
  return r;
}

async function save(submit) {
  saving.value = true;
  try {
    await saveItems();
    if (!submit) { toast('草稿及随单费用报销单已保存'); router.push('/my'); return; }
    if (!sheet.value.dept.trim() || !sheet.value.rows.some(r => r.purpose.trim() && Number(r.amount) > 0)) {
      toast('请填写费用报销单的报销部门，并至少填写一行用途和有效金额', 'err');
      return;
    }
    // 每行必须上传发票/凭证（与后端校验一致，提前给出明确提示）
    const missing = items.value.filter(i => !i.invoice_id && !i.attachment_id).map(i => i.seq);
    if (missing.length) {
      toast(`第 ${missing.join('、')} 行未上传发票/凭证，每行都必须上传后才能提交`, 'err');
      return;
    }
    await api.post(`/applications/${appId.value}/submit`);
    toast('已提交审批');
    router.push(`/apply/${appId.value}`);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    saving.value = false;
  }
}

function pickFile(idx) {
  pickIdx.value = idx;
  fileInput.value.click();
}

async function uploadItemFile(e) {
  const file = e.target.files[0];
  e.target.value = '';
  const idx = pickIdx.value;
  if (!file || idx < 0) return;
  const it = items.value[idx];
  it._uploading = true;
  try {
    // 新行还没有数据库 id，先保存一次拿到 id
    if (!it.id) {
      toast('正在先保存明细...');
      await saveItems();
    }
    const target = items.value[idx];
    const fd = new FormData();
    fd.append('file', file);
    const r = await api.upload(`/expense/items/${target.id}/file`, fd);
    Object.assign(target, normItem(r.item), { _key: target._key });
    if (r.is_invoice) {
      target.invoice_no = r.invoice.invoice_no;
      target.invoice_dup = r.invoice.dup_flag;
      toast(r.warning || `识别为发票 ${r.invoice.invoice_no}（已 OCR 并查重）`, r.warning ? 'err' : 'ok');
    } else {
      target.attachment_name = r.attachment.original_name;
      toast('附件已上传（非发票，未 OCR）');
    }
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    it._uploading = false;
  }
}
</script>

<style scoped>
.items-table input { padding: 5px 7px; font-size: 13px; min-width: 0; }
.items-table td { padding: 6px 6px; }
</style>
