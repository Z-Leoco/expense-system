<template>
  <div>
    <div v-if="actions" class="flex mb no-print">
      <button type="button" class="btn btn-sm" @click="downloadPng">⬇️ 下载图片</button>
      <button type="button" class="btn btn-sm" @click="printPng">🖨️ 打印 A4（横向）</button>
    </div>
    <div ref="wrapEl" class="sheet-wrap" :class="{ readonly }">
      <div class="stage" :style="{ width: `${SHEET_W * scale}px`, height: `${SHEET_H * scale}px` }">
        <div class="paper" :style="{ transform: `scale(${scale})`, width: `${SHEET_W}px`, height: `${SHEET_H}px` }">
          <img class="bg" :src="SHEET_URL" alt="费用报销单" draggable="false" />
          <input :style="pos(F.dept)" class="fld" v-model="form.dept" :readonly="readonly" />
          <input :style="pos(F.year)" class="fld fixed" :value="form.year" readonly tabindex="-1" />
          <input :style="pos(F.month)" class="fld fixed" :value="form.month" readonly tabindex="-1" />
          <input :style="pos(F.day)" class="fld fixed" :value="form.day" readonly tabindex="-1" />
          <input :style="pos(F.pages)" class="fld" v-model="form.pages" :readonly="readonly" />
          <template v-for="(r, i) in form.rows" :key="i">
            <input :style="pos(rowPurpose(i))" class="fld" v-model="r.purpose" :readonly="readonly" />
            <input :style="pos(rowAmount(i))" class="fld num" v-model="r.amount" :readonly="readonly" />
          </template>
          <input :style="pos(F.total)" class="fld num b" :value="total ? total.toFixed(2) : ''" readonly />
          <input v-for="(u, i) in form.upper" :key="`u${i}`" :style="pos(upperSlot(i))" class="fld"
                 v-model="form.upper[i]" maxlength="2" :readonly="readonly" @input="upperTouched = true" />
          <input :style="pos(F.loan)" class="fld num" v-model="form.loan" :readonly="readonly" />
          <input :style="pos(F.refund)" class="fld num" v-model="form.refund" :readonly="readonly" />
          <textarea :style="pos(F.remark)" class="fld area" v-model="form.remark" :readonly="readonly"></textarea>
          <textarea :style="pos(F.deptReview)" class="fld area" v-model="form.deptReview" :readonly="readonly"></textarea>
          <textarea :style="pos(F.leaderReview)" class="fld area" v-model="form.leaderReview" :readonly="readonly"></textarea>
          <input :style="pos(F.sigAccount)" class="fld" v-model="form.sig.account" :readonly="readonly" />
          <input :style="pos(F.sigReview)" class="fld" v-model="form.sig.review" :readonly="readonly" />
          <input :style="pos(F.sigAccountant)" class="fld" v-model="form.sig.accountant" :readonly="readonly" />
          <input :style="pos(F.sigCashier)" class="fld" v-model="form.sig.cashier" :readonly="readonly" />
          <input :style="pos(F.sigApplicant)" class="fld" v-model="form.sig.applicant" :readonly="readonly" />
          <input :style="pos(F.sigReceiver)" class="fld" v-model="form.sig.receiver" :readonly="readonly" />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted, inject } from 'vue';
import { SHEET_W, SHEET_H, SHEET_URL, F, rowPurpose, rowAmount, upperSlot,
  pos, sheetTotal, slotsFromAmount, todayParts } from '../expenseSheet';

const props = defineProps({
  modelValue: { type: Object, required: true },
  readonly: { type: Boolean, default: false },
  actions: { type: Boolean, default: false },
  fileName: { type: String, default: '费用报销单' }
});
const emit = defineEmits(['update:modelValue']);
const toast = inject('toast', () => {});
const form = computed(() => props.modelValue);
const total = computed(() => sheetTotal(form.value));
const upperTouched = ref(false);
const wrapEl = ref(null);
const scale = ref(0.7);
let ro = null;

watch(total, () => {
  if (!upperTouched.value) form.value.upper = total.value > 0 ? slotsFromAmount(total.value) : Array(8).fill('');
});
watch(form, v => emit('update:modelValue', v), { deep: true });

function fit() {
  if (!wrapEl.value) return;
  scale.value = Math.min(1, Math.max(0.42, (wrapEl.value.clientWidth - 4) / SHEET_W));
}
onMounted(async () => {
  if (!props.readonly) Object.assign(form.value, todayParts());
  if (total.value > 0 && !form.value.upper?.some(Boolean)) form.value.upper = slotsFromAmount(total.value);
  if (total.value === 0 && !form.value.upper?.some(Boolean)) form.value.upper = Array(8).fill('');
  await nextTick(); fit();
  if (window.ResizeObserver) { ro = new ResizeObserver(fit); ro.observe(wrapEl.value); }
  window.addEventListener('resize', fit);
});
onUnmounted(() => { if (ro) ro.disconnect(); window.removeEventListener('resize', fit); });

