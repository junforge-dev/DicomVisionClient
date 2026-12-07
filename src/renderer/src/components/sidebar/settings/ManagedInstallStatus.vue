<script setup lang="ts">
import { computed } from 'vue'
import type { ManagedInstallProgress } from '@shared/localAi'

const props = defineProps<{ event:ManagedInstallProgress; zh:boolean }>()
const stages = {
  bootstrap: ['准备安装程序', 'Preparing installer'],
  python: ['准备 Python 解释器', 'Preparing Python interpreter'],
  environment: ['创建 Python 环境', 'Creating Python environment'],
  dependencies: ['安装依赖包', 'Installing dependencies'],
  'dependencies-mirror': ['从镜像安装依赖包', 'Installing dependencies from mirror'],
  'model-nodules': ['准备肺结节检测模型', 'Preparing lung nodule model'],
  'model-297': ['准备分割模型 297', 'Preparing segmentation model 297'],
  pyradiomics: ['安装 PyRadiomics', 'Installing PyRadiomics'],
  verification: ['验证安装环境', 'Verifying installation'],
  repair: ['修复安装环境', 'Repairing installation'],
  unpacking: ['解压文件', 'Unpacking file'],
  'download-mirror': ['从镜像下载文件', 'Downloading file from mirror']
} satisfies Record<ManagedInstallProgress['stage'], [string,string]>
const stage = computed(() => stages[props.event.stage][props.zh ? 0 : 1])
const received = computed(() => props.event.received ?? null)
const total = computed(() => props.event.total || null)
const percent = computed(() => total.value && received.value !== null ? Math.floor(100 * received.value / total.value) : null)
const units = ['B','KiB','MiB','GiB','TiB','PiB']
function formatBytes(n:number) {
  const unit = n ? Math.min(units.length - 1, Math.floor(Math.log2(n)/10)) : 0
  return new Intl.NumberFormat(props.zh ? 'zh-CN' : 'en', {maximumFractionDigits:1}).format(n/1024**unit) + ' ' + units[unit]
}
</script>

<template>
  <div class="install-progress">
    <span role="status">{{ stage }}</span>
    <template v-if="received !== null">
      <span>{{ zh ? '当前文件' : 'Current file' }}: {{ formatBytes(received) }}<template v-if="total !== null"> / {{ formatBytes(total) }} ({{ percent }}%)</template></span>
      <progress v-if="total !== null" :aria-label="zh ? '当前文件下载进度' : 'Current file download progress'" :max="total" :value="received" />
    </template>
  </div>
</template>

<style scoped>
.install-progress { display: grid; gap: 4px; min-width: 0; font-size: 13px; color: var(--theme-text-secondary); font-variant-numeric: tabular-nums; }
progress { width: 100%; max-width: 24rem; height: 6px; accent-color: var(--theme-accent); }
</style>
