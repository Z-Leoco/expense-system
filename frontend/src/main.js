import { createApp } from 'vue';
import App from './App.vue';
import { router } from './router';
import './styles.css';
import { registerSW } from 'virtual:pwa-register';

// 立即检查并接管新版 Service Worker，避免一直运行旧前端。
registerSW({ immediate: true });

createApp(App).use(router).mount('#app');