let imagePromise = null;
function loadImage() {
  if (!imagePromise) imagePromise = new Promise((resolve, reject) => {
    const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = SHEET_URL;
  });
  return imagePromise;
}
function fieldList() {
  const f = form.value;
  const out = [
    [F.dept, f.dept], [F.year, f.year], [F.month, f.month], [F.day, f.day], [F.pages, f.pages],
    [F.total, total.value ? total.value.toFixed(2) : ''], [F.loan, f.loan], [F.refund, f.refund],
    [F.remark, f.remark], [F.deptReview, f.deptReview], [F.leaderReview, f.leaderReview],
    [F.sigAccount, f.sig.account], [F.sigReview, f.sig.review], [F.sigAccountant, f.sig.accountant],
    [F.sigCashier, f.sig.cashier], [F.sigApplicant, f.sig.applicant], [F.sigReceiver, f.sig.receiver]
  ];
  f.rows.forEach((r, i) => {
    out.push([rowPurpose(i), r.purpose]);
    out.push([rowAmount(i), r.amount === '' || r.amount == null ? '' : Number(r.amount).toFixed(2)]);
  });
  f.upper.forEach((u, i) => out.push([upperSlot(i), (u || '').slice(0, 2)]));
  return out;
}
async function renderCanvas() {
  const img = await loadImage(), RES = 2;
  const c = document.createElement('canvas'); c.width = SHEET_W * RES; c.height = SHEET_H * RES;
  const ctx = c.getContext('2d'); ctx.scale(RES, RES); ctx.drawImage(img, 0, 0, SHEET_W, SHEET_H);
  ctx.fillStyle = '#1a1a1a'; ctx.textBaseline = 'middle';
  for (const [g, raw] of fieldList()) {
    const text = String(raw ?? '').trim(); if (!text) continue;
    ctx.font = `${g.bold ? '600 ' : ''}${g.size}px "SimSun","Songti SC","Noto Serif CJK SC",serif`;
    if (g.multiline) {
      const pad = 6, maxW = g.w - 12, lh = g.size * 1.5;
      let line = '', y = g.y + pad + lh / 2; ctx.textAlign = 'left';
      for (const ch of text) {
        if (ch === '\n' || ctx.measureText(line + ch).width > maxW) {
          if (line) { ctx.fillText(line, g.x + pad, y); y += lh; }
          line = ch === '\n' ? '' : ch;
          if (y > g.y + g.h - pad) break;
        } else line += ch;
      }
      if (line && y <= g.y + g.h - pad) ctx.fillText(line, g.x + pad, y);
    } else {
      const cy = g.y + g.h / 2;
      if (g.align === 'center') { ctx.textAlign = 'center'; ctx.fillText(text, g.x + g.w / 2, cy); }
      else if (g.align === 'right') { ctx.textAlign = 'right'; ctx.fillText(text, g.x + g.w - (g.pr || 0), cy); }
      else { ctx.textAlign = 'left'; ctx.fillText(text, g.x + (g.pl || 0), cy); }
    }
  }
  return c;
}
async function downloadPng() {
  try {
    const c = await renderCanvas(), a = document.createElement('a');
    a.href = c.toDataURL('image/png'); a.download = `${props.fileName}.png`;
    document.body.appendChild(a); a.click(); a.remove();
  } catch (e) { toast(`生成图片失败：${e.message}`, 'err'); }
}
async function printPng() {
  try {
    const c = await renderCanvas(), old = document.getElementById('expense-sheet-print'); if (old) old.remove();
    const frame = document.createElement('iframe'); frame.id = 'expense-sheet-print';
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
    document.body.appendChild(frame);
    const doc = frame.contentDocument; doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>费用报销单</title><style>@page{size:A4 landscape;margin:5mm}html,body{margin:0;padding:0;width:287mm;height:199mm;overflow:hidden}body{display:flex;align-items:center;justify-content:center}img{display:block;width:auto;height:auto;max-width:287mm;max-height:199mm;object-fit:contain;break-inside:avoid;page-break-inside:avoid}</style></head><body><img src="${c.toDataURL('image/png')}"></body></html>`);
    doc.close();
    const fire = () => { frame.contentWindow.focus(); frame.contentWindow.print(); setTimeout(() => frame.remove(), 3000); };
    const im = doc.querySelector('img'); if (im.complete) setTimeout(fire, 120); else im.onload = () => setTimeout(fire, 120);
  } catch (e) { toast(`打印失败：${e.message}`, 'err'); }
}
defineExpose({ renderCanvas, downloadPng, printPng });
</script>

<style scoped>
.sheet-wrap { overflow-x: auto; background: #f7f8fa; border-radius: 10px; padding: 2px; }
.stage { position: relative; }
.paper { position: absolute; left: 0; top: 0; transform-origin: top left; }
.bg { position: absolute; left: 0; top: 0; width: 1694px; height: 1243px; user-select: none; display: block; }
.fld { position: absolute; border: 0; outline: 0; background: transparent; color: #1a1a1a;
  font-family: "SimSun","Songti SC","Noto Serif CJK SC",serif; box-sizing: border-box;
  border-radius: 2px; padding-top: 0; padding-bottom: 0; z-index: 2; }
.fld:hover { background: rgba(37,99,235,.07); }
.fld:focus { background: rgba(255,235,59,.45); box-shadow: 0 0 0 1px rgba(37,99,235,.55) inset; }
.readonly .fld:hover, .readonly .fld:focus, .fld.fixed:hover, .fld.fixed:focus { background: transparent; box-shadow: none; }
.fld.fixed { cursor: default; }
.fld.num { font-variant-numeric: tabular-nums; }
.fld.b { font-weight: 700; }
.area { resize: none; padding: 6px; line-height: 1.45 !important; overflow: hidden; }
</style>
