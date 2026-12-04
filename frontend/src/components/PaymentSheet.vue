<template>
  <div>
    <div v-if="actions" class="flex mb no-print">
      <button type="button" class="btn btn-sm" @click="downloadPng">⬇️ 下载图片</button>
      <button type="button" class="btn btn-sm" @click="printPng">🖨️ 打印 A4（横向）</button>
    </div>
    <div ref="wrapEl" class="sheet-wrap" :class="{ readonly }">
      <div class="stage" :style="{ width: `${PAYMENT_W * scale}px`, height: `${PAYMENT_H * scale}px` }">
        <div class="paper" :style="{ transform: `scale(${scale})`, width: `${PAYMENT_W}px`, height: `${PAYMENT_H}px` }">
          <img class="bg" :src="PAYMENT_URL" alt="付款申请书" draggable="false" />
          <input :style="paymentPos(PAY_F.year)" class="fld fixed" :value="form.year" readonly tabindex="-1" />
          <input :style="paymentPos(PAY_F.month)" class="fld fixed" :value="form.month" readonly tabindex="-1" />
          <input :style="paymentPos(PAY_F.day)" class="fld fixed" :value="form.day" readonly tabindex="-1" />
          <input :style="paymentPos(PAY_F.serialPrefix)" class="fld" v-model="form.serialPrefix" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.serialNo)" class="fld" v-model="form.serialNo" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.payeeName)" class="fld" v-model="form.payeeName" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.account)" class="fld" v-model="form.account" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.bank)" class="fld" v-model="form.bank" :readonly="readonly" />
          <input v-for="(_, i) in 9" :key="`upper-${i}`" :style="paymentPos(paymentUpperSlot(i))"
                 class="fld fixed upper" :value="upper[i]" readonly tabindex="-1" />
          <input :style="paymentPos(PAY_F.attachmentCount)" class="fld" v-model="form.attachmentCount" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.amount)" class="fld num b amount-total" v-model="form.amount"
                 type="text" inputmode="decimal" placeholder="0.00" :readonly="readonly" @blur="formatAmount" />
          <textarea :style="paymentPos(PAY_F.reason)" class="fld area" v-model="form.reason" :readonly="readonly"></textarea>
          <textarea :style="paymentPos(PAY_F.review)" class="fld area" v-model="form.review" :readonly="readonly"></textarea>
          <textarea :style="paymentPos(PAY_F.finance)" class="fld area" v-model="form.finance" :readonly="readonly"></textarea>
          <input :style="paymentPos(PAY_F.sigChief)" class="fld" v-model="form.sig.chief" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.sigBookkeeper)" class="fld" v-model="form.sig.bookkeeper" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.sigReviewer)" class="fld" v-model="form.sig.reviewer" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.sigCashier)" class="fld" v-model="form.sig.cashier" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.sigMaker)" class="fld" v-model="form.sig.maker" :readonly="readonly" />
          <input :style="paymentPos(PAY_F.sigReceiver)" class="fld" v-model="form.sig.receiver" :readonly="readonly" />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted, onUnmounted, inject } from 'vue';
import { PAYMENT_W, PAYMENT_H, PAYMENT_URL, PAY_F, paymentUpperSlot, paymentPos,
  paymentAmount, paymentSlotsFromAmount, todayParts } from '../paymentSheet';

const props = defineProps({
  modelValue: { type: Object, required: true },
  readonly: { type: Boolean, default: false },
  actions: { type: Boolean, default: false },
  fileName: { type: String, default: '付款申请书' }
});
const emit = defineEmits(['update:modelValue']);
const toast = inject('toast', () => {});
const form = computed(() => props.modelValue);
const total = computed(() => paymentAmount(form.value));
const upper = computed(() => paymentSlotsFromAmount(total.value));
const wrapEl = ref(null);
const scale = ref(0.85);
let ro = null;

