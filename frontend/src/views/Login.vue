<template>
  <div class="login-page">
    <div class="login-card">
      <h2>付款与报销管理系统</h2>
      <p class="muted mb">公司内部付款申请 · 发票报销 · 多级审批</p>
      <div v-if="isTimeout" class="idle-notice">
        您已超过 30 分钟未操作，为保护账户安全已自动退出，请重新登录。
      </div>
      <form @submit.prevent="submit">
        <div class="form-row">
          <label>用户名</label>
          <input v-model="username" autocomplete="username" placeholder="请输入用户名" />
        </div>
        <div class="form-row">
          <label>密码</label>
          <input v-model="password" type="password" autocomplete="current-password" placeholder="请输入密码" />
        </div>
        <button class="btn btn-primary" style="width:100%" :disabled="loading">
          {{ loading ? '登录中...' : '登 录' }}
        </button>
        <p v-if="error" style="color:var(--red);margin-top:10px">{{ error }}</p>
      </form>
    </div>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { store } from '../store';

const router = useRouter();
const route = useRoute();
const isTimeout = computed(() => route.query.reason === 'timeout');
const username = ref('');
const password = ref('');
const error = ref('');
const loading = ref(false);

async function submit() {
  error.value = '';
  loading.value = true;
  try {
    const r = await api.post('/auth/login', { username: username.value.trim(), password: password.value });
    store.setAuth(r.token, r.user);
    if (r.must_change_password) {
      // 首次登录/管理员重置后：要求立即修改密码，修改成功会自动回到登录页
      alert('您的密码由管理员设置或为初始密码，请立即修改密码后再使用系统（右上角"修改密码"）。');
    }
    router.push('/');
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.login-page { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px;
  background: linear-gradient(135deg, #1e3a8a, #2563eb); }
.login-card { background: #fff; border-radius: 14px; padding: 32px 28px; width: 100%; max-width: 380px;
  box-shadow: 0 10px 40px rgba(0,0,0,.25); }
.login-card h2 { font-size: 20px; margin-bottom: 6px; }
.idle-notice {
  margin: 0 0 16px; padding: 10px 12px; border-radius: 8px;
  background: #fff7e6; border: 1px solid #ffd591; color: #ad6800;
  font-size: 13px; line-height: 1.6;
}
</style>
