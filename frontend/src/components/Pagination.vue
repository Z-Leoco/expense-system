<template>
  <div class="pagination mt">
    <span class="muted">共 {{ total }} 条</span>
    <label>每页
      <select :value="pageSize" @change="changeSize">
        <option v-for="size in options" :key="size" :value="size">{{ size }}</option>
      </select>
      条
    </label>
    <button class="btn btn-sm" :disabled="page <= 1" @click="go(page - 1)">上一页</button>
    <span>第 {{ page }} / {{ pageCount }} 页</span>
    <button class="btn btn-sm" :disabled="page >= pageCount" @click="go(page + 1)">下一页</button>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  total: { type: Number, default: 0 },
  page: { type: Number, default: 1 },
  pageSize: { type: Number, default: 20 },
  options: { type: Array, default: () => [20, 50, 100] }
});
const emit = defineEmits(['change']);
const pageCount = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)));
function go(target) {
  emit('change', { page: Math.min(pageCount.value, Math.max(1, target)), pageSize: props.pageSize });
}
function changeSize(event) {
  emit('change', { page: 1, pageSize: Number(event.target.value) });
}
</script>

<style scoped>
.pagination { display: flex; align-items: center; justify-content: flex-end; gap: 10px; flex-wrap: wrap; }
.pagination select { width: auto; padding: 6px 8px; }
</style>