watch(total, () => { form.value.upper = upper.value; }, { immediate: true });
watch(form, v => emit('update:modelValue', v), { deep: true });
function formatAmount() {
  const raw = String(form.value.amount ?? '').trim();
  if (!raw) return;
  const n = Number(raw);
  if (Number.isFinite(n)) form.value.amount = n.toFixed(2);
}
function fit() {
  if (!wrapEl.value) return;
  scale.value = Math.min(1, Math.max(0.45, (wrapEl.value.clientWidth - 4) / PAYMENT_W));
}
onMounted(async () => {
  if (!props.readonly) { Object.assign(form.value, todayParts()); formatAmount(); }
  await nextTick(); fit();
  if (window.ResizeObserver) { ro = new ResizeObserver(fit); ro.observe(wrapEl.value); }
  window.addEventListener('resize', fit);
});
onUnmounted(() => { if (ro) ro.disconnect(); window.removeEventListener('resize', fit); });

let imagePromise = null;
function loadImage() {
  if (!imagePromise) imagePromise = new Promise((resolve, reject) => {
    const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = PAYMENT_URL;
  });
  return imagePromise;
}
function fieldList() {
  const f = form.value;
  const out = [
    [PAY_F.year, f.year], [PAY_F.month, f.month], [PAY_F.day, f.day],
    [PAY_F.serialPrefix, f.serialPrefix], [PAY_F.serialNo, f.serialNo],
    [PAY_F.payeeName, f.payeeName], [PAY_F.account, f.account], [PAY_F.bank, f.bank],
    [PAY_F.attachmentCount, f.attachmentCount], [PAY_F.amount, total.value ? total.value.toFixed(2) : ''],
    [PAY_F.reason, f.reason], [PAY_F.review, f.review], [PAY_F.finance, f.finance],
    [PAY_F.sigChief, f.sig.chief], [PAY_F.sigBookkeeper, f.sig.bookkeeper],
    [PAY_F.sigReviewer, f.sig.reviewer], [PAY_F.sigCashier, f.sig.cashier],
    [PAY_F.sigMaker, f.sig.maker], [PAY_F.sigReceiver, f.sig.receiver]
  ];
  upper.value.forEach((u, i) => out.push([paymentUpperSlot(i), u]));
  return out;
}
async function renderCanvas() {
  const img = await loadImage(), RES = 2;
  const c = document.createElement('canvas'); c.width = PAYMENT_W * RES; c.height = PAYMENT_H * RES;
  const ctx = c.getContext('2d'); ctx.scale(RES, RES); ctx.drawImage(img, 0, 0, PAYMENT_W, PAYMENT_H);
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
    const c = await renderCanvas(), old = document.getElementById('payment-sheet-print'); if (old) old.remove();
    const frame = document.createElement('iframe'); frame.id = 'payment-sheet-print';
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
    document.body.appendChild(frame);
    const doc = frame.contentDocument; doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>付款申请书</title><style>@page{size:A4 landscape;margin:5mm}html,body{margin:0;padding:0;width:287mm;height:199mm;overflow:hidden}body{display:flex;align-items:center;justify-content:center}img{display:block;width:auto;height:auto;max-width:287mm;max-height:199mm;object-fit:contain;break-inside:avoid;page-break-inside:avoid}</style></head><body><img src="${c.toDataURL('image/png')}"></body></html>`);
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
.bg { position: absolute; left: 0; top: 0; width: 1080px; height: 629px; user-select: none; display: block; }
.fld { position: absolute; border: 0; outline: 0; background: transparent; color: #1a1a1a;
  font-family: "SimSun","Songti SC","Noto Serif CJK SC",serif; box-sizing: border-box;
  border-radius: 2px; padding-top: 0; padding-bottom: 0; z-index: 2; }
.fld:hover { background: rgba(37,99,235,.07); }
.fld:focus { background: rgba(255,235,59,.45); box-shadow: 0 0 0 1px rgba(37,99,235,.55) inset; }
.readonly .fld:hover, .readonly .fld:focus, .fld.fixed:hover, .fld.fixed:focus { background: transparent; box-shadow: none; }
.fld.fixed { cursor: default; }
.fld.num { font-variant-numeric: tabular-nums; }
.fld.b { font-weight: 700; }
.amount-total { background: rgba(255,255,255,.45); }
.area { resize: none; padding: 6px; line-height: 1.45 !important; overflow: hidden; }
</style>
